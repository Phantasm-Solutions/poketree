// Walking rules for the map: a grid of blocked tiles, wall-sliding movement, tap-to-move paths
// and named zones. Pure functions so they can be tested without Phaser.

export interface Grid {
  w: number;
  h: number;
  tile: number;
  blocked: Uint8Array; // 1 = can't stand here
}

export interface Rect {
  x: number;
  y: number;
  width: number;
  height: number;
}

export interface Solid extends Rect {
  solid: boolean;
}

/** Blocked tiles from the collision layer, plus the bottom row of tiles under every solid prop. */
export function buildGrid(w: number, h: number, tile: number, collision: number[], props: Solid[]): Grid {
  const blocked = new Uint8Array(w * h);
  collision.forEach((g, i) => (blocked[i] = g ? 1 : 0));
  for (const p of props) {
    if (!p.solid) continue;
    const row = Math.floor((p.y + p.height - 1) / tile);
    for (let tx = Math.floor(p.x / tile); tx <= Math.floor((p.x + p.width - 1) / tile); tx++)
      if (tx >= 0 && tx < w && row >= 0 && row < h) blocked[row * w + tx] = 1;
  }
  return { w, h, tile, blocked };
}

export const isBlocked = (g: Grid, tx: number, ty: number): boolean =>
  tx < 0 || ty < 0 || tx >= g.w || ty >= g.h || g.blocked[ty * g.w + tx] === 1;

// The character collides with a small box at its feet, not its whole sprite.
export const FEET = { halfW: 6, h: 6 };

function feetHit(g: Grid, x: number, y: number): boolean {
  const x0 = Math.floor((x - FEET.halfW) / g.tile), x1 = Math.floor((x + FEET.halfW - 1) / g.tile);
  const y0 = Math.floor((y - FEET.h) / g.tile), y1 = Math.floor((y - 1) / g.tile);
  for (let ty = y0; ty <= y1; ty++) for (let tx = x0; tx <= x1; tx++) if (isBlocked(g, tx, ty)) return true;
  return false;
}

/** Move feet position (x, y) by (dx, dy), one axis at a time so the character slides along walls. */
export function move(g: Grid, x: number, y: number, dx: number, dy: number): { x: number; y: number } {
  if (dx && !feetHit(g, x + dx, y)) x += dx;
  if (dy && !feetHit(g, x, y + dy)) y += dy;
  return { x, y };
}

/** Nearest free tile to (tx, ty) by breadth-first search; the tile itself when free. `allowed` limits it to tiles marked 1. */
export function nearestFree(g: Grid, tx: number, ty: number, allowed?: Uint8Array): [number, number] | null {
  tx = Math.min(Math.max(tx, 0), g.w - 1);
  ty = Math.min(Math.max(ty, 0), g.h - 1);
  const seen = new Uint8Array(g.w * g.h);
  const q: [number, number][] = [[tx, ty]];
  seen[ty * g.w + tx] = 1;
  for (let i = 0; i < q.length; i++) {
    const [x, y] = q[i];
    if (!isBlocked(g, x, y) && (!allowed || allowed[y * g.w + x])) return [x, y];
    for (const [nx, ny] of [[x + 1, y], [x - 1, y], [x, y + 1], [x, y - 1]])
      if (nx >= 0 && ny >= 0 && nx < g.w && ny < g.h && !seen[ny * g.w + nx]) {
        seen[ny * g.w + nx] = 1;
        q.push([nx, ny]);
      }
  }
  return null;
}

/** Tiles reachable on foot from (tx, ty), as 1s; so a jump never lands in a walled-off pocket. */
export function reachable(g: Grid, tx: number, ty: number): Uint8Array {
  const seen = new Uint8Array(g.w * g.h);
  if (isBlocked(g, tx, ty)) return seen;
  const q: [number, number][] = [[tx, ty]];
  seen[ty * g.w + tx] = 1;
  for (let i = 0; i < q.length; i++) {
    const [x, y] = q[i];
    for (const [nx, ny] of [[x + 1, y], [x - 1, y], [x, y + 1], [x, y - 1]])
      if (!isBlocked(g, nx, ny) && !seen[ny * g.w + nx]) {
        seen[ny * g.w + nx] = 1;
        q.push([nx, ny]);
      }
  }
  return seen;
}

