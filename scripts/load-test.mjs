// Load test: N bots roam the map like phones (state 5 times a second while walking, pings every 5 s), while a probe
// pair measures how long a move takes to reach another phone. Reports delay percentiles, drops and message counts.
// Usage: node scripts/load-test.mjs [ws://localhost:8787] [bots=30] [seconds=60]
const BASE = process.argv[2] ?? 'ws://localhost:8787';
const BOTS = Number(process.argv[3] ?? 30);
const SECONDS = Number(process.argv[4] ?? 60);
const CHARS = ['tennis_boy', 'ponytail_girl', 'football_teen', 'runner', 'club_dad', 'hijabi_girl'];
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const stats = { sent: 0, received: 0, closed: 0, errors: 0 };

function connect(i) {
  const ws = new WebSocket(`${BASE}/world?device=load-${i}-${Date.now()}`);
  ws.onmessage = () => { stats.received += 1; };
  ws.onclose = () => { stats.closed += 1; };
  ws.onerror = () => { stats.errors += 1; };
  return new Promise((r) => { ws.onopen = () => r(ws); });
}

/** A bot wanders between random spots around the spawn and the courts at walking speed (96 px/s). */
function roam(ws, i, stopAt) {
  let x = 1300 + (i % 10) * 40, y = 1000 + Math.floor(i / 10) * 60;
  let tx = x, ty = y;
  const send = (moving, dir) => {
    ws.send(JSON.stringify({ t: 'me', char: CHARS[i % 6], name: [i % 16, (i * 7) % 16], x: Math.round(x), y: Math.round(y), dir, moving }));
    stats.sent += 1;
  };
  const ping = setInterval(() => ws.send('ping'), 5000);
  const tick = setInterval(() => {
    if (Date.now() > stopAt) {
      clearInterval(tick);
      clearInterval(ping);
      return;
    }
    if (Math.hypot(tx - x, ty - y) < 10) {
      // stand still for a while about half the time, like people do
      if (Math.random() < 0.5) return;
      tx = 900 + Math.random() * 1400;
      ty = 500 + Math.random() * 1500;
    }
    const d = Math.hypot(tx - x, ty - y), step = 96 * 0.2;
    x += ((tx - x) / d) * Math.min(step, d);
    y += ((ty - y) / d) * Math.min(step, d);
    send(true, Math.abs(tx - x) > Math.abs(ty - y) ? (tx > x ? 'east' : 'west') : (ty > y ? 'south' : 'north'));
  }, 200);
}

const t0 = Date.now();
const socks = [];
for (let i = 0; i < BOTS; i++) socks.push(await connect(i));
console.log(`${BOTS} bots connected in ${Date.now() - t0} ms`);
const stopAt = Date.now() + SECONDS * 1000;
socks.forEach((ws, i) => roam(ws, i, stopAt));

// probe: one phone moves to a new x every second; the other times how long until it sees it
const [probe, watcher] = [await connect('probe'), await connect('watch')];
const delays = [];
let sentAt = 0, expectX = -1;
watcher.onmessage = (e) => {
  if (e.data === 'pong') return;
  const m = JSON.parse(e.data);
  if (m.t === 'player' && m.p.char === 'runner' && m.p.name[0] === 15 && m.p.x === expectX) delays.push(Date.now() - sentAt);
};
for (let k = 0; Date.now() < stopAt; k++) {
  expectX = 2000 + (k % 500);
  sentAt = Date.now();
  probe.send(JSON.stringify({ t: 'me', char: 'runner', name: [15, 15], x: expectX, y: 900, dir: 'east', moving: true }));
  if (k % 5 === 0) { probe.send('ping'); watcher.send('ping'); }
  await sleep(1000);
}
await sleep(500);

delays.sort((a, b) => a - b);
const pct = (p) => delays[Math.min(delays.length - 1, Math.floor((p / 100) * delays.length))];
const secs = SECONDS;
console.log(`probe moves seen: ${delays.length} of ${Math.floor(secs)}`);
console.log(`delay ms: p50 ${pct(50)}, p95 ${pct(95)}, max ${delays.at(-1)}`);
console.log(`bot messages sent: ${stats.sent} (${(stats.sent / secs).toFixed(0)}/s); received by bots: ${stats.received} (${(stats.received / secs).toFixed(0)}/s)`);
console.log(`unexpected closes: ${stats.closed}, errors: ${stats.errors}`);
for (const ws of [...socks, probe, watcher]) ws.close();
process.exit(delays.length >= secs - 2 && pct(95) < 250 && stats.closed === 0 && stats.errors === 0 ? 0 : 1);
