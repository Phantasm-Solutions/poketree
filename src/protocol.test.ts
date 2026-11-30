import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import manifest from '../assets/manifest.json';
import { NAME_MAX, TENNIS_COURTS, cleanMemberNo, cleanName, cleanPhone, isRude, parseClient, parseMatchClient, validDevice } from './protocol';

const ok = { t: 'me', char: 'runner', name: [3, 15], x: 10, y: 20, dir: 'east', moving: true };
const raw = (o: object) => JSON.stringify(o);

describe('parseClient', () => {
  it('accepts a valid state and drops extra fields', () => {
    expect(parseClient(raw({ ...ok, extra: 'x' }))).toEqual(ok);
  });

  it('accepts and normalizes custom text names', () => {
    expect(parseClient(raw({ ...ok, name: '  Bob   Ali  ' }))).toEqual({ ...ok, name: 'Bob Ali' });
    expect(parseClient(raw({ ...ok, name: 'سيف' }))).toEqual({ ...ok, name: 'سيف' });
  });

  it('accepts joining and leaving the tennis queue', () => {
    expect(parseClient(raw({ t: 'queue', on: true, x: 1 }))).toEqual({ t: 'queue', on: true });
    expect(parseClient(raw({ t: 'queue', on: 'yes' }))).toBeNull();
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
    ['missing name', raw({ ...ok, name: undefined })],
    ['name word out of range', raw({ ...ok, name: [0, 16] })],
    ['fractional name word', raw({ ...ok, name: [0.5, 1] })],
    ['three-word name', raw({ ...ok, name: [0, 1, 2] })],
    ['empty text name', raw({ ...ok, name: '   ' })],
    ['too long text name', raw({ ...ok, name: 'a'.repeat(NAME_MAX + 1) })],
    ['control chars in name', raw({ ...ok, name: 'Bob\n' })],
    ['too long', raw({ ...ok, pad: 'a'.repeat(300) })],
  ])('rejects %s', (_n, s) => {
    expect(parseClient(s)).toBeNull();
  });
});

describe('TENNIS_COURTS', () => {
  it('matches the tennis courts zone in the map', () => {
    const map = JSON.parse(readFileSync(new URL(`../public/${manifest.maps.ngsc}`, import.meta.url), 'utf8')) as
      { layers: { name: string; objects?: { name: string; x: number; y: number; width: number; height: number }[] }[] };
    const z = map.layers.find((l) => l.name === 'zones')!.objects!.find((o) => o.name === 'tennis_courts')!;
    expect({ x: z.x, y: z.y, width: z.width, height: z.height }).toEqual(TENNIS_COURTS);
  });
});

describe('parseMatchClient', () => {
  it('accepts moves within -1..1 and swings, rebuilt without extra fields', () => {
    expect(parseMatchClient(JSON.stringify({ t: 'move', dx: -1, dy: 0.5, x: 9 }))).toEqual({ t: 'move', dx: -1, dy: 0.5 });
    expect(parseMatchClient(JSON.stringify({ t: 'swing', power: 99 }))).toEqual({ t: 'swing' });
  });

  it.each([
    ['too fast', { t: 'move', dx: 2, dy: 0 }],
    ['not a number', { t: 'move', dx: '1', dy: 0 }],
    ['unknown', { t: 'score', a: 5 }],
  ])('rejects %s', (_n, m) => {
    expect(parseMatchClient(JSON.stringify(m))).toBeNull();
  });
});

describe('validDevice', () => {
  it('accepts random ids and nothing else', () => {
    expect(validDevice(crypto.randomUUID())).toBe(true);
    for (const bad of ['', 'short', 'a b c d e f g h', 'x'.repeat(65), '<script>alert(1)</script>', 42]) expect(validDevice(bad)).toBe(false);
  });
});

describe('accounts and friends', () => {
  it('accepts sign-in, auth, sign-out, account and friend messages, and nothing malformed', () => {
    const token = 'A'.repeat(43), id = '0b6f1f0e-1c2d-4e5f-8a9b-0c1d2e3f4a5b';
    expect(parseClient(JSON.stringify({ t: 'signin', member: '1234', phone: '01001234567', x: 1 }))).toEqual({ t: 'signin', member: '1234', phone: '01001234567' });
    expect(parseClient(JSON.stringify({ t: 'auth', token }))).toEqual({ t: 'auth', token });
    expect(parseClient(JSON.stringify({ t: 'auth', token: 'short' }))).toBeNull();
    expect(parseClient('{"t":"signout"}')).toEqual({ t: 'signout' });
    expect(parseClient('{"t":"account"}')).toEqual({ t: 'account' });
    expect(parseClient(JSON.stringify({ t: 'friend', id, on: true }))).toEqual({ t: 'friend', id, on: true });
    expect(parseClient(JSON.stringify({ t: 'friend', id: 'not-a-member', on: true }))).toBeNull();
    expect(parseClient(JSON.stringify({ t: 'signin', member: 5, phone: '0100' }))).toBeNull();
  });

  it('normalizes membership and mobile numbers, Arabic digits included', () => {
    expect(cleanMemberNo(' ab-12 ')).toBe('AB-12');
    expect(cleanMemberNo('١٢٣٤')).toBe('1234');
    expect(cleanMemberNo('1')).toBeNull();
    expect(cleanMemberNo('12 34; drop')).toBeNull();
    expect(cleanPhone('0100 123 4567')).toBe('+201001234567');
    expect(cleanPhone('٠١٠٠١٢٣٤٥٦٧')).toBe('+201001234567');
    expect(cleanPhone('00201001234567')).toBe('+201001234567');
    expect(cleanPhone('+44 20 7946 0958')).toBe('+442079460958');
    expect(cleanPhone('12345')).toBeNull();
    expect(cleanPhone('call me')).toBeNull();
  });

  it('refuses rude typed names, disguised or in Arabic, and keeps harmless ones', () => {
    for (const bad of ['fuck', 'F.u.c.k', 'sh1t head', 'big ass', 'شرموط', 'كس امك', 'ابن الكلب', 'متـــناك']) expect(cleanName(bad), bad).toBeNull();
    for (const ok of ['Class Act', 'Grape Juice', 'Dickens', 'Sara', 'سارة', 'كسبان', 'Assem']) expect(cleanName(ok), ok).toBe(ok);
    expect(isRude('Scunthorpe')).toBe(true); // the price of matching anywhere: rare, and the player just picks another name
  });
});
