// Messages between phones and the game server (server/). Shared so both sides agree on the shape.

/** Server → phone. */
export type ServerMsg = { t: 'welcome'; online: number };

/** Phone → server. */
export type ClientMsg = { t: 'ping' };

export const WORLD_PATH = '/world';
