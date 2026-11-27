// Tennis rules, shared by the match room (server/, which is the only one that runs them for real) and the phone
// (which only draws the state the server sends). Top-down, no randomness: the same inputs always give the same match.
//
// Court space is the hard-court sprite drawn at 2x: 320 x 576 px, y down. Side a plays from the south (bottom) half,
// side b from the north. Each hit aims the ball at a landing spot in the other half; it bounces there, and the
// point is decided when it bounces outside the lines (hitter loses) or leaves the screen after bouncing (receiver
// missed it).

export type Side = 'a' | 'b';
export const other = (s: Side): Side => (s === 'a' ? 'b' : 'a');

export const TICK_HZ = 20;
export const COURT = { w: 320, h: 576 };
/** Doubles lines of the sprite (courts.py), at 2x. */
export const LINES = { x0: 52, x1: 266, y0: 56, y1: 520 };
export const NET_Y = 288;
export const POINTS_TO_WIN = 5;

const PLAYER_SPEED = 130; // px/s
const BALL_SPEED = 230; // px/s on the first hit of a rally
const BALL_SPEED_STEP = 15; // faster each return
const BALL_SPEED_MAX = 380;
const REACH = { x: 30, y: 22 }; // how far from the feet a swing can meet the ball
const SWING_TICKS = 10; // whole swing, also the wait before the next one
const SWING_ACTIVE = 5; // the first ticks of a swing can hit
const AIM_X = 120; // px sideways per full off-centre hit
const DEPTH = 0.6; // landing spot, as a share of the way from the net to the far baseline
const COUNTDOWN_TICKS = 3 * TICK_HZ;
const POINT_PAUSE_TICKS = 1.5 * TICK_HZ;
const AUTO_SERVE_TICKS = 4 * TICK_HZ;
const MARGIN = 20; // past the screen edge the ball is gone

export interface PlayerState { x: number; y: number; swing: number }
export interface Ball {
  x: number; y: number; vx: number; vy: number;
  fromX: number; fromY: number; landX: number; landY: number;
  bounced: boolean; by: Side; speed: number;
}
export type Phase = 'countdown' | 'serve' | 'rally' | 'point' | 'over';
export interface TennisState {
  tick: number;
  phase: Phase;
  timer: number; // ticks left in countdown/point, or ticks waited in serve
  server: Side;
  score: Record<Side, number>;
  a: PlayerState;
  b: PlayerState;
  ball: Ball | null;
  lastPoint: { to: Side; why: 'out' | 'missed' } | null;
  winner: Side | null;
}
export interface Input { dx: number; dy: number; swing: boolean }
export const NO_INPUT: Input = { dx: 0, dy: 0, swing: false };

const clamp = (v: number, lo: number, hi: number) => Math.max(lo, Math.min(hi, v));
const baseline = (s: Side) => ({ x: COURT.w / 2, y: s === 'a' ? LINES.y1 + 20 : LINES.y0 - 20 });

export function newMatch(): TennisState {
  return {
    tick: 0, phase: 'countdown', timer: COUNTDOWN_TICKS, server: 'a', score: { a: 0, b: 0 },
    a: { ...baseline('a'), swing: 0 }, b: { ...baseline('b'), swing: 0 }, ball: null, lastPoint: null, winner: null,
  };
}

/** Where a side may stand: anywhere on its own half, a little back from the net. */
function moveWithin(p: PlayerState, side: Side, inp: Input) {
  const n = Math.hypot(inp.dx, inp.dy);
  if (n > 0) {
    const k = (PLAYER_SPEED / TICK_HZ) / Math.max(1, n);
    p.x += inp.dx * k;
    p.y += inp.dy * k;
  }
  p.x = clamp(p.x, 16, COURT.w - 16);
  p.y = side === 'a' ? clamp(p.y, NET_Y + 24, COURT.h - 12) : clamp(p.y, 24, NET_Y - 24);
}

