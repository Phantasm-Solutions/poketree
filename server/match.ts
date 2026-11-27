import { DurableObject } from 'cloudflare:workers';
import { type MatchPlayer, type MatchServerMsg, parseMatchClient } from '../src/protocol';
import { type Input, NO_INPUT, type Side, TICK_HZ, type TennisState, ballHeight, newMatch, other, step } from '../src/tennis';

export interface MatchEnv {
  SUPABASE_URL?: string;
  SUPABASE_SERVICE_KEY?: string; // server-only key: a Cloudflare secret (or server/.dev.vars locally), never in the repo
}

/** What the world room hands over when it pairs two players. */
export interface MatchSetup {
  club: string; // clubs.slug
  players: Record<Side, MatchPlayer & { key: string; device: string }>;
}

const ARRIVE_MS = 20_000; // both phones must connect within this, or the match is called off
const CLOSE_AFTER_MS = 4_000; // keep the final score on screen, then close

/** One tennis match: runs the rules at 20 ticks a second; phones only send which way they push and when they swing. */
export class Match extends DurableObject<MatchEnv> {
  private setupInfo?: MatchSetup;
  private socks: Partial<Record<Side, WebSocket>> = {};
  private inputs: Record<Side, Input> = { a: { ...NO_INPUT }, b: { ...NO_INPUT } };
  private state: TennisState = newMatch();
  private loop = 0;
  private startedAt = 0;
  private forfeit = false;
  private done = false;

  /** Called by the world room (RPC) before it tells the two phones where to go. */
  async setup(info: MatchSetup): Promise<void> {
    await this.ctx.storage.put('setup', info);
    await this.ctx.storage.setAlarm(Date.now() + ARRIVE_MS);
  }

  async fetch(req: Request): Promise<Response> {
    this.setupInfo ??= await this.ctx.storage.get<MatchSetup>('setup');
    const key = new URL(req.url).searchParams.get('key');
    const side = (['a', 'b'] as const).find((s) => this.setupInfo?.players[s].key === key);
    if (!side || this.done) return new Response('not your match', { status: 403 });
    const { 0: client, 1: ws } = new WebSocketPair();
    ws.accept();
    this.socks[side]?.close(4001, 'replaced');
    this.socks[side] = ws;
    const { a, b } = this.setupInfo!.players;
    this.send(ws, { t: 'start', side, a: { char: a.char, name: a.name }, b: { char: b.char, name: b.name } });
    ws.addEventListener('message', (e) => this.onMessage(side, e.data));
    ws.addEventListener('close', () => this.onClose(side, ws));
    if (this.socks.a && this.socks.b && !this.loop) this.begin();
    return new Response(null, { status: 101, webSocket: client });
  }

  /** Nobody showed up in time: call it off. */
  async alarm(): Promise<void> {
    if (this.loop || this.done) return;
    this.done = true;
    for (const ws of Object.values(this.socks)) {
      this.send(ws, { t: 'cancel' });
      ws.close(1000, 'cancelled');
    }
  }

  private begin() {
    this.startedAt = Date.now();
    void this.ctx.storage.deleteAlarm();
    this.loop = setInterval(() => this.tick(), 1000 / TICK_HZ) as unknown as number;
  }

  private onMessage(side: Side, raw: unknown) {
    const m = parseMatchClient(raw);
    if (m?.t === 'move') Object.assign(this.inputs[side], { dx: m.dx, dy: m.dy });
    else if (m?.t === 'swing') this.inputs[side].swing = true;
  }

  // shortcut: a drop loses at once; 3.7 pauses for 15 s and lets the player rejoin
  private onClose(side: Side, ws: WebSocket) {
    if (this.socks[side] !== ws) return; // an old socket that was replaced
    delete this.socks[side];
    if (this.done || !this.loop) return;
    this.state.phase = 'over';
    this.state.winner = other(side);
    this.forfeit = true;
    this.tick();
  }

  private tick() {
    const s = this.state;
    step(s, this.inputs);
    this.inputs.a.swing = this.inputs.b.swing = false; // a swing is one press
    const r = Math.round;
    this.broadcast({
      t: 's', tick: s.tick, phase: s.phase, server: s.server, score: [s.score.a, s.score.b],
      a: [r(s.a.x), r(s.a.y), s.a.swing], b: [r(s.b.x), r(s.b.y), s.b.swing],
      ball: s.ball && [r(s.ball.x), r(s.ball.y), r(ballHeight(s.ball))],
      point: s.phase === 'point' ? s.lastPoint!.to : null, winner: s.winner, forfeit: this.forfeit,
    });
    if (s.phase === 'over' && !this.done) void this.finish();
  }

  private async finish() {
    this.done = true;
    clearInterval(this.loop);
    setTimeout(() => {
      for (const ws of Object.values(this.socks)) ws.close(1000, 'match over');
    }, CLOSE_AFTER_MS);
    try {
      await this.save();
    } catch (e) {
      console.error('saving match failed', e);
    }
  }

  /** Write the result to Supabase `matches` with the server key. Without the key (local dev) it is only logged. */
  private async save() {
    const { club, players } = this.setupInfo!;
    const s = this.state;
    const row = {
      player_a_name: players.a.name, player_b_name: players.b.name,
      player_a_device: players.a.device, player_b_device: players.b.device,
      score_a: s.score.a, score_b: s.score.b, winner: s.winner, ended_by: this.forfeit ? 'forfeit' : 'score',
      started_at: new Date(this.startedAt).toISOString(), ended_at: new Date().toISOString(),
    };
    const url = this.env.SUPABASE_URL, key = this.env.SUPABASE_SERVICE_KEY;
    if (!url || !key) return console.log('match over (not saved: no Supabase key)', JSON.stringify(row));
    const headers = { apikey: key, Authorization: `Bearer ${key}`, 'Content-Type': 'application/json', Prefer: 'return=minimal' };
    const clubs = await (await fetch(`${url}/rest/v1/clubs?slug=eq.${encodeURIComponent(club)}&select=id`, { headers })).json() as { id: string }[];
    const res = await fetch(`${url}/rest/v1/matches`, { method: 'POST', headers, body: JSON.stringify({ ...row, club_id: clubs[0]?.id }) });
    if (!res.ok) throw new Error(`${res.status} ${await res.text()}`);
  }

  private broadcast(m: MatchServerMsg) {
    for (const ws of Object.values(this.socks)) this.send(ws, m);
  }

  private send(ws: WebSocket, m: MatchServerMsg) {
    try {
      ws.send(JSON.stringify(m));
    } catch {
      // closing
    }
  }
}
