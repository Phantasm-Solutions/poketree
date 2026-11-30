import { randomUUID } from 'node:crypto';
import type { WebSocket } from 'ws';
import {
  DROP_MS, PING, PING_MS, PONG, type Player, type ServerMsg, type SignInError, atCourts, cleanMemberNo, cleanPhone, parseClient,
  validDevice,
} from '../src/protocol';
import { type Accounts, type Member, accountOf } from './accounts';
import type { Matches } from './match';

/** One phone in the world. `p` is unset until it first says where it is; `member` once it signs in. */
interface Seat {
  id: string; device: string; p?: Player; seen: number; lastMe?: number; queued?: number;
  member?: Member; token?: string; saveTimer?: NodeJS.Timeout; tries: number[];
}

const MIN_GAP_MS = 100; // ignore state faster than this per phone
const SAVE_LOOK_MS = 3_000; // a name being typed is saved once it settles
// sign-in guessing: per phone, and per membership number across phones
const TRIES = { perPhone: 5, perPhoneMs: 60_000, wrongPerMember: 5, wrongPerMemberMs: 10 * 60_000 };

/** The shared world for one club: everyone online, where they are and which character, and the tennis queue. */
export class World {
  private seats = new Map<WebSocket, Seat>();
  private wrongPhone = new Map<string, number[]>(); // membership number -> times a wrong mobile was tried
  private readonly club: string;
  private readonly matches: Matches;
  private readonly accounts: Accounts;

  constructor(club: string, matches: Matches, accounts: Accounts) {
    this.club = club;
    this.matches = matches;
    this.accounts = accounts;
    // drop phones that went silent (lost signal without closing)
    setInterval(() => this.sweep(), PING_MS).unref();
  }

  get online() {
    return this.seats.size;
  }

  join(ws: WebSocket, device: string | null) {
    const id = randomUUID().slice(0, 8);
    const seat: Seat = { id, device: validDevice(device) ? device : id, seen: Date.now(), tries: [] };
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
      seat.p = { id: seat.id, m: seat.member?.id, char: m.char, name: m.name, x: m.x, y: m.y, dir: m.dir, moving: m.moving };
      this.broadcast({ t: 'player', p: seat.p }, ws);
      if (seat.queued && !atCourts(m.x, m.y)) this.setQueued(ws, seat, false); // walked off the courts
      this.saveLook(seat);
    } else if (m?.t === 'queue') {
      // only players standing at the courts can queue; anything else just confirms "not queued"
      if (m.on && seat.p && atCourts(seat.p.x, seat.p.y)) this.queue(ws, seat);
      else this.setQueued(ws, seat, false);
    } else if (m?.t === 'signin') void this.signIn(ws, seat, m.member, m.phone);
    else if (m?.t === 'auth') void this.resume(ws, seat, m.token);
    else if (m?.t === 'signout') void this.signOut(ws, seat);
    else if (m?.t === 'account' && seat.member) void this.sendAccount(ws, seat);
    else if (m?.t === 'friend' && seat.member) void this.setFriend(ws, seat, m.id, m.on);
  }

  private async signIn(ws: WebSocket, seat: Seat, rawNo: string, rawPhone: string) {
    const fail = (error: SignInError) => this.send(ws, { t: 'account', me: null, error });
    const now = Date.now();
    seat.tries = seat.tries.filter((t) => now - t < TRIES.perPhoneMs);
    const memberNo = cleanMemberNo(rawNo), phone = cleanPhone(rawPhone);
    if (seat.tries.length >= TRIES.perPhone) return fail('too_many');
    seat.tries.push(now);
    if (!memberNo || !phone) return fail('bad_input');
    const wrong = (this.wrongPhone.get(memberNo) ?? []).filter((t) => now - t < TRIES.wrongPerMemberMs);
    if (wrong.length >= TRIES.wrongPerMember) return fail('too_many');
    try {
      const r = await this.accounts.signIn(memberNo, phone, seat.p?.name ?? [0, 0], seat.p?.char ?? 'runner');
      if (r === 'wrong_phone') {
        this.wrongPhone.set(memberNo, [...wrong, now]);
        return fail('wrong_phone');
      }
      await this.signedIn(ws, seat, r.member, r.token, true);
    } catch (e) {
      console.error('sign-in failed', e);
      fail('unavailable');
    }
  }

  /** A phone coming back with its saved token: signed in again, or told it was signed out. */
  private async resume(ws: WebSocket, seat: Seat, token: string) {
    try {
      const member = await this.accounts.resume(token);
      if (member) await this.signedIn(ws, seat, member, token, false);
      else this.send(ws, { t: 'account', me: null });
    } catch (e) {
      console.error('resume failed', e);
      this.send(ws, { t: 'account', me: null, error: 'unavailable' });
    }
  }

  private async signedIn(ws: WebSocket, seat: Seat, member: Member, token: string, fresh: boolean) {
    if (!this.seats.has(ws)) return; // left while we were looking it up
    seat.member = member;
    seat.token = token;
    await this.sendAccount(ws, seat, fresh ? token : undefined);
    this.send(ws, { t: 'friends', list: await this.accounts.friends(member.id) });
    if (seat.p) {
      seat.p.m = member.id; // others can add them as a friend now
      this.broadcast({ t: 'player', p: seat.p }, ws);
      this.saveLook(seat);
    }
  }

  private async signOut(ws: WebSocket, seat: Seat) {
    const token = seat.token;
    clearTimeout(seat.saveTimer);
    seat.member = seat.token = undefined;
    this.send(ws, { t: 'account', me: null });
    if (seat.p) {
      delete seat.p.m;
      this.broadcast({ t: 'player', p: seat.p }, ws);
    }
    if (token) await this.accounts.signOut(token).catch((e) => console.error('sign-out failed', e));
  }

  private async sendAccount(ws: WebSocket, seat: Seat, token?: string) {
    const member = seat.member!;
    try {
      this.send(ws, { t: 'account', me: accountOf(member, await this.accounts.stats(member.id)), ...(token ? { token } : {}) });
    } catch (e) {
      console.error('account failed', e);
    }
  }

  private async setFriend(ws: WebSocket, seat: Seat, friendId: string, on: boolean) {
    const id = seat.member!.id;
    try {
      await this.accounts.setFriend(id, friendId, on);
      this.send(ws, { t: 'friends', list: await this.accounts.friends(id) });
    } catch (e) {
      console.error('friend failed', e);
    }
  }

  /** Keep the account's name and character up to date (friends see them while this member is offline). */
  private saveLook(seat: Seat) {
    const { member, p } = seat;
    if (!member || !p || (JSON.stringify(p.name) === JSON.stringify(member.name) && p.char === member.char)) return;
    clearTimeout(seat.saveTimer);
    seat.saveTimer = setTimeout(() => {
      Object.assign(member, { name: p.name, char: p.char });
      this.accounts.update(member.id, p.name, p.char).catch((e) => console.error('saving name failed', e));
    }, SAVE_LOOK_MS);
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
    const player = (x: typeof a) =>
      ({ char: x.seat.p!.char, name: x.seat.p!.name, key: x.key, device: x.seat.device, member: x.seat.member?.id });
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
