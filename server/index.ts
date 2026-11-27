import { DurableObject } from 'cloudflare:workers';
import { WORLD_PATH, type ServerMsg } from '../src/protocol';

interface Env {
  WORLD: DurableObjectNamespace<World>;
}

export default {
  fetch(req: Request, env: Env): Response | Promise<Response> {
    const url = new URL(req.url);
    if (url.pathname === WORLD_PATH) {
      if (req.headers.get('Upgrade') !== 'websocket') return new Response('expected websocket', { status: 426 });
      // One world room for the club for now; more clubs get their own room name.
      return env.WORLD.get(env.WORLD.idFromName('ngsc')).fetch(req);
    }
    return new Response('poketree server', { status: url.pathname === '/' ? 200 : 404 });
  },
} satisfies ExportedHandler<Env>;

/** The shared world for one club: everyone online. Uses hibernating websockets so an idle room costs nothing. */
export class World extends DurableObject<Env> {
  fetch(): Response {
    const { 0: client, 1: server } = new WebSocketPair();
    this.ctx.acceptWebSocket(server);
    const msg: ServerMsg = { t: 'welcome', online: this.ctx.getWebSockets().length };
    server.send(JSON.stringify(msg));
    return new Response(null, { status: 101, webSocket: client });
  }

  webSocketMessage(): void {
    // 3.2 handles positions; pings need no reply (receiving them keeps the connection alive).
  }

  webSocketClose(ws: WebSocket, code: number): void {
    ws.close(code === 1005 ? 1000 : code);
  }
}
