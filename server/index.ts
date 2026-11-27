import { DurableObject } from 'cloudflare:workers';
import { DROP_MS, MATCH_PATH, PING, PING_MS, PONG, type Player, type ServerMsg, WORLD_PATH, atCourts, parseClient, validDevice } from '../src/protocol';
import { Match, type MatchEnv } from './match';

export { Match };

interface Env extends MatchEnv {
  WORLD: DurableObjectNamespace<World>;
  MATCH: DurableObjectNamespace<Match>;
}

const CLUB = 'ngsc'; // one club for now; more clubs get their own world room

export default {
  async fetch(req: Request, env: Env): Promise<Response> {
    const url = new URL(req.url);
    if (url.pathname === WORLD_PATH) {
      if (req.headers.get('Upgrade') !== 'websocket') return new Response('expected websocket', { status: 426 });
      return env.WORLD.get(env.WORLD.idFromName(CLUB)).fetch(req);
    }
    if (url.pathname.startsWith(MATCH_PATH)) {
      const id = url.pathname.slice(MATCH_PATH.length); // a plain request asks whether the match is still on
      if (!/^[0-9a-f-]{36}$/.test(id)) return new Response('no such match', { status: 404 });
      const res = await env.MATCH.get(env.MATCH.idFromName(id)).fetch(req);
      if (res.webSocket) return res;
      // the status answer is read by the game page, which is on another origin; it says only "on" or not
      const open = new Response(res.body, res);
      open.headers.set('Access-Control-Allow-Origin', '*');
      return open;
    }
    return new Response('poketree server', { status: url.pathname === '/' ? 200 : 404 });
  },
} satisfies ExportedHandler<Env>;

/** Kept on each socket, so it survives the room hibernating. `p` is unset until the phone first says where it is. */
interface Seat { id: string; device: string; p?: Player; seen: number; lastMe?: number; queued?: number; gone?: boolean }

const MIN_GAP_MS = 100; // ignore state faster than this per phone

/**
 * The shared world for one club: everyone online, where they are and which character.
 * Hibernating websockets keep an idle room free; pings are answered without waking it.
 */
export class World extends DurableObject<Env> {
  constructor(ctx: DurableObjectState, env: Env) {
    super(ctx, env);
    ctx.setWebSocketAutoResponse(new WebSocketRequestResponsePair(PING, PONG));
  }

  fetch(req: Request): Response {
    const { 0: client, 1: server } = new WebSocketPair();
    this.ctx.acceptWebSocket(server);
    const id = crypto.randomUUID().slice(0, 8);
    const device = new URL(req.url).searchParams.get('device');
    const seat: Seat = { id, device: validDevice(device) ? device : id, seen: Date.now() };
    server.serializeAttachment(seat);
    this.send(server, { t: 'welcome', id: seat.id, players: this.players() });
    void this.ensureSweep();
    return new Response(null, { status: 101, webSocket: client });
  }

  async webSocketMessage(ws: WebSocket, raw: string | ArrayBuffer): Promise<void> {
    const seat = ws.deserializeAttachment() as Seat;
    if (seat.gone) return;
    const now = Date.now();
    seat.seen = now;
    const m = parseClient(raw);
    if (m?.t === 'me' && !(seat.lastMe && now - seat.lastMe < MIN_GAP_MS)) {
      seat.lastMe = now;
      seat.p = { id: seat.id, char: m.char, name: m.name, x: m.x, y: m.y, dir: m.dir, moving: m.moving };
      this.broadcast({ t: 'player', p: seat.p }, ws);
      if (seat.queued && !atCourts(m.x, m.y)) this.setQueued(ws, seat, false); // walked off the courts
    } else if (m?.t === 'queue') {
      // only players standing at the courts can queue; anything else just confirms "not queued"
      if (m.on && seat.p && atCourts(seat.p.x, seat.p.y)) return await this.queue(ws, seat);
      this.setQueued(ws, seat, false);
    }
    ws.serializeAttachment(seat);
  }

