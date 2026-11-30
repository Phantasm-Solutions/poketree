import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import manifest from '../assets/manifest.json';
import { arrivalTile, buildGrid, clearOf, findPath, isBlocked, move, nearestFree, reachable, zoneAt } from './world';

// 6 x 4 tiles of 32 px; '#' blocked
const rows = ['......', '..#...', '..#...', '......'];
const grid = buildGrid(6, 4, 32, rows.join('').split('').map((c) => (c === '#' ? 1 : 0)), []);

describe('world', () => {
  it('blocks the bottom row under solid props only', () => {
    const g = buildGrid(4, 4, 32, new Array(16).fill(0), [
      { x: 32, y: 0, width: 64, height: 64, solid: true },
      { x: 0, y: 64, width: 32, height: 32, solid: false },
    ]);
    expect([isBlocked(g, 1, 1), isBlocked(g, 2, 1), isBlocked(g, 1, 0), isBlocked(g, 0, 2)]).toEqual([true, true, false, false]);
  });

  it('stops at walls and slides along them', () => {
    // feet at the middle of tile (1, 1), walking right into the wall at x = 64
    expect(move(grid, 48, 60, 20, 0)).toEqual({ x: 48, y: 60 });
    expect(move(grid, 48, 60, 20, 4)).toEqual({ x: 48, y: 64 });
    expect(move(grid, 48, 20, 4, 0)).toEqual({ x: 52, y: 20 });
  });

  it('paths around walls without cutting corners', () => {
    const p = findPath(grid, [1, 2], [3, 2])!;
    expect(p.at(-1)).toEqual([3, 2]);
    expect(p.some(([x, y]) => isBlocked(grid, x, y))).toBe(false);
    expect(findPath(grid, [1, 1], [1, 1])).toEqual([]);
    expect(findPath(grid, [0, 0], [2, 1])).toBeNull();
  });

  it('finds the nearest free tile to a blocked tap', () => {
    expect(nearestFree(grid, 2, 1)).not.toEqual([2, 1]);
    expect(nearestFree(grid, 0, 0)).toEqual([0, 0]);
  });

  it('only counts tiles you can walk to as reachable', () => {
    // the right column is walled off by a full blocked column
    const g = buildGrid(4, 2, 32, [0, 0, 1, 0, 0, 0, 1, 0], []);
    const r = reachable(g, 0, 0);
    expect([...r]).toEqual([1, 1, 0, 0, 1, 1, 0, 0]);
    expect(nearestFree(g, 3, 0)).toEqual([3, 0]);
    expect(nearestFree(g, 3, 0, r)).toEqual([1, 0]);
    expect([...clearOf(g, r, [{ x: 20, y: 0, width: 20, height: 20 }])]).toEqual([0, 0, 0, 0, 1, 1, 0, 0]);
  });

  it('names the zone under a point', () => {
    const zones = [{ name: 'greenheart', x: 0, y: 0, width: 64, height: 64 }];
    expect(zoneAt(zones, 10, 10)).toBe('greenheart');
    expect(zoneAt(zones, 64, 10)).toBeNull();
  });

  it('can walk from the spawn to the tennis courts on the real map', () => {
    interface L { name: string; data?: number[]; objects?: { name: string; type: string; x: number; y: number; width: number; height: number; properties?: { value: boolean }[] }[] }
    const map = JSON.parse(readFileSync(new URL(`../public/${manifest.maps.ngsc}`, import.meta.url), 'utf8')) as { width: number; height: number; tilewidth: number; layers: L[] };
    const layer = (n: string) => map.layers.find((l) => l.name === n)!;
    const props = layer('props').objects!.map((o) => ({ ...o, solid: !!o.properties?.[0]?.value }));
    const g = buildGrid(map.width, map.height, map.tilewidth, layer('collision').data!, props);
    const spawn = layer('zones').objects!.find((o) => o.type === 'spawn')!;
    const courts = layer('zones').objects!.find((o) => o.name === 'tennis_courts')!;
    const from: [number, number] = [Math.floor(spawn.x / 32), Math.floor(spawn.y / 32)];
    expect(isBlocked(g, ...from)).toBe(false);
    const to = nearestFree(g, Math.floor((courts.x + courts.width / 2) / 32), Math.floor((courts.y + courts.height / 2) / 32))!;
    expect(findPath(g, from, to)).not.toBeNull();

    // Navigate lands inside every place, on a tile you could have walked to from the spawn, not under a prop
    const reach = clearOf(g, reachable(g, ...from), props);
    const zones = layer('zones').objects!.filter((o) => o.type === 'zone');
    for (const z of zones) {
      const t = arrivalTile(g, z, reach);
      expect(t, z.name).not.toBeNull();
      expect(zoneAt(zones, t![0] * 32 + 16, t![1] * 32 + 28), z.name).toBe(z.name);
    }
  });
});
