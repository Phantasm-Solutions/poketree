import { deviceId } from './device';
import { MATCH_PATH, type MatchClientMsg, type MatchServerMsg, PING, PING_MS, PONG, REJOIN_MS, WORLD_PATH, type ClientMsg, type ServerMsg } from './protocol';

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
    ws = new WebSocket(`${SERVER}${WORLD_PATH}?device=${deviceId()}`);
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

const matchUrl = (match: string, key: string) => `${SERVER}${MATCH_PATH}${match}?key=${encodeURIComponent(key)}&device=${deviceId()}`;

/** Is this match still on, and still ours to rejoin? (A network error counts as "maybe": keep trying.) */
export async function matchLive(match: string, key: string): Promise<boolean> {
  try {
    return (await fetch(matchUrl(match, key).replace(/^ws/, 'http'))).ok;
  } catch {
    return true;
  }
}

export type MatchLink = 'open' | 'retrying' | 'gone';

/**
 * The websocket to one match room. After a drop it keeps trying for REJOIN_MS, as long as the room says the match is
 * still on; the room holds the match for us meanwhile.
 */
export function connectMatch(match: string, key: string, onMsg: (m: MatchServerMsg) => void, onLink: (l: MatchLink) => void) {
  let ws: WebSocket;
  let stopped = false;
  let droppedAt = 0;
  const open = () => {
    ws = new WebSocket(matchUrl(match, key));
    ws.onopen = () => {
      droppedAt = 0;
      onLink('open');
    };
    ws.onmessage = (e) => onMsg(JSON.parse(e.data as string) as MatchServerMsg);
    ws.onclose = async (e) => {
      if (stopped) return;
      // 1000: the room ended the match (or called it off); 4001: this match was opened again elsewhere
      if (e.code === 1000 || e.code === 4001) return onLink('gone');
      droppedAt ||= Date.now();
      if (Date.now() - droppedAt > REJOIN_MS || !(await matchLive(match, key))) return onLink('gone');
      onLink('retrying');
      setTimeout(open, 1000);
    };
  };
  open();
  return {
    send: (m: MatchClientMsg) => ws.readyState === WebSocket.OPEN && ws.send(JSON.stringify(m)),
    close: () => {
      stopped = true;
      ws.close();
    },
  };
}
