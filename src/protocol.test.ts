import { describe, expect, it } from 'vitest';
import { parseClient } from './protocol';

const ok = { t: 'me', char: 'runner', x: 10, y: 20, dir: 'east', moving: true };
const raw = (o: object) => JSON.stringify(o);

describe('parseClient', () => {
  it('accepts a valid state and drops extra fields', () => {
    expect(parseClient(raw({ ...ok, name: 'x' }))).toEqual(ok);
  });

  it.each([
    ['not JSON', '{'],
    ['null', 'null'],
    ['unknown type', raw({ ...ok, t: 'chat' })],
    ['unknown character', raw({ ...ok, char: 'boss' })],
    ['bad direction', raw({ ...ok, dir: 'up' })],
    ['negative x', raw({ ...ok, x: -1 })],
    ['huge y', raw({ ...ok, y: 1e9 })],
    ['string coordinate', raw({ ...ok, x: '5' })],
    ['missing moving', raw({ ...ok, moving: undefined })],
    ['too long', raw({ ...ok, pad: 'a'.repeat(300) })],
  ])('rejects %s', (_n, s) => {
    expect(parseClient(s)).toBeNull();
  });
});
