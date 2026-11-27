// Checks the match room with scripted phones: pairing hands over a match, a wrong key or device is refused, a full
// match is played to 5 (side a serves at once, side b never swings, so each wins its own serves), a dropped player
// can rejoin within 15 s, and one who stays away loses by forfeit.
// Usage: node scripts/match-check.mjs [ws://localhost:8787]   (takes about 2.5 minutes)
const BASE = process.argv[2] ?? 'ws://localhost:8787';
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const check = (label, cond) => { console.log(cond ? 'PASS' : 'FAIL', label); if (!cond) process.exitCode = 1; };

function sock(url) {
  const ws = new WebSocket(url);
  const log = [];
  ws.onmessage = (e) => { if (e.data !== 'pong') log.push(JSON.parse(e.data)); };
  const ready = new Promise((r, j) => { ws.onopen = r; ws.onerror = j; });
  const closed = new Promise((r) => { ws.onclose = (e) => r(e.code); });
  return { ws, log, ready, closed, send: (o) => ws.send(JSON.stringify(o)), last: (t) => log.filter((m) => m.t === t).at(-1) };
}

/** Two phones walk onto the courts and queue; returns their `paired` messages. */
const devA = `check-a-${Date.now()}`, devB = `check-b-${Date.now()}`;
const room = (p, dev) => `${BASE}/match/${p.match}?key=${p.key}&device=${dev}`;
const live = async (p, dev) => (await fetch(room(p, dev).replace(/^ws/, 'http'))).status;

async function pair(nameA, nameB) {
  const a = sock(`${BASE}/world?device=${devA}`), b = sock(`${BASE}/world?device=${devB}`);
  await Promise.all([a.ready, b.ready]);
  a.send({ t: 'me', char: 'runner', name: nameA, x: 1700, y: 600, dir: 'north', moving: false });
  b.send({ t: 'me', char: 'club_dad', name: nameB, x: 1720, y: 600, dir: 'north', moving: false });
  await sleep(150);
  a.send({ t: 'queue', on: true }); await sleep(150);
  b.send({ t: 'queue', on: true }); await sleep(400);
  return { a, b, pa: a.last('paired'), pb: b.last('paired') };
}

const { a: wa, b: wb, pa, pb } = await pair([1, 1], [2, 2]);
check('pairing gives each phone the match and its own key', pa && pb && pa.match === pb.match && pa.key !== pb.key);

const refused = (url) => sock(url).ready.then(() => false, () => true);
check('a wrong key is refused', await refused(`${BASE}/match/${pa.match}?key=nope&device=${devA}`));
check('the right key from another device is refused', await refused(room(pa, devB)));
check('the room says the match is on', (await live(pa, devA)) === 200 && (await live(pa, 'someone-else')) === 403);

const ma = sock(room(pa, devA)), mb = sock(room(pb, devB));
await Promise.all([ma.ready, mb.ready]); await sleep(300);
check('both get the start message with their side and both players', ma.last('start')?.side === 'a' && mb.last('start')?.side === 'b'
  && ma.last('start').b.char === 'club_dad');
await sleep(1000);
check('state arrives about 20 times a second', ma.log.filter((m) => m.t === 's').length >= 15);
// side a swings whenever it is its serve
const serve = setInterval(() => {
  const s = ma.last('s');
  if (s?.phase === 'serve' && s.server === 'a') ma.send({ t: 'swing' });
}, 100);
ma.send({ t: 'move', dx: 5, dy: 0 }); // out of range: ignored, the server stays in charge
const t0 = Date.now();
while (ma.last('s')?.phase !== 'over' && Date.now() - t0 < 150_000) await sleep(200);
clearInterval(serve);
const end = ma.last('s');
check(`the match ends at 5 (${end?.score} in ${Math.round((Date.now() - t0) / 1000)} s)`, end?.phase === 'over' && Math.max(...end.score) === 5);
check('both phones saw the same final score', JSON.stringify(mb.last('s')?.score) === JSON.stringify(end?.score));
check('the room closes after the match', (await Promise.race([ma.closed, sleep(8000).then(() => 'open')])) === 1000);
check('a finished match cannot be rejoined', (await live(pa, devA)) === 410);

// drop and rejoin: b drops mid-match and comes back after 3 s
const { a: wa2, b: wb2, pa: pa2, pb: pb2 } = await pair([3, 3], [4, 4]);
const fa = sock(room(pa2, devA));
let fb = sock(room(pb2, devB));
await Promise.all([fa.ready, fb.ready]); await sleep(4000); // past the countdown
const before = fa.last('s');
fb.ws.close(); await sleep(1500);
const p = fa.last('s');
check(`a drop pauses the match and counts down (${p?.wait} s left)`, p?.paused === 'b' && p.wait > 10 && p.wait <= 15);
const pausedTick = p.tick; await sleep(1000);
check('the match clock stands still while paused', fa.last('s').tick === pausedTick);
fb = sock(room(pb2, devB)); await fb.ready; await sleep(800);
const r = fa.last('s');
check('the same phone rejoins and play goes on, score kept', r.paused === null && r.phase !== 'over' && r.tick > pausedTick
  && JSON.stringify(r.score) === JSON.stringify(before.score) && fb.last('start')?.side === 'b');

// stay away: b drops for good and loses after 15 s
fb.ws.close();
const t1 = Date.now();
while (fa.last('s')?.phase !== 'over' && Date.now() - t1 < 25_000) await sleep(250);
const f = fa.last('s');
const waited = (Date.now() - t1) / 1000;
check(`a player who stays away loses by forfeit after 15 s (${waited.toFixed(1)} s)`, f?.phase === 'over' && f.winner === 'a' && f.forfeit
  && waited >= 14 && waited <= 17);

for (const s of [wa, wb, wa2, wb2, ma, mb, fa]) s.ws.close();
