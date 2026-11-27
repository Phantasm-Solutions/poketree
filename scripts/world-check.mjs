// Checks the world room with scripted phones: join, move, rate limit, bad input, leave, 15 s silence drop.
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
