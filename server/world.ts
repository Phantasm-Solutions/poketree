import { randomUUID } from 'node:crypto';
import type { WebSocket } from 'ws';
import { DROP_MS, PING, PING_MS, PONG, type Player, type ServerMsg, atCourts, parseClient, validDevice } from '../src/protocol';
import type { Matches } from './match';

/** One phone in the world. `p` is unset until it first says where it is. */
interface Seat { id: string; device: string; p?: Player; seen: number; lastMe?: number; queued?: number }

const MIN_GAP_MS = 100; // ignore state faster than this per phone

/** The shared world for one club: everyone online, where they are and which character, and the tennis queue. */
export class World {
  private seats = new Map<WebSocket, Seat>();
  private readonly club: string;
  private readonly matches: Matches;

  constructor(club: string, matches: Matches) {
    this.club = club;
    this.matches = matches;
    // drop phones that went silent (lost signal without closing)
    setInterval(() => this.sweep(), PING_MS).unref();
  }

  get online() {
    return this.seats.size;
  }

  join(ws: WebSocket, device: string | null) {
    const id = randomUUID().slice(0, 8);
    const seat: Seat = { id, device: validDevice(device) ? device : id, seen: Date.now() };
    this.send(ws, { t: 'welcome', id, players: this.players() });
    this.seats.set(ws, seat);
    ws.on('message', (data) => this.onMessage(ws, seat, data.toString()));
    ws.on('close', () => this.leave(ws));
    ws.on('error', () => this.leave(ws));
  }

  private onMessage(ws: WebSocket, seat: Seat, raw: string) {
    const now = Date.now();
    seat.seen = now;
    if (raw === PING) return ws.send(PONG);
    const m = parseClient(raw);
    if (m?.t === 'me' && !(seat.lastMe && now - seat.lastMe < MIN_GAP_MS)) {
      seat.lastMe = now;
      seat.p = { id: seat.id, char: m.char, name: m.name, x: m.x, y: m.y, dir: m.dir, moving: m.moving };
      this.broadcast({ t: 'player', p: seat.p }, ws);
      if (seat.queued && !atCourts(m.x, m.y)) this.setQueued(ws, seat, false); // walked off the courts
    } else if (m?.t === 'queue') {
      // only players standing at the courts can queue; anything else just confirms "not queued"
      if (m.on && seat.p && atCourts(seat.p.x, seat.p.y)) this.queue(ws, seat);
      else this.setQueued(ws, seat, false);
    }
  }

  /** Pair with whoever has waited longest, or wait. */
  private queue(ws: WebSocket, seat: Seat) {
    let other: { ws: WebSocket; seat: Seat } | null = null;
    for (const [w, s] of this.seats) {
      if (w !== ws && s.queued && s.p && (!other || s.queued < other.seat.queued!)) other = { ws: w, seat: s };
    }
    if (!other) return this.setQueued(ws, seat, true);
    other.seat.queued = undefined;
    seat.queued = undefined;
    // the one who waited serves first (side a, the south end); each phone gets a key only it can join with
    const a = { seat: other.seat, key: randomUUID() }, b = { seat, key: randomUUID() };
    const player = (x: typeof a) => ({ char: x.seat.p!.char, name: x.seat.p!.name, key: x.key, device: x.seat.device });
    const match = this.matches.create({ club: this.club, players: { a: player(a), b: player(b) } });
    this.send(other.ws, { t: 'paired', match, key: a.key, side: 'a', opponent: seat.p! });
    this.send(ws, { t: 'paired', match, key: b.key, side: 'b', opponent: other.seat.p! });
  }

  private setQueued(ws: WebSocket, seat: Seat, on: boolean) {
    seat.queued = on ? (seat.queued ?? Date.now()) : undefined;
    this.send(ws, { t: 'queued', on });
  }

  private sweep() {
    const now = Date.now();
    for (const [ws, seat] of this.seats) {
      if (now - seat.seen > DROP_MS) {
        ws.close(4000, 'silent');
        this.leave(ws);
      }
    }
  }

  private leave(ws: WebSocket) {
    const seat = this.seats.get(ws);
    if (!seat) return;
    this.seats.delete(ws);
    if (seat.p) this.broadcast({ t: 'leave', id: seat.id }, ws);
  }

  private players(): Player[] {
    return [...this.seats.values()].flatMap((s) => s.p ?? []);
  }

  private broadcast(m: ServerMsg, except: WebSocket) {
    const s = JSON.stringify(m);
    for (const ws of this.seats.keys()) if (ws !== except) this.trySend(ws, s);
  }

  private send(ws: WebSocket, m: ServerMsg) {
    this.trySend(ws, JSON.stringify(m));
  }

  private trySend(ws: WebSocket, s: string) {
    if (ws.readyState === ws.OPEN) ws.send(s);
  }
}