  /** Pair with whoever has waited longest, or wait. */
  private async queue(ws: WebSocket, seat: Seat) {
    let other: { ws: WebSocket; seat: Seat } | null = null;
    for (const w of this.ctx.getWebSockets()) {
      const s = w.deserializeAttachment() as Seat | null;
      if (w !== ws && s?.queued && !s.gone && s.p && (!other || s.queued < other.seat.queued!)) other = { ws: w, seat: s };
    }
    if (!other) return this.setQueued(ws, seat, true);
    const match = crypto.randomUUID();
    other.seat.queued = undefined;
    seat.queued = undefined;
    other.ws.serializeAttachment(other.seat);
    ws.serializeAttachment(seat);
    // the one who waited serves first (side a, the south end); each phone gets a key only it can join with
    const a = { seat: other.seat, key: crypto.randomUUID() }, b = { seat, key: crypto.randomUUID() };
    const player = (x: typeof a) => ({ char: x.seat.p!.char, name: x.seat.p!.name, key: x.key, device: x.seat.device });
    await this.env.MATCH.get(this.env.MATCH.idFromName(match)).setup({ club: CLUB, players: { a: player(a), b: player(b) } });
    this.send(other.ws, { t: 'paired', match, key: a.key, side: 'a', opponent: seat.p! });
    this.send(ws, { t: 'paired', match, key: b.key, side: 'b', opponent: other.seat.p! });
  }

  private setQueued(ws: WebSocket, seat: Seat, on: boolean) {
    seat.queued = on ? (seat.queued ?? Date.now()) : undefined;
    ws.serializeAttachment(seat);
    this.send(ws, { t: 'queued', on });
  }

  webSocketClose(ws: WebSocket, code: number): void {
    ws.close(code === 1005 ? 1000 : code);
    this.leave(ws);
  }

  webSocketError(ws: WebSocket): void {
    this.leave(ws);
  }

  /** Drop phones that went silent (lost signal without closing), then check again while anyone is here. */
  async alarm(): Promise<void> {
    const now = Date.now();
    for (const ws of this.ctx.getWebSockets()) {
      const seat = ws.deserializeAttachment() as Seat;
      if (seat.gone) continue;
      const lastPing = this.ctx.getWebSocketAutoResponseTimestamp(ws)?.getTime() ?? 0;
      if (now - Math.max(seat.seen, lastPing) > DROP_MS) {
        ws.close(4000, 'silent');
        this.leave(ws);
      }
    }
    if (this.ctx.getWebSockets().some((ws) => !(ws.deserializeAttachment() as Seat).gone)) await this.ctx.storage.setAlarm(now + PING_MS);
  }

  private async ensureSweep() {
    if ((await this.ctx.storage.getAlarm()) === null) await this.ctx.storage.setAlarm(Date.now() + PING_MS);
  }

  private leave(ws: WebSocket) {
    const seat = ws.deserializeAttachment() as Seat | null;
    if (!seat || seat.gone) return;
    // a closing socket can stay listed for a while; mark it so it is never counted or announced again
    try {
      ws.serializeAttachment({ ...seat, p: undefined, gone: true });
    } catch {
      // already closed: it drops out of getWebSockets() by itself
    }
    if (seat.p) this.broadcast({ t: 'leave', id: seat.id }, ws);
  }

  private players(): Player[] {
    return this.ctx.getWebSockets().flatMap((ws) => (ws.deserializeAttachment() as Seat | null)?.p ?? []);
  }

  private broadcast(m: ServerMsg, except: WebSocket) {
    const s = JSON.stringify(m);
    for (const ws of this.ctx.getWebSockets()) if (ws !== except) this.trySend(ws, s);
  }

  private send(ws: WebSocket, m: ServerMsg) {
    this.trySend(ws, JSON.stringify(m));
  }

  private trySend(ws: WebSocket, s: string) {
    try {
      ws.send(s);
    } catch {
      // socket already closing; its close handler cleans up
    }
  }
}
