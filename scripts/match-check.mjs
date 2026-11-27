// Checks the match room with scripted phones: pairing hands over a match, wrong keys are refused, a full match is
// played to 5 (side a serves at once, side b never swings, so each wins its own serves), and a dropped player loses by forfeit.
// Usage: node scripts/match-check.mjs [ws://localhost:8787]   (takes about 2 minutes)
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
async function pair(nameA, nameB) {
  const a = sock(`${BASE}/world`), b = sock(`${BASE}/world`);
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

const bad = sock(`${BASE}/match/${pa.match}?key=nope`);
const badResult = await bad.ready.then(() => 'open', () => 'refused');
check('a wrong key is refused', badResult === 'refused');

const ma = sock(`${BASE}/match/${pa.match}?key=${pa.key}`), mb = sock(`${BASE}/match/${pb.match}?key=${pb.key}`);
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

// forfeit: b drops mid-match
const { a: wa2, b: wb2, pa: pa2, pb: pb2 } = await pair([3, 3], [4, 4]);
const fa = sock(`${BASE}/match/${pa2.match}?key=${pa2.key}`), fb = sock(`${BASE}/match/${pb2.match}?key=${pb2.key}`);
await Promise.all([fa.ready, fb.ready]); await sleep(1000);
fb.ws.close(); await sleep(500);
const f = fa.last('s');
check('a player who drops loses by forfeit', f?.phase === 'over' && f.winner === 'a' && f.forfeit === true);

for (const s of [wa, wb, wa2, wb2, ma, mb, fa]) s.ws.close();
