import { randomUUID } from 'node:crypto';
import type { WebSocket } from 'ws';
import { type MatchPlayer, type MatchServerMsg, REJOIN_MS, parseMatchClient } from '../src/protocol';
import { type Input, NO_INPUT, type Side, TICK_HZ, type TennisState, ballHeight, newMatch, other, step } from '../src/tennis';

/** What the world room hands over when it pairs two players. */
export interface MatchSetup {
  club: string; // clubs.slug
  players: Record<Side, MatchPlayer & { key: string; device: string }>;
}

const ARRIVE_MS = 20_000; // both phones must connect within this, or the match is called off
const CLOSE_AFTER_MS = 4_000; // keep the final score on screen, then close
const FORGET_MS = 10 * 60_000; // a finished match still answers "over" for a while, then is forgotten

/** All matches in progress, by id. */
export class Matches {
  private rooms = new Map<string, Match>();

  create(setup: MatchSetup): string {
    const id = randomUUID();
    this.rooms.set(id, new Match(setup, () => setTimeout(() => this.rooms.delete(id), FORGET_MS).unref()));
    return id;
  }

  get(id: string) {
    return this.rooms.get(id);
  }

  get live() {
    return [...this.rooms.values()].filter((m) => !m.done).length;
  }
}

/** One tennis match: runs the rules at 20 ticks a second; phones only send which way they push and when they swing. */
export class Match {
  done = false;
  private socks: Partial<Record<Side, WebSocket>> = {};
  private inputs: Record<Side, Input> = { a: { ...NO_INPUT }, b: { ...NO_INPUT } };
  private state: TennisState = newMatch();
  private loop?: NodeJS.Timeout;
  private arrive: NodeJS.Timeout;
  private startedAt = 0;
  private forfeit = false;
  private pausedTicks = 0;
  /** Players who dropped mid-match, and until when we wait for them. */
  private away: Partial<Record<Side, number>> = {};
  private readonly setup: MatchSetup;
  private readonly onDone: () => void;

  constructor(setup: MatchSetup, onDone: () => void) {
    this.setup = setup;
    this.onDone = onDone;
    this.arrive = setTimeout(() => this.callOff(), ARRIVE_MS);
  }

  /**
   * Which side this key and device play, or why not: 403 if they are not in this match, 410 if it is over. The key
   * from pairing plus the same phone's device id: a dropped player can come back, nobody else can get in.
   */
  check(key: string | null, device: string | null): { side: Side } | { status: 403 | 410 } {
    const side = (['a', 'b'] as const).find((s) => this.setup.players[s].key === key && this.setup.players[s].device === device);
    if (!side) return { status: 403 };
    return this.done ? { status: 410 } : { side };
  }

  join(side: Side, ws: WebSocket) {
    delete this.away[side];
    this.socks[side]?.close(4001, 'replaced');
    this.socks[side] = ws;
    const { a, b } = this.setup.players;
    this.send(ws, { t: 'start', side, a: { char: a.char, name: a.name }, b: { char: b.char, name: b.name } });
    ws.on('message', (data) => this.onMessage(side, data.toString()));
    ws.on('close', () => this.onClose(side, ws));
    if (this.socks.a && this.socks.b && !this.loop) this.begin();
  }

  /** Nobody showed up in time. */
  private callOff() {
    if (this.loop || this.done) return;
    this.done = true;
    for (const ws of Object.values(this.socks)) {
      this.send(ws, { t: 'cancel' });
      ws.close(1000, 'cancelled');
    }
    this.onDone();
  }

  private begin() {
    this.startedAt = Date.now();
    clearTimeout(this.arrive);
    this.loop = setInterval(() => this.tick(), 1000 / TICK_HZ);
  }

  private onMessage(side: Side, raw: string) {
    const m = parseMatchClient(raw);
    if (m?.t === 'move') Object.assign(this.inputs[side], { dx: m.dx, dy: m.dy });
    else if (m?.t === 'swing') this.inputs[side].swing = true;
  }

  /** A drop pauses the match; the player has REJOIN_MS to come back with the same key and device. */
  private onClose(side: Side, ws: WebSocket) {
    if (this.socks[side] !== ws) return; // an old socket that was replaced
    delete this.socks[side];
    if (this.done || !this.loop) return;
    this.away[side] = Date.now() + REJOIN_MS;
    this.inputs[side] = { ...NO_INPUT };
  }

