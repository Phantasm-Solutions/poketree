import { WORLD_PATH, type ClientMsg, type ServerMsg } from './protocol';

// Dev talks to `npm run server`; builds get the deployed URL from CI. No URL: play offline.
const SERVER = import.meta.env.VITE_SERVER_URL ?? (import.meta.env.DEV ? 'ws://localhost:8787' : '');
const PING_MS = 20_000;

/** Wait before reconnect attempt n (0-based): 1 s, 2 s, 4 s … capped at 10 s. */
export const retryDelay = (n: number) => Math.min(1000 * 2 ** n, 10_000);

export type Status = 'offline' | 'connecting' | 'online';

/** Keeps one websocket to the world room open, reconnecting after drops. */
export function connectWorld(onMsg: (m: ServerMsg) => void, onStatus: (s: Status) => void = () => {}) {
  if (!SERVER) return { send: () => {} };
  let ws: WebSocket | null = null;
  let tries = 0;
  let ping = 0;

  const open = () => {
    onStatus('connecting');
    ws = new WebSocket(SERVER + WORLD_PATH);
    ws.onopen = () => {
      tries = 0;
      onStatus('online');
      ping = window.setInterval(() => send({ t: 'ping' }), PING_MS);
    };
    ws.onmessage = (e) => onMsg(JSON.parse(e.data as string) as ServerMsg);
    ws.onclose = () => {
      clearInterval(ping);
      onStatus('offline');
      setTimeout(open, retryDelay(tries++));
    };
  };
  const send = (m: ClientMsg) => {
    if (ws?.readyState === WebSocket.OPEN) ws.send(JSON.stringify(m));
  };
  open();
  return { send };
}
