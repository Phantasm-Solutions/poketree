import Phaser from 'phaser';
import manifest from '../assets/manifest.json';
import { ZOOMS, fitLevel } from './camera';
import { t } from './i18n';
import { nameText } from './names';
import { type MatchLink, connectMatch } from './net';
import type { CharacterId, MatchPlayer, MatchServerMsg, Player } from './protocol';
import { COURT, type Side, other } from './tennis';

/** What the world room said when it paired us. */
export interface MatchStart { match: string; key: string; side: Side; opponent: Player }

type State = Extract<MatchServerMsg, { t: 's' }>;
const MOVE_EPS = 4; // px: close enough to a tapped spot
const SEND_MS = 50;

const el = <T extends HTMLElement = HTMLElement>(id: string) => document.getElementById(id) as T;

/**
 * The match screen. The server runs the match; this only draws its state and sends which way we push and when we
 * swing. Everyone sees themselves at the bottom: side b's view is the court turned around.
 */
export class TennisScene extends Phaser.Scene {
  private start!: MatchStart;
  private conn?: ReturnType<typeof connectMatch>;
  private players?: Record<Side, MatchPlayer>;
  private sprites: Partial<Record<Side, Phaser.GameObjects.Sprite>> = {};
  private shown: Record<Side, { x: number; y: number; swing: number }> = { a: { x: 0, y: 0, swing: 0 }, b: { x: 0, y: 0, swing: 0 } };
  private ball!: Phaser.GameObjects.Image;
  private shadow!: Phaser.GameObjects.Image;
  private last?: State;
  private target: { x: number; y: number } | null = null;
  private sent = { dx: 0, dy: 0, at: 0 };
  private ended = false;
  private keys!: Record<'up' | 'down' | 'left' | 'right' | 'w' | 'a' | 's' | 'd' | 'space', Phaser.Input.Keyboard.Key>;

  constructor() {
    super('tennis');
  }

  init(data: MatchStart) {
    this.start = data;
    this.players = undefined;
    this.sprites = {};
    this.last = undefined;
    this.target = null;
    this.ended = false;
  }

  create() {
    this.cameras.main.setBackgroundColor('#2f6b3a');
    this.add.image(0, 0, 'tennis_hard').setOrigin(0).setScale(2).setDepth(0);
    this.makeBallTextures();
    this.shadow = this.add.image(0, 0, 'ball_shadow').setVisible(false).setDepth(1);
    this.ball = this.add.image(0, 0, 'ball').setVisible(false).setDepth(1000);
    this.fit();
    this.scale.on('resize', this.fit, this);
    this.events.once('shutdown', () => this.scale.off('resize', this.fit, this));

    this.keys = this.input.keyboard!.addKeys('up,down,left,right,w,a,s,d,space') as typeof this.keys;
    this.keys.space.on('down', () => this.swing());
    const aim = (p: Phaser.Input.Pointer) => {
      if (!p.isDown) return;
      const w = this.cameras.main.getWorldPoint(p.x, p.y);
      this.target = this.toCourt(w.x, w.y);
    };
    this.input.on('pointerdown', aim);
    this.input.on('pointermove', aim);

    showHud(true);
    setStatus(t('firstTo'));
    el('match-score').textContent = '';
    this.conn = connectMatch(this.start.match, this.start.key, (m) => this.onMsg(m), (l) => this.onLink(l));
  }

  swing() {
    if (!this.ended) this.conn?.send({ t: 'swing' });
  }

  /** Leave the match screen (after it ended, or to give up while waiting). */
  leave() {
    this.conn?.close();
    forgetMatch();
    showHud(false);
    this.scene.stop();
    this.scene.wake('map');
  }

