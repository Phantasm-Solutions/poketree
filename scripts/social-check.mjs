// Checks accounts and friends with scripted phones: sign in with membership + mobile numbers, wrong mobile, guessing
// limit, staying signed in with the token, adding and removing friends, sign-out, and refused rude names.
// Usage: node scripts/social-check.mjs [ws://localhost:8787/world]   (takes about 10 s)
// Against a server with the Supabase key this makes real member rows: use member numbers that are not real (CHECK-…).
const URL = process.argv[2] ?? 'ws://localhost:8787/world';
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const run = Date.now().toString(36).toUpperCase(); // fresh member numbers each run
function phone() {
  const ws = new WebSocket(URL);
  const log = [];
  ws.onmessage = (e) => { if (e.data !== 'pong') log.push(JSON.parse(e.data)); };
  const ready = new Promise((r) => { ws.onopen = r; });
  return { ws, log, ready, send: (o) => ws.send(JSON.stringify(o)), close: () => ws.close(),
    last: (t) => log.filter((m) => m.t === t).at(-1), of: (id) => log.filter((m) => m.t === 'player' && m.p.id === id).map((m) => m.p) };
}
const me = (extra = {}) => ({ t: 'me', char: 'runner', name: [1, 2], x: 100, y: 100, dir: 'east', moving: false, ...extra });
const check = (label, cond) => { console.log(cond ? 'PASS' : 'FAIL', label); if (!cond) process.exitCode = 1; };

const A = `CHECK-A${run}`.slice(0, 20), B = `CHECK-B${run}`.slice(0, 20);
const a = phone(); await a.ready; a.send(me()); await sleep(150);
a.send({ t: 'signin', member: 'x', phone: '123' }); await sleep(300);
check('bad numbers refused', a.last('account')?.error === 'bad_input');
a.send({ t: 'signin', member: A.toLowerCase(), phone: '0100 000 0001' }); await sleep(600);
const acc = a.last('account');
check('sign-in makes the account and returns a token', acc?.me?.memberNo === A && typeof acc.token === 'string' && acc.token.length === 43);
check('the mobile comes back masked', acc?.me?.phone === '•••001');
check('a new account starts with no friends and no matches', a.last('friends')?.list.length === 0 && acc?.me.played === 0);

const b = phone(); await b.ready; b.send(me({ name: 'Sara', char: 'hijabi_girl', x: 120 })); await sleep(150);
b.send({ t: 'signin', member: B, phone: '01000000002' }); await sleep(600);
const bId = b.last('welcome').id, bMember = b.last('account')?.me?.id;
check('others see a signed-in player with their account id', a.of(bId).at(-1)?.m === bMember && !!bMember);

a.send({ t: 'friend', id: bMember, on: true }); await sleep(500);
const fl = a.last('friends')?.list ?? [];
check('adding a friend sends the new list with their name and character', fl.length === 1 && fl[0].id === bMember && fl[0].name === 'Sara' && fl[0].char === 'hijabi_girl');
check('friends are one-way: b did not get a as a friend', (b.last('friends')?.list ?? []).length === 0);
a.send({ t: 'friend', id: a.last('account').me.id, on: true }); await sleep(400);
check('you cannot add yourself', a.last('friends')?.list.length === 1);

const c = phone(); await c.ready;
c.send({ t: 'signin', member: A, phone: '01099999999' }); await sleep(500);
check('the same membership number with another mobile is refused', c.last('account')?.error === 'wrong_phone');
for (let i = 0; i < 5; i++) { c.send({ t: 'signin', member: A, phone: `0109999999${i}` }); await sleep(120); }
await sleep(300);
check('guessing is stopped after a few tries', c.last('account')?.error === 'too_many');
c.close();

const token = acc.token;
a.close(); await sleep(300);
const a2 = phone(); await a2.ready; a2.send({ t: 'auth', token }); await sleep(600);
check('the saved token signs the phone back in, without a new token', a2.last('account')?.me?.memberNo === A && !a2.last('account').token);
check('friends come back with it', a2.last('friends')?.list[0]?.id === bMember);
a2.send({ t: 'friend', id: bMember, on: false }); await sleep(400);
check('removing a friend', a2.last('friends')?.list.length === 0);
a2.send({ t: 'signout' }); await sleep(400);
check('sign-out answers signed out', a2.last('account')?.me === null);
a2.send({ t: 'auth', token }); await sleep(500);
check('a signed-out token no longer works', a2.log.filter((m) => m.t === 'account').at(-1)?.me === null && !a2.log.filter((m) => m.t === 'account').at(-1)?.error);

b.send(me({ name: 'Sh1t Head', x: 130 })); await sleep(400);
check('a rude typed name is never passed on', a2.of(bId).every((p) => p.name !== 'Sh1t Head'));
a2.close(); b.close();
await sleep(200);
