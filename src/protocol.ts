// Messages between phones and the game server (server/). Shared so both sides agree on the shape.

export const WORLD_PATH = '/world';
/** A match room: `/match/<match id>?key=<this player's key>&device=<device id>`; without a websocket it answers 200 while the match is on. */
export const MATCH_PATH = '/match/';
/** How long a match waits for a dropped player to come back before the other wins. */
export const REJOIN_MS = 15_000;

/** Device ids are random ids made on the phone (src/device.ts); anything else is not one. */
export const validDevice = (v: unknown): v is string => typeof v === 'string' && /^[A-Za-z0-9-]{8,64}$/.test(v);

/** Plain-text keepalive; the server answers 'pong'. */
export const PING = 'ping';
export const PONG = 'pong';
/** Phones ping this often; the room drops anyone silent for DROP_MS. */
export const PING_MS = 5_000;
export const DROP_MS = 15_000;
/** Phones send their state at most this often. */
export const SEND_MS = 200;

export const CHARACTER_IDS = ['tennis_boy', 'ponytail_girl', 'football_teen', 'runner', 'club_dad', 'hijabi_girl'] as const;
export const DIRS = ['south', 'east', 'north', 'west'] as const;
/** Names are two word indices (adjective, noun) shown in each phone's language, or a custom text name. */
export const NAME_WORDS = 16;
export const NAME_MAX = 20;
export type Name = [adj: number, noun: number] | string;

export type CharacterId = (typeof CHARACTER_IDS)[number];
export type Dir = (typeof DIRS)[number];

/** What a phone says about its own player. */
export interface Me { char: CharacterId; name: Name; x: number; y: number; dir: Dir; moving: boolean }
/** A player as others see them. */
export interface Player extends Me { id: string }

/** The tennis courts zone of the map (a test checks it against public/maps/ngsc.tmj). Only players standing here can queue. */
export const TENNIS_COURTS = { x: 1376, y: 480, width: 800, height: 352 };
export const atCourts = (x: number, y: number) =>
  x >= TENNIS_COURTS.x && x < TENNIS_COURTS.x + TENNIS_COURTS.width && y >= TENNIS_COURTS.y && y < TENNIS_COURTS.y + TENNIS_COURTS.height;

/** Server → phone. */
export type ServerMsg =
  | { t: 'welcome'; id: string; players: Player[] }
  | { t: 'player'; p: Player } // joined or changed
  | { t: 'leave'; id: string }
  | { t: 'queued'; on: boolean } // your place in the "Play tennis" queue, as the server sees it
  | { t: 'paired'; match: string; key: string; side: 'a' | 'b'; opponent: Player };

/** One player as the match room knows them. */
export interface MatchPlayer { char: CharacterId; name: Name }

/** Match room -> phone. `s` is the whole match 20 times a second, positions rounded to whole pixels. */
export type MatchServerMsg =
  | { t: 'start'; side: 'a' | 'b'; a: MatchPlayer; b: MatchPlayer }
  | { t: 's'; tick: number; phase: 'countdown' | 'serve' | 'rally' | 'point' | 'over'; server: 'a' | 'b';
      score: [number, number]; a: [x: number, y: number, swing: number]; b: [x: number, y: number, swing: number];
      ball: [x: number, y: number, height: number] | null; point: 'a' | 'b' | null; winner: 'a' | 'b' | null; forfeit: boolean;
      paused: 'a' | 'b' | null; wait: number } // paused: that side dropped; wait: seconds left for them to come back
  | { t: 'cancel' }; // the opponent never arrived

/** Phone -> match room: which way you are pushing (each -1..1), or a swing. */
export type MatchClientMsg = { t: 'move'; dx: number; dy: number } | { t: 'swing' };

const unit = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v) && v >= -1 && v <= 1;

export function parseMatchClient(raw: unknown): MatchClientMsg | null {
  if (typeof raw !== 'string' || raw.length > 100) return null;
  try {
    const m = JSON.parse(raw);
    if (m?.t === 'swing') return { t: 'swing' };
    if (m?.t === 'move' && unit(m.dx) && unit(m.dy)) return { t: 'move', dx: m.dx, dy: m.dy };
  } catch {
    // not JSON
  }
  return null;
}

/** Phone → server. */
export type ClientMsg = ({ t: 'me' } & Me) | { t: 'queue'; on: boolean };

const MAX_COORD = 10_000;
const word = (v: unknown) => Number.isInteger(v) && (v as number) >= 0 && (v as number) < NAME_WORDS;
const coord = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v) && v >= 0 && v <= MAX_COORD;
const hasControl = (s: string) => [...s].some((c) => {
  const cp = c.codePointAt(0)!;
  return cp < 0x20 || cp === 0x7f;
});

/** Trim and collapse spaces in a custom player name; null when empty, too long, or containing control chars. */
export function cleanName(v: unknown): string | null {
  if (typeof v !== 'string' || hasControl(v)) return null;
  const s = v.trim().replace(/\s+/g, ' ');
  return s.length >= 1 && s.length <= NAME_MAX ? s : null;
}

/** Validate either a word-pair Name or a custom text Name; returns the normalized Name or null. */
export function parseName(v: unknown): Name | null {
  if (Array.isArray(v) && v.length === 2 && v.every(word)) return [v[0], v[1]];
  return cleanName(v);
}

/** Validate a phone's message on the server; anything malformed is null. */
export function parseClient(raw: unknown): ClientMsg | null {
  if (typeof raw !== 'string' || raw.length > 200) return null;
  let m: Record<string, unknown>;
  try {
    m = JSON.parse(raw);
  } catch {
    return null;
  }
  if (m?.t === 'queue') return typeof m.on === 'boolean' ? { t: 'queue', on: m.on } : null;
  const name = parseName(m?.name);
  if (m?.t !== 'me' || !CHARACTER_IDS.includes(m.char as CharacterId) || !DIRS.includes(m.dir as Dir)
    || !coord(m.x) || !coord(m.y) || typeof m.moving !== 'boolean' || name === null) return null;
  // rebuild so extra fields never reach other phones
  return { t: 'me', char: m.char as CharacterId, name, x: m.x, y: m.y, dir: m.dir as Dir, moving: m.moving };
}
