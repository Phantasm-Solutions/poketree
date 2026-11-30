// Member accounts, sessions and friends: in Supabase when the server has its key, otherwise in memory (local dev;
// everything is forgotten on restart). See supabase/migrations/20261130000000_members_friends.sql.
import { createHash, randomBytes, randomUUID } from 'node:crypto';
import type { Account, CharacterId, Friend, Name } from '../src/protocol';
import { clubId, db, rest } from './supabase';

export interface Member { id: string; memberNo: string; phone: string; name: Name; char: CharacterId; since: string }

export interface Accounts {
  /** The first sign-in with a membership number makes the account and binds the mobile to it; later ones must match. */
  signIn(memberNo: string, phone: string, name: Name, char: CharacterId): Promise<{ member: Member; token: string } | 'wrong_phone'>;
  /** The member a phone's saved token belongs to, or null if it was signed out. */
  resume(token: string): Promise<Member | null>;
  signOut(token: string): Promise<void>;
  /** Remember the name and character last used, for friends to see while this member is offline. */
  update(id: string, name: Name, char: CharacterId): Promise<void>;
  friends(id: string): Promise<Friend[]>;
  /** Add or remove a friend; false if there is no such member in this club. */
  setFriend(id: string, friendId: string, on: boolean): Promise<boolean>;
  stats(id: string): Promise<{ played: number; won: number }>;
  /** Memory only: a finished match, for the counts (with Supabase, the match row itself is the record). */
  recordMatch?(a: string | undefined, b: string | undefined, winner: 'a' | 'b'): void;
}

export const newToken = () => randomBytes(32).toString('base64url');
export const hashToken = (token: string) => createHash('sha256').update(token).digest('hex');

/** What a member sees of their own account: the mobile masked to its last 3 digits. */
export const accountOf = (m: Member, s: { played: number; won: number }): Account =>
  ({ id: m.id, memberNo: m.memberNo, phone: `•••${m.phone.slice(-3)}`, since: m.since, played: s.played, won: s.won });

export function memoryAccounts(): Accounts {
  const members = new Map<string, Member>(); // by id
  const sessions = new Map<string, string>(); // token hash -> member id
  const friends = new Map<string, string[]>(); // member id -> friend ids, oldest first
  const results: { a?: string; b?: string; winner?: 'a' | 'b' }[] = [];
  return {
    async signIn(memberNo, phone, name, char) {
      let m = [...members.values()].find((x) => x.memberNo === memberNo);
      if (m && m.phone !== phone) return 'wrong_phone';
      if (!m) {
        m = { id: randomUUID(), memberNo, phone, name, char, since: new Date().toISOString() };
        members.set(m.id, m);
      } else Object.assign(m, { name, char });
      const token = newToken();
      sessions.set(hashToken(token), m.id);
      return { member: m, token };
    },
    async resume(token) {
      return members.get(sessions.get(hashToken(token)) ?? '') ?? null;
    },
    async signOut(token) {
      sessions.delete(hashToken(token));
    },
    async update(id, name, char) {
      const m = members.get(id);
      if (m) Object.assign(m, { name, char });
    },
    async friends(id) {
      return (friends.get(id) ?? []).flatMap((f) => {
        const m = members.get(f);
        return m ? [{ id: m.id, name: m.name, char: m.char }] : [];
      });
    },
    async setFriend(id, friendId, on) {
      if (!members.has(friendId) || id === friendId) return false;
      const list = (friends.get(id) ?? []).filter((f) => f !== friendId);
      friends.set(id, on ? [...list, friendId] : list);
      return true;
    },
    async stats(id) {
      const mine = results.filter((r) => r.a === id || r.b === id);
      return { played: mine.length, won: mine.filter((r) => (r.winner === 'a' ? r.a : r.b) === id).length };
    },
    recordMatch(a, b, winner) {
      if (!a && !b) return;
      results.push({ a, b, winner });
    },
  };
}

interface Row { id: string; member_no: string; phone: string; name: Name; char: CharacterId; created_at: string }
const toMember = (r: Row): Member => ({ id: r.id, memberNo: r.member_no, phone: r.phone, name: r.name, char: r.char, since: r.created_at });
const q = encodeURIComponent;

export function supabaseAccounts(clubSlug: string): Accounts {
  const club = () => clubId(clubSlug);
  const find = async (memberNo: string) =>
    (await rest<Row[]>(`members?club_id=eq.${await club()}&member_no=eq.${q(memberNo)}&select=*`))[0];
  return {
    async signIn(memberNo, phone, name, char) {
      let row = await find(memberNo);
      if (row && row.phone !== phone) return 'wrong_phone';
      if (row) {
        await rest(`members?id=eq.${row.id}`, { method: 'PATCH', body: { name, char, last_seen: new Date().toISOString() } });
        Object.assign(row, { name, char });
      } else {
        try {
          [row] = await rest<Row[]>('members', {
            method: 'POST', prefer: 'return=representation', body: { club_id: await club(), member_no: memberNo, phone, name, char },
          });
        } catch (e) {
          // two phones made the same account at once: use the one that won, if the mobile matches
          if ((e as { status?: number }).status !== 409) throw e;
          row = (await find(memberNo))!;
          if (row.phone !== phone) return 'wrong_phone';
        }
      }
      const token = newToken();
      await rest('member_sessions', { method: 'POST', body: { token_hash: hashToken(token), club_id: await club(), member_id: row.id } });
      return { member: toMember(row), token };
    },
    async resume(token) {
      const rows = await rest<{ member: Row }[]>(`member_sessions?token_hash=eq.${hashToken(token)}&select=member:members(*)`);
      return rows[0]?.member ? toMember(rows[0].member) : null;
    },
    async signOut(token) {
      await rest(`member_sessions?token_hash=eq.${hashToken(token)}`, { method: 'DELETE' });
    },
    async update(id, name, char) {
      await rest(`members?id=eq.${id}`, { method: 'PATCH', body: { name, char, last_seen: new Date().toISOString() } });
    },
    async friends(id) {
      const rows = await rest<{ friend: Friend }[]>(
        `friends?member_id=eq.${id}&select=friend:members!friends_friend_id_fkey(id,name,char)&order=created_at`);
      return rows.map((r) => r.friend);
    },
    async setFriend(id, friendId, on) {
      if (!on) {
        await rest(`friends?member_id=eq.${id}&friend_id=eq.${friendId}`, { method: 'DELETE' });
        return true;
      }
      const c = await club();
      if (id === friendId || !(await rest<unknown[]>(`members?id=eq.${friendId}&club_id=eq.${c}&select=id`)).length) return false;
      await rest('friends', { method: 'POST', prefer: 'resolution=ignore-duplicates', body: { club_id: c, member_id: id, friend_id: friendId } });
      return true;
    },
    async stats(id) {
      const rows = await rest<{ winner: 'a' | 'b'; player_a_member: string | null; player_b_member: string | null }[]>(
        `matches?or=(player_a_member.eq.${id},player_b_member.eq.${id})&select=winner,player_a_member,player_b_member&limit=10000`);
      return { played: rows.length, won: rows.filter((r) => (r.winner === 'a' ? r.player_a_member : r.player_b_member) === id).length };
    },
  };
}

/** Supabase when the server has its key, memory otherwise. */
export const makeAccounts = (clubSlug: string): Accounts => (db ? supabaseAccounts(clubSlug) : memoryAccounts());
