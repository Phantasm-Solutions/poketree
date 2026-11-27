// Messages between phones and the game server (server/). Shared so both sides agree on the shape.

export const WORLD_PATH = '/world';

/** Plain-text keepalive; the server answers 'pong' without waking the room. */
export const PING = 'ping';
export const PONG = 'pong';
/** Phones ping this often; the room drops anyone silent for DROP_MS. */
export const PING_MS = 5_000;
export const DROP_MS = 15_000;
/** Phones send their state at most this often. */
export const SEND_MS = 200;

export const CHARACTER_IDS = ['tennis_boy', 'ponytail_girl', 'football_teen', 'runner', 'club_dad', 'hijabi_girl'] as const;
export const DIRS = ['south', 'east', 'north', 'west'] as const;
/** Names are two word indices (adjective, noun); each phone shows them in its own language. No typing, because children play. */
export const NAME_WORDS = 16;
export type Name = [adj: number, noun: number];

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
  | { t: 'paired'; match: string; side: 'a' | 'b'; opponent: Player };

/** Phone → server. */
export type ClientMsg = ({ t: 'me' } & Me) | { t: 'queue'; on: boolean };

const MAX_COORD = 10_000;
const word = (v: unknown) => Number.isInteger(v) && (v as number) >= 0 && (v as number) < NAME_WORDS;
const coord = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v) && v >= 0 && v <= MAX_COORD;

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
  if (m?.t !== 'me' || !CHARACTER_IDS.includes(m.char as CharacterId) || !DIRS.includes(m.dir as Dir)
    || !coord(m.x) || !coord(m.y) || typeof m.moving !== 'boolean'
    || !Array.isArray(m.name) || m.name.length !== 2 || !m.name.every(word)) return null;
  // rebuild so extra fields never reach other phones
  return { t: 'me', char: m.char as CharacterId, name: [m.name[0], m.name[1]], x: m.x, y: m.y, dir: m.dir as Dir, moving: m.moving };
}
