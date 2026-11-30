// The game server: one Node process holding the club's world room and every tennis match in memory.
// Phones connect over websockets: /world?device=… and /match/<id>?key=…&device=…
// A plain GET /match/<id>?key=…&device=… answers 200 while that match is on (so a reloaded page knows to rejoin).
//
// Environment: PORT (default 8787), HOST (default 0.0.0.0; use 127.0.0.1 behind a reverse proxy),
// SUPABASE_URL and SUPABASE_SERVICE_KEY (to save match results; without them results are only logged).
import { createServer } from 'node:http';
import type { Duplex } from 'node:stream';
import { WebSocketServer } from 'ws';
import { MATCH_PATH, WORLD_PATH } from '../src/protocol';
import { makeAccounts } from './accounts';
import { Matches } from './match';
import { db } from './supabase';
import { World } from './world';

const CLUB = 'ngsc'; // one club for now; more clubs get their own world room
const PORT = Number(process.env.PORT ?? 8787);
const HOST = process.env.HOST ?? '0.0.0.0';
const MATCH_ID = /^[0-9a-f-]{36}$/;

const accounts = makeAccounts(CLUB);
const matches = new Matches(accounts);
const world = new World(CLUB, matches, accounts);
if (!db) console.log('no SUPABASE_SERVICE_KEY: accounts, friends and match results live in memory until restart');
// phones send at most 200 characters; anything bigger is not ours
const wss = new WebSocketServer({ noServer: true, maxPayload: 1024 });

/** Which match a /match/<id> URL names, and whether this key and device may play it. */
function matchFor(url: URL) {
  const id = url.pathname.slice(MATCH_PATH.length);
  const m = MATCH_ID.test(id) ? matches.get(id) : undefined;
  if (!m) return { status: 403 as const };
  return { m, ...m.check(url.searchParams.get('key'), url.searchParams.get('device')) };
}

const server = createServer((req, res) => {
  const url = new URL(req.url ?? '/', 'http://x');
  // the game page is on another origin; this answers only "on" or not
  res.setHeader('Access-Control-Allow-Origin', '*');
  if (url.pathname === '/health') return res.end(JSON.stringify({ ok: true, online: world.online, matches: matches.live }));
  if (url.pathname.startsWith(MATCH_PATH)) {
    const r = matchFor(url);
    res.statusCode = 'side' in r ? 200 : r.status;
    return res.end('side' in r ? 'on' : 'not your match');
  }
  res.statusCode = url.pathname === '/' ? 200 : 404;
  res.end('poketree server');
});

function refuse(socket: Duplex, status: number, text: string) {
  socket.end(`HTTP/1.1 ${status} ${text}\r\nConnection: close\r\nContent-Length: 0\r\n\r\n`);
}

server.on('upgrade', (req, socket, head) => {
  const url = new URL(req.url ?? '/', 'http://x');
  if (url.pathname === WORLD_PATH) {
    return wss.handleUpgrade(req, socket, head, (ws) => world.join(ws, url.searchParams.get('device')));
  }
  if (url.pathname.startsWith(MATCH_PATH)) {
    const r = matchFor(url);
    if (!('side' in r)) return refuse(socket, r.status, r.status === 410 ? 'Gone' : 'Forbidden');
    return wss.handleUpgrade(req, socket, head, (ws) => r.m.join(r.side, ws));
  }
  refuse(socket, 404, 'Not Found');
});

server.listen(PORT, HOST, () => console.log(`poketree server on http://${HOST}:${PORT}`));
