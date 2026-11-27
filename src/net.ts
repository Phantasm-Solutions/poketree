import { MATCH_PATH, type MatchClientMsg, type MatchServerMsg, PING, PING_MS, PONG, WORLD_PATH, type ClientMsg, type ServerMsg } from './protocol';

// Dev talks to `npm run server`; builds get the deployed URL from CI. No URL: play offline.
const SERVER = import.meta.env.VITE_SERVER_URL ?? (import.meta.env.DEV ? 'ws://localhost:8787' : '');

/** Wait before reconnect attempt n (0-based): 1 s, 2 s, 4 s … capped at 10 s. */
export const retryDelay = (n: number) => Math.min(1000 * 2 ** n, 10_000);

export type Status = 'offline' | 'connecting' | 'online';

/** Keeps one websocket to the world room open, reconnecting after drops. */
export function connectWorld(onMsg: (m: ServerMsg) => void, onStatus: (s: Status) => void = () => {}) {
  let ws: WebSocket | null = null;
  const send = (m: ClientMsg) => {
    if (ws?.readyState === WebSocket.OPEN) ws.send(JSON.stringify(m));
  };
  if (!SERVER) return { send };
  let tries = 0;
  let ping = 0;

  const open = () => {
    onStatus('connecting');
    ws = new WebSocket(SERVER + WORLD_PATH);
    ws.onopen = () => {
      tries = 0;
      ping = window.setInterval(() => ws?.send(PING), PING_MS);
    };
    ws.onmessage = (e) => {
      if (e.data === PONG) return;
      const m = JSON.parse(e.data as string) as ServerMsg;
      if (m.t === 'welcome') onStatus('online'); // the caller sends its state on this
      onMsg(m);
    };
    ws.onclose = () => {
      clearInterval(ping);
      onStatus('offline');
      setTimeout(open, retryDelay(tries++));
    };
  };
  open();
  return { send };
}

/** The websocket to one match room. No reconnect yet (3.7): a drop ends the match. */
export function connectMatch(match: string, key: string, onMsg: (m: MatchServerMsg) => void, onClose: (code: number) => void) {
  const ws = new WebSocket(`${SERVER}${MATCH_PATH}${match}?key=${encodeURIComponent(key)}`);
  ws.onmessage = (e) => onMsg(JSON.parse(e.data as string) as MatchServerMsg);
  ws.onclose = (e) => onClose(e.code);
  return {
    send: (m: MatchClientMsg) => ws.readyState === WebSocket.OPEN && ws.send(JSON.stringify(m)),
    close: () => ws.close(),
  };
}