/** Send the ball from (x, y) toward the other half; off-centre hits angle it, and can go out. */
function launch(s: TennisState, by: Side, x: number, y: number, offset: number, speed: number) {
  const p = s[by];
  const landX = COURT.w / 2 + (p.x - COURT.w / 2) * 0.5 + offset * AIM_X;
  const landY = by === 'a' ? NET_Y - DEPTH * (NET_Y - LINES.y0) : NET_Y + DEPTH * (LINES.y1 - NET_Y);
  const dx = landX - x, dy = landY - y, d = Math.hypot(dx, dy) || 1;
  s.ball = { x, y, vx: (dx / d) * speed, vy: (dy / d) * speed, fromX: x, fromY: y, landX, landY, bounced: false, by, speed };
}

function point(s: TennisState, to: Side, why: 'out' | 'missed') {
  s.score[to] += 1;
  s.lastPoint = { to, why };
  s.ball = null;
  if (s.score[to] >= POINTS_TO_WIN) {
    s.phase = 'over';
    s.winner = to;
  } else {
    s.phase = 'point';
    s.timer = POINT_PAUSE_TICKS;
  }
}

/** Can this side's swing meet the ball now? */
const canHit = (s: TennisState, side: Side) => {
  const p = s[side], b = s.ball;
  return !!b && b.by !== side && p.swing > SWING_TICKS - SWING_ACTIVE
    && Math.abs(b.x - p.x) <= REACH.x && Math.abs(b.y - (p.y - 8)) <= REACH.y;
};

/** One tick (1/20 s). Mutates and returns the state. */
export function step(s: TennisState, inputs: Record<Side, Input>): TennisState {
  if (s.phase === 'over') return s;
  s.tick += 1;
  for (const side of ['a', 'b'] as const) {
    const p = s[side], inp = inputs[side];
    if (s.phase !== 'countdown') moveWithin(p, side, inp);
    if (p.swing > 0) p.swing -= 1;
    else if (inp.swing && s.phase !== 'countdown' && s.phase !== 'point') p.swing = SWING_TICKS;
  }

  if (s.phase === 'countdown' || s.phase === 'point') {
    if (--s.timer <= 0) {
      s.phase = 'serve';
      s.timer = 0;
      // servers start from the middle of their baseline
      if (s.tick > COUNTDOWN_TICKS + 1) s.server = other(s.server);
      Object.assign(s[s.server], baseline(s.server));
    }
    return s;
  }

  if (s.phase === 'serve') {
    const p = s[s.server];
    s.timer += 1;
    // pressing swing serves; a server who waits too long serves anyway
    if (p.swing === SWING_TICKS || s.timer >= AUTO_SERVE_TICKS) {
      launch(s, s.server, p.x, p.y - 8, 0, BALL_SPEED);
      s.phase = 'rally';
    }
    return s;
  }

  // rally
  for (const side of ['a', 'b'] as const) {
    if (canHit(s, side)) {
      const b = s.ball!;
      const offset = clamp((b.x - s[side].x) / REACH.x, -1, 1);
      launch(s, side, b.x, b.y, offset, Math.min(BALL_SPEED_MAX, b.speed + BALL_SPEED_STEP));
    }
  }
  const b = s.ball!;
  const before = (b.landY - b.y) * Math.sign(b.vy);
  b.x += b.vx / TICK_HZ;
  b.y += b.vy / TICK_HZ;
  if (!b.bounced && (b.landY - b.y) * Math.sign(b.vy) <= 0 && before > 0) {
    b.bounced = true;
    const inside = b.landX >= LINES.x0 && b.landX <= LINES.x1;
    if (!inside) point(s, other(b.by), 'out');
  }
  if (s.ball && (b.x < -MARGIN || b.x > COURT.w + MARGIN || b.y < -MARGIN || b.y > COURT.h + MARGIN)) {
    point(s, b.bounced ? b.by : other(b.by), b.bounced ? 'missed' : 'out');
  }
  return s;
}

/** Height of the ball above the court, for drawing only: an arc to the bounce, then a lower one. */
export function ballHeight(b: Ball): number {
  const total = Math.hypot(b.landX - b.fromX, b.landY - b.fromY) || 1;
  const done = Math.hypot(b.x - b.fromX, b.y - b.fromY) / total;
  if (!b.bounced) return 28 * 4 * done * (1 - Math.min(1, done));
  const after = done - 1;
  return Math.max(0, 14 * 4 * after * (0.6 - after) / 0.36);
}
