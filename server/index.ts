import { DurableObject } from 'cloudflare:workers';
import { DROP_MS, PING, PING_MS, PONG, type Player, type ServerMsg, WORLD_PATH, parseClient } from '../src/protocol';

interface Env {
  WORLD: DurableObjectNamespace<World>;
}

export default {
  fetch(req: Request, env: Env): Response | Promise<Response> {
    const url = new URL(req.url);
    if (url.pathname === WORLD_PATH) {
      if (req.headers.get('Upgrade') !== 'websocket') return new Response('expected websocket', { status: 426 });
      // One world room for the club for now; more clubs get their own room name.
      return env.WORLD.get(env.WORLD.idFromName('ngsc')).fetch(req);
    }
    return new Response('poketree server', { status: url.pathname === '/' ? 200 : 404 });
  },
} satisfies ExportedHandler<Env>;

/** Kept on each socket, so it survives the room hibernating. `p` is unset until the phone first says where it is. */
interface Seat { id: string; p?: Player; seen: number; gone?: boolean }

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

  fetch(): Response {
    const { 0: client, 1: server } = new WebSocketPair();
    this.ctx.acceptWebSocket(server);
    const seat: Seat = { id: crypto.randomUUID().slice(0, 8), seen: Date.now() };
    server.serializeAttachment(seat);
    this.send(server, { t: 'welcome', id: seat.id, players: this.players() });
    void this.ensureSweep();
    return new Response(null, { status: 101, webSocket: client });
  }

  webSocketMessage(ws: WebSocket, raw: string | ArrayBuffer): void {
    const seat = ws.deserializeAttachment() as Seat;
    if (seat.gone) return;
    const now = Date.now();
    const m = parseClient(raw);
    if (!m || (seat.p && now - seat.seen < MIN_GAP_MS)) {
      seat.seen = now; // still alive, just not a state we pass on
      ws.serializeAttachment(seat);
      return;
    }
    seat.p = { id: seat.id, char: m.char, name: m.name, x: m.x, y: m.y, dir: m.dir, moving: m.moving };
    seat.seen = now;
    ws.serializeAttachment(seat);
    this.broadcast({ t: 'player', p: seat.p }, ws);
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