  private onMsg(m: MatchServerMsg) {
    if (m.t === 'start') {
      this.players = { a: m.a, b: m.b };
      for (const side of ['a', 'b'] as const) this.addPlayer(side, m[side].char);
    } else if (m.t === 'cancel') {
      this.finish(t('matchCancelled').replace('{name}', nameText(this.start.opponent.name)));
    } else {
      const first = !this.last;
      this.last = m;
      if (first) for (const side of ['a', 'b'] as const) Object.assign(this.shown[side], { x: m[side][0], y: m[side][1] });
      this.showState(m);
    }
  }

  private onLink(l: MatchLink) {
    if (this.ended) return;
    if (l === 'retrying') setStatus(t('reconnecting'));
    else if (l === 'gone') this.finish(t('connectionLost'));
  }

  private finish(text: string) {
    this.ended = true;
    setStatus(text);
    el('swing').hidden = true;
    el('match-back').hidden = false;
  }

  private addPlayer(side: Side, char: CharacterId) {
    const sh = manifest.spritesheets[`char_${char}`];
    this.sprites[side] = this.add.sprite(0, 0, `char_${char}`).setOrigin(0.5, sh.feet / sh.frameHeight);
    const sw = manifest.spritesheets[`swing_${char}` as keyof typeof manifest.spritesheets];
    (['south', 'north'] as const).forEach((dir, row) => {
      const key = `${char}_swing_${dir}`;
      if (this.anims.exists(key)) return;
      const n = sw.frames[`swing_${dir}` as keyof typeof sw.frames];
      this.anims.create({ key, frameRate: 16, frames: this.anims.generateFrameNumbers(`swing_${char}`, { start: row * sw.columns, end: row * sw.columns + n - 1 }) });
    });
  }

  private showState(s: State) {
    if (!this.players) return;
    const me = this.start.side, them = other(me);
    const names = this.players;
    const score = { a: s.score[0], b: s.score[1] };
    el('match-score').textContent = `${nameText(names[me].name)} ${score[me]} – ${score[them]} ${nameText(names[them].name)}`;
    const themName = nameText(names[them].name);
    const status: Record<State['phase'], string> = {
      countdown: t('firstTo'),
      serve: s.server === me ? t('yourServe') : t('theirServe').replace('{name}', themName),
      rally: '',
      point: s.point === me ? t('pointYou') : t('pointThem').replace('{name}', themName),
      over: s.winner === me ? t(s.forfeit ? 'forfeitWin' : 'youWon').replace('{name}', themName) : t('youLost').replace('{name}', themName),
    };
    if (s.phase === 'over') this.finish(status.over);
    else if (s.paused === them) setStatus(t('theyDropped').replace('{name}', themName).replace('{n}', String(s.wait)));
    else setStatus(status[s.phase]);
  }

  /** Our view of the court: side b sees it turned around, so both players are at the bottom of their screen. */
  private toView(x: number, y: number) {
    return this.start.side === 'a' ? { x, y } : { x: COURT.w - x, y: COURT.h - y };
  }

  private toCourt(x: number, y: number) {
    return this.toView(x, y); // turning around is its own inverse
  }

  update(_time: number, deltaMs: number) {
    const s = this.last;
    if (!s) return;
    const k = Math.min(1, deltaMs / 60); // ease toward the server's positions between its updates
    for (const side of ['a', 'b'] as const) {
      const sp = this.sprites[side];
      if (!sp) continue;
      const shown = this.shown[side];
      const [x, y, swing] = s[side];
      const moving = Math.hypot(x - shown.x, y - shown.y) > 0.5;
      shown.x += (x - shown.x) * k;
      shown.y += (y - shown.y) * k;
      const v = this.toView(shown.x, shown.y);
      sp.setPosition(Math.round(v.x), Math.round(v.y)).setDepth(2 + v.y / COURT.h);
      // whoever is at the bottom of the screen faces up the court (north), the other faces down
      const dir = side === this.start.side ? 'north' : 'south';
      const char = this.players![side].char;
      if (swing > shown.swing) sp.play(`${char}_swing_${dir}`);
      shown.swing = swing;
      const swinging = sp.anims.currentAnim?.key.includes('_swing_') && sp.anims.isPlaying;
      if (!swinging) sp.play(`${char}_${moving ? 'walk' : 'idle'}_${dir}`, true);
    }
    if (s.ball) {
      const v = this.toView(s.ball[0], s.ball[1]);
      this.shadow.setPosition(Math.round(v.x), Math.round(v.y)).setVisible(true);
      this.ball.setPosition(Math.round(v.x), Math.round(v.y - s.ball[2])).setVisible(true);
    } else {
      this.shadow.setVisible(false);
      this.ball.setVisible(false);
    }
    this.sendMove();
  }