  private tick() {
    const s = this.state;
    const now = Date.now();
    const gone = (['a', 'b'] as const).filter((x) => this.away[x] !== undefined).sort((x, y) => this.away[x]! - this.away[y]!);
    if (gone.length && now >= this.away[gone[0]]!) {
      // didn't come back in time: the other player wins (if both are away, whoever dropped first loses)
      s.phase = 'over';
      s.winner = other(gone[0]);
      this.forfeit = true;
      this.away = {};
    } else if (gone.length) {
      this.pausedTicks += 1; // the match clock stays still; tell the other player twice a second
      if (this.pausedTicks % (TICK_HZ / 2) === 0) this.broadcast(this.snapshot(gone[0], now));
      return;
    } else {
      step(s, this.inputs);
      this.inputs.a.swing = this.inputs.b.swing = false; // a swing is one press
    }
    this.broadcast(this.snapshot(null, now));
    if (s.phase === 'over' && !this.done) void this.finish();
  }

  private snapshot(paused: Side | null, now: number): MatchServerMsg {
    const s = this.state;
    const r = Math.round;
    return {
      t: 's', tick: s.tick, phase: s.phase, server: s.server, score: [s.score.a, s.score.b],
      a: [r(s.a.x), r(s.a.y), s.a.swing], b: [r(s.b.x), r(s.b.y), s.b.swing],
      ball: s.ball && [r(s.ball.x), r(s.ball.y), r(ballHeight(s.ball))],
      point: s.phase === 'point' ? s.lastPoint!.to : null, winner: s.winner, forfeit: this.forfeit,
      paused, wait: paused ? Math.ceil((this.away[paused]! - now) / 1000) : 0,
    };
  }

  private async finish() {
    this.done = true;
    clearInterval(this.loop);
    setTimeout(() => {
      for (const ws of Object.values(this.socks)) ws.close(1000, 'match over');
    }, CLOSE_AFTER_MS);
    this.onDone();
    try {
      await this.save();
    } catch (e) {
      console.error('saving match failed', e);
    }
  }

  /** Write the result to Supabase `matches` with the server key. Without the key (local dev) it is only logged. */
  private async save() {
    const { club, players } = this.setup;
    const s = this.state;
    // `matches.player_*_name` is smallint[2] in Supabase; fall back to [0, 0] for custom text names.
    const dbName = (n: MatchPlayer['name']): [number, number] => (Array.isArray(n) ? n : [0, 0]);
    const row = {
      player_a_name: dbName(players.a.name), player_b_name: dbName(players.b.name),
      player_a_device: players.a.device, player_b_device: players.b.device,
      score_a: s.score.a, score_b: s.score.b, winner: s.winner, ended_by: this.forfeit ? 'forfeit' : 'score',
      started_at: new Date(this.startedAt).toISOString(), ended_at: new Date().toISOString(),
    };
    // server-only key: an environment variable on the server, never in the repo or on phones
    const url = process.env.SUPABASE_URL, key = process.env.SUPABASE_SERVICE_KEY;
    if (!url || !key) return console.log('match over (not saved: no Supabase key)', JSON.stringify(row));
    const headers = { apikey: key, Authorization: `Bearer ${key}`, 'Content-Type': 'application/json', Prefer: 'return=minimal' };
    const clubs = await (await fetch(`${url}/rest/v1/clubs?slug=eq.${encodeURIComponent(club)}&select=id`, { headers })).json() as { id: string }[];
    const res = await fetch(`${url}/rest/v1/matches`, { method: 'POST', headers, body: JSON.stringify({ ...row, club_id: clubs[0]?.id }) });
    if (!res.ok) throw new Error(`${res.status} ${await res.text()}`);
  }

  private broadcast(m: MatchServerMsg) {
    const s = JSON.stringify(m);
    for (const ws of Object.values(this.socks)) if (ws.readyState === ws.OPEN) ws.send(s);
  }

  private send(ws: WebSocket, m: MatchServerMsg) {
    if (ws.readyState === ws.OPEN) ws.send(JSON.stringify(m));
  }
}
