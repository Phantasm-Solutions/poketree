// Checks the world room with scripted phones: join, move, rate limit, bad input, leave, tennis queue, 15 s silence drop.
// Usage: node scripts/world-check.mjs [ws://localhost:8787/world]   (takes about 45 s)
const URL = process.argv[2] ?? 'ws://localhost:8787/world';
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
function phone(name, { ping = true } = {}) {
  const ws = new WebSocket(URL);
  const log = [];
  ws.onmessage = (e) => { if (e.data !== 'pong') log.push(JSON.parse(e.data)); };
  const timer = ping ? setInterval(() => ws.readyState === 1 && ws.send('ping'), 5000) : null;
  const ready = new Promise((r) => { ws.onopen = r; });
  return { name, ws, log, ready, send: (o) => ws.send(typeof o === 'string' ? o : JSON.stringify(o)),
    close: () => { clearInterval(timer); ws.close(); }, last: (t) => log.filter((m) => m.t === t).at(-1),
    // state messages about one player (other open tabs may share the room)
    of: (id) => log.filter((m) => m.t === 'player' && m.p.id === id).map((m) => m.p) };
}
const me = (x, y, extra = {}) => ({ t: 'me', char: 'runner', name: [0, 0], x, y, dir: 'east', moving: true, ...extra });
const check = (label, cond) => { console.log(cond ? 'PASS' : 'FAIL', label); if (!cond) process.exitCode = 1; };

const a = phone('a'); await a.ready; await sleep(200);
const base = a.last('welcome').players.length; // other open tabs may already be in the room
check('a gets a welcome with an id', typeof a.last('welcome')?.id === 'string');
a.send(me(100, 200));
const b = phone('b'); await b.ready; await sleep(300);
const bw = b.last('welcome');
const aP = bw.players.find((p) => p.id === a.last('welcome').id);
check('b sees a in welcome', bw.players.length === base + 1 && aP?.x === 100 && aP.char === 'runner');
const aId = aP.id;
b.send(me(300, 400, { char: 'club_dad', dir: 'north', moving: false })); await sleep(300);
const bId = b.last('welcome').id;
check('a told b joined', a.of(bId).at(-1)?.char === 'club_dad' && a.of(bId).at(-1).y === 400);
check('b gets no echo of its own state', b.of(bId).length === 0);
a.send(me(110, 200)); await sleep(300);
check('b sees a move', b.of(aId).at(-1)?.x === 110);
const before = b.of(aId).length;
a.send(me(120, 200)); a.send(me(130, 200)); await sleep(300);
check('state faster than 100 ms dropped', b.of(aId).length === before + 1 && b.of(aId).at(-1).x === 120);
await sleep(150);
a.send(me(-5, 200)); a.send('{"t":"me","char":"boss","x":1,"y":1,"dir":"east","moving":true}'); a.send('hello'); await sleep(300);
check('bad messages not passed on', b.of(aId).at(-1).x === 120);
a.close(); await sleep(400);
check('b told a left', b.last('leave')?.id === aId);

// "Play tennis" queue: only at the courts, first two waiting are paired, cancel and walking off leave the queue
const COURT = [1700, 600];
const at = async (ph, [x, y]) => { ph.send(me(x, y)); await sleep(150); };
const q1 = phone('q1'); await q1.ready; await at(q1, [100, 100]);
q1.send({ t: 'queue', on: true }); await sleep(300);
check('queue refused away from the courts', q1.last('queued')?.on === false);
q1.send(me(...COURT)); q1.send({ t: 'queue', on: true }); await sleep(300); // right after a move: must not be rate-limited
check('queue accepted at the courts', q1.last('queued')?.on === true);
const q2 = phone('q2'); await q2.ready; await at(q2, COURT); q2.send({ t: 'queue', on: true }); await sleep(300);
const p1 = q1.last('paired'), p2 = q2.last('paired');
check('first two waiting are paired into one match', !!p1 && !!p2 && p1.match === p2.match);
check('the one who waited is side a, the other b', p1?.side === 'a' && p2?.side === 'b');
check('each is told who the opponent is', p1?.opponent.id === q2.last('welcome').id && p2?.opponent.id === q1.last('welcome').id);
const q3 = phone('q3'); await q3.ready; await at(q3, COURT); q3.send({ t: 'queue', on: true }); await sleep(300);
check('a third player waits', q3.last('queued')?.on === true && !q3.last('paired'));
await at(q3, [100, 100]); await sleep(150);
check('walking off the courts leaves the queue', q3.last('queued')?.on === false);
const q4 = phone('q4'); await q4.ready; await at(q4, COURT); q4.send({ t: 'queue', on: true }); await sleep(200);
q4.send({ t: 'queue', on: false }); await sleep(200);
check('pressing again cancels', q4.last('queued')?.on === false);
const q5 = phone('q5'); await q5.ready; await at(q5, COURT); q5.send({ t: 'queue', on: true }); await sleep(200);
q5.close(); await sleep(300);
const q6 = phone('q6'); await q6.ready; await at(q6, COURT); q6.send({ t: 'queue', on: true }); await sleep(300);
check('nobody is paired with a cancelled or closed player', q6.last('queued')?.on === true && !q6.last('paired'));
for (const ph of [q1, q2, q3, q4, q6]) ph.close();

// silent phone: sends state once, then never pings
const z = phone('z', { ping: false }); await z.ready; z.send(me(50, 50)); await sleep(300);
const zId = z.last('welcome').id;
check('b sees silent phone join', b.of(zId).at(-1)?.x === 50);
const t0 = Date.now();
while (b.last('leave')?.id !== zId && Date.now() - t0 < 30000) await sleep(250);
const took = (Date.now() - t0 + 300) / 1000;
check(`silent phone dropped after ${took.toFixed(1)} s (want 15-21)`, took >= 15 && took <= 21);
// pinging phone stays
const c = phone('c'); await c.ready; await sleep(200);
check('b still listed after 20 s of pings only', c.last('welcome').players.some((p) => p.id === bId));
b.close(); c.close(); z.close();
