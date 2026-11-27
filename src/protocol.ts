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
export type CharacterId = (typeof CHARACTER_IDS)[number];
export type Dir = (typeof DIRS)[number];

/** What a phone says about its own player. */
export interface Me { char: CharacterId; x: number; y: number; dir: Dir; moving: boolean }
/** A player as others see them. */
export interface Player extends Me { id: string }

/** Server → phone. */
export type ServerMsg =
  | { t: 'welcome'; id: string; players: Player[] }
  | { t: 'player'; p: Player } // joined or changed
  | { t: 'leave'; id: string };

/** Phone → server. */
export type ClientMsg = { t: 'me' } & Me;

const MAX_COORD = 10_000;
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
  if (m?.t !== 'me' || !CHARACTER_IDS.includes(m.char as CharacterId) || !DIRS.includes(m.dir as Dir)
    || !coord(m.x) || !coord(m.y) || typeof m.moving !== 'boolean') return null;
  // rebuild so extra fields never reach other phones
  return { t: 'me', char: m.char as CharacterId, x: m.x, y: m.y, dir: m.dir as Dir, moving: m.moving };
}