  /** Which way we push: keys (relative to the screen), or toward the last spot tapped. */
  private sendMove() {
    if (this.ended || !this.last) return;
    const kk = this.keys;
    let dx = (kk.right.isDown || kk.d.isDown ? 1 : 0) - (kk.left.isDown || kk.a.isDown ? 1 : 0);
    let dy = (kk.down.isDown || kk.s.isDown ? 1 : 0) - (kk.up.isDown || kk.w.isDown ? 1 : 0);
    if (dx || dy) {
      this.target = null;
      if (this.start.side === 'b') [dx, dy] = [-dx, -dy];
    } else if (this.target) {
      const [x, y] = this.last[this.start.side];
      const ex = this.target.x - x, ey = this.target.y - y, d = Math.hypot(ex, ey);
      if (d <= MOVE_EPS) this.target = null;
      else [dx, dy] = [ex / d, ey / d];
    }
    const q = (v: number) => Math.round(v * 10) / 10;
    [dx, dy] = [q(dx), q(dy)];
    const now = performance.now();
    if ((dx === this.sent.dx && dy === this.sent.dy) || now - this.sent.at < SEND_MS) return;
    this.sent = { dx, dy, at: now };
    this.conn?.send({ t: 'move', dx, dy });
  }

  /** Fit the whole court on screen at a power-of-two zoom. */
  private fit() {
    const { width, height } = this.scale.gameSize;
    const cam = this.cameras.main;
    cam.setZoom(ZOOMS[fitLevel(width, height, COURT.w, COURT.h)]).centerOn(COURT.w / 2, COURT.h / 2);
  }

  private makeBallTextures() {
    if (this.textures.exists('ball')) return;
    const g = this.make.graphics({}, false);
    g.fillStyle(0x3f8f3a).fillCircle(4, 4, 4).fillStyle(0xb5dc7a).fillCircle(4, 4, 3).generateTexture('ball', 8, 8);
    g.clear().fillStyle(0x1e2430, 0.45).fillEllipse(4, 2, 8, 4).generateTexture('ball_shadow', 8, 4);
    g.destroy();
  }
}

/** The match in progress is kept for this tab, so a reload (or a phone reopening the tab) goes back into it. */
const MATCH_KEY = 'poketree.match';
const KEEP_MS = 30 * 60_000;

export function rememberMatch(m: MatchStart) {
  try {
    sessionStorage.setItem(MATCH_KEY, JSON.stringify({ ...m, at: Date.now() }));
  } catch {
    // not kept: a reload just returns to the map
  }
}

export function savedMatch(): MatchStart | null {
  try {
    const m = JSON.parse(sessionStorage.getItem(MATCH_KEY) ?? 'null') as (MatchStart & { at: number }) | null;
    return m && Date.now() - m.at < KEEP_MS ? m : null;
  } catch {
    return null;
  }
}

export function forgetMatch() {
  try {
    sessionStorage.removeItem(MATCH_KEY);
  } catch {
    // nothing kept
  }
}

function setStatus(text: string) {
  el('match-status').textContent = text;
  el('match-status').hidden = !text;
}

function showHud(on: boolean) {
  document.body.classList.toggle('in-match', on);
  el('match').hidden = !on;
  el('swing').hidden = !on;
  el('match-back').hidden = true;
}

/** The HUD's own labels, for the language switch. */
export function matchLabels() {
  el('swing').textContent = t('swing');
  el('match-back').textContent = t('backToClub');
}
