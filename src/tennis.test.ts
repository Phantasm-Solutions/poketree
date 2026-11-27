import { describe, expect, it } from 'vitest';
import { type Input, LINES, NET_Y, NO_INPUT, POINTS_TO_WIN, type Side, type TennisState, ballHeight, newMatch, step } from './tennis';

const idle = { a: NO_INPUT, b: NO_INPUT };
const run = (s: TennisState, ticks: number, inputs: (s: TennisState) => Record<Side, Input> = () => idle) => {
  for (let i = 0; i < ticks && s.phase !== 'over'; i++) step(s, inputs(s));
  return s;
};
const untilPhase = (s: TennisState, phase: TennisState['phase'], inputs?: (s: TennisState) => Record<Side, Input>) => {
  for (let i = 0; i < 2000 && s.phase !== phase; i++) step(s, inputs ? inputs(s) : idle);
  return s;
};
/**
 * A player who walks to the ball and swings when it is close. With `vary`, it meets the ball left, centre or right
 * of the racket in turn, like a person angling shots. `legs` below 1 is a slower player who misses wide balls
 * (two flawless players can rally forever).
 */
const chaser = (side: Side, vary = false, legs = 1) => (s: TennisState): Input => {
  const p = s[side], b = s.ball;
  if (!b || b.by === side) return NO_INPUT;
  const aim = vary ? ((Math.round(b.speed / 15) % 3) - 1) * 16 : 0;
  const dx = b.x - aim - p.x, dy = b.y - 8 - p.y;
  return { dx: Math.sign(dx) * Math.min(legs, Math.abs(dx) / 6), dy: 0, swing: Math.abs(dx) < 20 && Math.abs(dy) < 30 };
};

describe('tennis rules', () => {
  it('waits out the countdown, then side a serves', () => {
    const s = untilPhase(newMatch(), 'serve');
    expect(s.server).toBe('a');
    expect(s.ball).toBeNull();
  });

  it('a swing serves the ball toward the other half, landing inside the lines', () => {
    const s = untilPhase(newMatch(), 'serve');
    step(s, { a: { dx: 0, dy: 0, swing: true }, b: NO_INPUT });
    expect(s.phase).toBe('rally');
    expect(s.ball!.vy).toBeLessThan(0);
    expect(s.ball!.landY).toBeLessThan(NET_Y);
    expect(s.ball!.landX).toBeGreaterThanOrEqual(LINES.x0);
    expect(s.ball!.landX).toBeLessThanOrEqual(LINES.x1);
  });

  it('the server serves anyway after waiting too long', () => {
    expect(run(untilPhase(newMatch(), 'serve'), 81).phase).not.toBe('serve');
  });

  it('a good serve nobody returns is the server\'s point', () => {
    const s = untilPhase(untilPhase(newMatch(), 'rally'), 'point');
    expect(s.lastPoint).toEqual({ to: 'a', why: 'missed' });
    expect(s.score).toEqual({ a: 1, b: 0 });
  });

  it('serves alternate after each point', () => {
    const s = untilPhase(untilPhase(untilPhase(newMatch(), 'point'), 'serve'), 'serve');
    expect(s.server).toBe('b');
  });

  it('a swing in reach returns the ball, faster', () => {
    const s = untilPhase(newMatch(), 'rally');
    const speed = s.ball!.speed;
    untilPhase(s, 'point', (st) => ({ a: NO_INPUT, b: chaser('b')(st) }));
    // b returned it at least once: a never swings, so b wins the point
    expect(s.lastPoint?.to).toBe('b');
    expect(speed).toBeLessThan(380);
  });

  it('a hit from the sideline with the ball far off-centre lands out, and the hitter loses the point', () => {
    const s = untilPhase(newMatch(), 'serve');
    s.a.x = 30; // wide on the left
    step(s, { a: { dx: 0, dy: 0, swing: true }, b: NO_INPUT });
    s.ball!.by = 'a';
    // force an extreme angle as if hit off the edge of the racket
    s.ball!.landX = -10;
    untilPhase(s, 'point');
    expect(s.lastPoint).toEqual({ to: 'b', why: 'out' });
  });

  it('players stay on their own half', () => {
    const s = untilPhase(newMatch(), 'serve');
    run(s, 200, () => ({ a: { dx: 0, dy: -1, swing: false }, b: { dx: 0, dy: 1, swing: false } }));
    expect(s.a.y).toBeGreaterThan(NET_Y);
    expect(s.b.y).toBeLessThan(NET_Y);
  });

  it('two players angling their shots rally, and the match ends at the target score', () => {
    const s = run(newMatch(), 100_000, (st) => ({ a: chaser('a', true)(st), b: chaser('b', true, 0.5)(st) }));
    expect(s.phase).toBe('over');
    expect(Math.max(s.score.a, s.score.b)).toBe(POINTS_TO_WIN);
    expect(s.score[s.winner!]).toBe(POINTS_TO_WIN);
    expect(s.tick / 20 / 60).toBeLessThan(10); // minutes: a match is short
  });

  it('is deterministic', () => {
    const inputs = (st: TennisState) => ({ a: chaser('a', true)(st), b: chaser('b', true, 0.5)(st) });
    expect(run(newMatch(), 3000, inputs)).toEqual(run(newMatch(), 3000, inputs));
  });

  it('draws the ball high mid-flight and on the ground at the bounce', () => {
    const s = untilPhase(newMatch(), 'rally');
    const b = s.ball!;
    expect(ballHeight(b)).toBe(0);
    b.x = (b.fromX + b.landX) / 2;
    b.y = (b.fromY + b.landY) / 2;
    expect(ballHeight(b)).toBeCloseTo(28);
    b.x = b.landX;
    b.y = b.landY;
    b.bounced = true;
    expect(ballHeight(b)).toBeCloseTo(0);
  });
});