/** `tiles` without any tile a prop's picture overlaps, so a jump never hides the character behind a slide or a tree. */
export function clearOf(g: Grid, tiles: Uint8Array, props: Rect[]): Uint8Array {
  const out = tiles.slice();
  for (const p of props)
    for (let ty = Math.floor(p.y / g.tile); ty <= Math.floor((p.y + p.height - 1) / g.tile); ty++)
      for (let tx = Math.floor(p.x / g.tile); tx <= Math.floor((p.x + p.width - 1) / g.tile); tx++)
        if (tx >= 0 && ty >= 0 && tx < g.w && ty < g.h) out[ty * g.w + tx] = 0;
  return out;
}

/**
 * Shortest tile path (A*, 8 directions, no cutting blocked corners) from one tile to another.
 * Returns the tiles after the start, ending at the goal; [] when already there; null if unreachable.
 */
export function findPath(g: Grid, from: [number, number], to: [number, number]): [number, number][] | null {
  const idx = (x: number, y: number) => y * g.w + x;
  const start = idx(...from), goal = idx(...to);
  if (start === goal) return [];
  if (isBlocked(g, ...to)) return null;
  const cost = new Float64Array(g.w * g.h).fill(Infinity);
  const came = new Int32Array(g.w * g.h).fill(-1);
  const h = (i: number) => {
    const dx = Math.abs((i % g.w) - to[0]), dy = Math.abs(Math.floor(i / g.w) - to[1]);
    return Math.max(dx, dy) + (Math.SQRT2 - 1) * Math.min(dx, dy);
  };
  // shortcut: linear-scan open list, fine for this 96 x 68 map; use a heap if maps grow a lot
  const open = new Set<number>([start]);
  const score = new Map<number, number>([[start, h(start)]]);
  cost[start] = 0;
  while (open.size) {
    let cur = -1, best = Infinity;
    for (const i of open) {
      if (score.get(i)! < best) {
        best = score.get(i)!;
        cur = i;
      }
    }
    if (cur === goal) break;
    open.delete(cur);
    const cx = cur % g.w, cy = Math.floor(cur / g.w);
    for (let dy = -1; dy <= 1; dy++)
      for (let dx = -1; dx <= 1; dx++) {
        if (!dx && !dy) continue;
        const nx = cx + dx, ny = cy + dy;
        if (isBlocked(g, nx, ny)) continue;
        if (dx && dy && (isBlocked(g, cx + dx, cy) || isBlocked(g, cx, cy + dy))) continue;
        const n = idx(nx, ny), c = cost[cur] + (dx && dy ? Math.SQRT2 : 1);
        if (c < cost[n]) {
          cost[n] = c;
          came[n] = cur;
          score.set(n, c + h(n));
          open.add(n);
        }
      }
  }
  if (came[goal] < 0) return null;
  const path: [number, number][] = [];
  for (let i = goal; i !== start; i = came[i]) path.push([i % g.w, Math.floor(i / g.w)]);
  return path.reverse();
}

/** Name of the zone containing point (x, y), or null; the smallest one where zones overlap (the pitch inside the track). */
export const zoneAt = (zones: Zone[], x: number, y: number): string | null =>
  zones.filter((z) => x >= z.x && x < z.x + z.width && y >= z.y && y < z.y + z.height)
    .reduce<Zone | null>((best, z) => (!best || z.width * z.height < best.width * best.height ? z : best), null)?.name ?? null;

export type Zone = Rect & { name: string };

// Where a zone's title sits and where Navigate lands, as a fraction of its box; the centre unless set here.
// The running track's centre is the football pitch, so its title and landing go on the north straight; the main pool
// and covered hall sit side by side, so their titles go to opposite ends to stay apart on a phone.
const ANCHOR: Record<string, [number, number]> = { running_track: [0.5, 0.09], pool_main: [0.5, 0.1], covered_hall: [0.5, 0.95] };
export function zoneAnchor(z: Zone): { x: number; y: number } {
  const [fx, fy] = ANCHOR[z.name] ?? [0.5, 0.5];
  return { x: z.x + z.width * fx, y: z.y + z.height * fy };
}

/** Where Navigate puts you for a zone: the tile nearest its anchor, inside the zone, that you could reach on foot. */
export function arrivalTile(g: Grid, z: Zone, reach: Uint8Array): [number, number] | null {
  const a = zoneAnchor(z);
  const inside = reach.map((r, i) => {
    const x = (i % g.w) * g.tile + g.tile / 2, y = Math.floor(i / g.w) * g.tile + g.tile / 2;
    return r && x >= z.x && x < z.x + z.width && y >= z.y && y < z.y + z.height ? 1 : 0;
  });
  return nearestFree(g, Math.floor(a.x / g.tile), Math.floor(a.y / g.tile), inside.includes(1) ? inside : reach);
}
