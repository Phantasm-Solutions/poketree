import Phaser from 'phaser';
import manifest from '../assets/manifest.json';
import { ZOOMS, clampScroll, fitLevel, overviewLevel, scrollForZoom, stepLevel } from './camera';
import { CHARACTERS, type CharacterId, saveCharacter, savedCharacter } from './characters';
import { type Key, getLang, isRtl, setLang, t } from './i18n';
import { myName, nameText, randomName, saveName } from './names';
import { connectWorld, matchLive, type Status } from './net';
import { DIRS, type Me, type Name, type Player, SEND_MS, type ServerMsg, cleanName } from './protocol';
import { integerFit } from './scale';
import { avatar, closeSocial, initSocial, onSocial, peopleChanged, render as renderSocial } from './social';
import { type MatchStart, TennisScene, forgetMatch, matchLabels, rememberMatch, savedMatch } from './tennisScene';
import { type Grid, type Zone, arrivalTile, buildGrid, clearOf, findPath, move, nearestFree, reachable, zoneAnchor, zoneAt } from './world';

const url = (p: string) => import.meta.env.BASE_URL + p;
const startedAt = performance.now();
const SPEED = 96; // px per second, 3 tiles
const CLIPS = ['idle', 'walk'] as const;
const TAP = { px: 8, ms: 500 }; // a press that moves less and lasts less than this is a tap
const LABEL_DEPTH = 10; // names draw over everything on the map
const FRIEND_COLOR = '#f2c14e'; // friends' names on the map
const LABEL_STYLE = {
  fontFamily: 'system-ui, sans-serif', fontSize: '10px', color: '#ffffff', stroke: '#1e2430', strokeThickness: 3, resolution: 2,
};

class MapScene extends Phaser.Scene {
  private level = 0;
  private pinchFrom = 0;
  private pinched = false;
  private wheel = 0;
  private mapW = 0;
  private mapH = 0;
  private intro = false;
  private follow = false;
  private loadingText?: Phaser.GameObjects.Text;
  private grid!: Grid;
  private zones: Zone[] = [];
  private landing!: Uint8Array; // tiles Navigate may put you on
  private spawn = { x: 0, y: 0 };
  private player?: Phaser.GameObjects.Sprite;
  private who: CharacterId = CHARACTERS[0].id;
  private facing: (typeof DIRS)[number] = 'north';
  private pos = { x: 0, y: 0 };
  private path: { x: number; y: number }[] = [];
  private keys!: Record<'up' | 'down' | 'left' | 'right' | 'w' | 'a' | 's' | 'd', Phaser.Input.Keyboard.Key>;
  zone: string | null = null;
  navigating = false;
  private zoneMarks?: Phaser.GameObjects.Graphics;
  private moving = false;
  name: Name = myName();
  private myLabel?: Phaser.GameObjects.Text;
  private sent = { key: '', at: 0 };
  /** Other players online, drawn where the server last saw them and eased toward each update. */
  private others = new Map<string, { p: Player; x: number; y: number; sprite: Phaser.GameObjects.Sprite; label: Phaser.GameObjects.Text }>();
  private friendIds = new Set<string>();

  constructor() {
    super('map');
  }

  preload() {
    const { width, height } = this.scale.gameSize;
    this.loadingText = this.add
      .text(Math.round(width / 2), Math.round(height / 2), t('loading'), {
        fontFamily: 'system-ui, sans-serif', fontSize: '12px', color: '#ffffff', rtl: isRtl(),
      })
      .setOrigin(0.5);
    this.load.tilemapTiledJSON('ngsc', url(manifest.maps.ngsc));
    for (const [key, path] of Object.entries(manifest.tilesets)) this.load.image(key, url(path));
    for (const [key, path] of Object.entries(manifest.images)) this.load.image(key, url(path));
    for (const [key, sh] of Object.entries(manifest.spritesheets))
      this.load.spritesheet(key, url(sh.path), { frameWidth: sh.frameWidth, frameHeight: sh.frameHeight });
  }

  create() {
    this.loadingText?.destroy();
    const map = this.make.tilemap({ key: 'ngsc' });
    const terrain = map.addTilesetImage('terrain', 'terrain')!;
    // dual-grid ground: one more row and column than the map, drawn half a tile up-left
    map.createLayer('ground', terrain)!.setPosition(-map.tileWidth / 2, -map.tileHeight / 2);

    for (const o of map.getObjectLayer('courts')!.objects) this.add.image(o.x!, o.y!, o.name).setOrigin(0).setDepth(0);
    const props = map.getObjectLayer('props')!.objects;
    for (const o of props) this.add.image(o.x!, o.y!, o.name).setOrigin(0).setDepth(this.depthAt(o.y! + o.height!, map.heightInPixels));

    const collision = (map.getLayer('collision')!.data as Phaser.Tilemaps.Tile[][]).flat().map((tile) => (tile.index > 0 ? 1 : 0));
    this.grid = buildGrid(map.width, map.height, map.tileWidth, collision, props.map((o) => ({
      x: o.x!, y: o.y!, width: o.width!, height: o.height!,
      solid: !!(o.properties as { name: string; value: boolean }[] | undefined)?.find((p) => p.name === 'solid')?.value,
    })));
    const zoneObjs = map.getObjectLayer('zones')!.objects;
    this.zones = zoneObjs.filter((o) => o.type === 'zone').map((o) => ({ name: o.name, x: o.x!, y: o.y!, width: o.width!, height: o.height! }));
    const spawn = zoneObjs.find((o) => o.type === 'spawn')!;
    this.spawn = { x: spawn.x!, y: spawn.y! + map.tileHeight / 2 - 4 };
    // where Navigate may land: tiles reachable on foot from the spawn, out from under every prop's picture
    this.landing = clearOf(this.grid, reachable(this.grid, Math.floor(this.spawn.x / map.tileWidth), Math.floor((this.spawn.y - 1) / map.tileHeight)),
      props.map((o) => ({ x: o.x!, y: o.y!, width: o.width!, height: o.height! })));

    // one looping animation per character, clip and direction; sheet rows are idle S/E/N/W then walk S/E/N/W
    for (const c of CHARACTERS) {
      const sh = manifest.spritesheets[`char_${c.id}`];
      CLIPS.forEach((clip, ci) => DIRS.forEach((dir, di) => {
        const start = (ci * DIRS.length + di) * sh.columns;
        const n = sh.frames[`${clip}_${dir}` as keyof typeof sh.frames];
        this.anims.create({
          key: `${c.id}_${clip}_${dir}`, repeat: -1, frameRate: clip === 'walk' ? 10 : 5,
          frames: this.anims.generateFrameNumbers(`char_${c.id}`, { start, end: start + n - 1 }),
        });
      }));
    }

    this.mapW = map.widthInPixels;
    this.mapH = map.heightInPixels;
    const { width, height } = this.scale.gameSize;
    this.level = fitLevel(width, height, this.mapW, this.mapH);
    this.cameras.main.setZoom(ZOOMS[this.level]);
    this.clamp();
    this.scale.on('resize', () => this.clamp());

    this.keys = this.input.keyboard!.addKeys('up,down,left,right,w,a,s,d') as typeof this.keys;
    this.input.addPointer(1);
    this.input.on('pointermove', (p: Phaser.Input.Pointer) => this.onMove(p));
    this.input.on('pointerdown', () => this.endIntro());
    this.input.on('pointerup', (p: Phaser.Input.Pointer) => this.onUp(p));
    this.input.on('wheel', (p: Phaser.Input.Pointer, _o: unknown, _dx: number, dy: number) => {
      this.endIntro();
      this.wheel += dy;
      if (Math.abs(this.wheel) >= 100) {
        this.zoomBy(-Math.sign(this.wheel), p.x, p.y);
        this.wheel = 0;
      }
    });

    const saved = savedCharacter();
    if (saved) this.start(saved);
    else showPicker();

    connect();
    // back into a match this tab was playing before a reload, if the room still holds it for us
    const m = savedMatch();
    if (m && saved) void matchLive(m.match, m.key).then((live) => (live ? this.openMatch(m) : forgetMatch()));
    (window as unknown as { mapReadyMs: number }).mapReadyMs = Math.round(performance.now() - startedAt);
  }

  private depthAt = (feetY: number, mapH = this.mapH) => 1 + feetY / mapH;

  /** Put the chosen character on the map (first pick: at the spawn, with the intro glide). */
  start(id: CharacterId) {
    this.who = id;
    const sh = manifest.spritesheets[`char_${id}`];
    if (this.player) {
      this.player.setOrigin(0.5, sh.feet / sh.frameHeight).play(`${id}_idle_${this.facing}`);
      return;
    }
    this.pos = { ...this.spawn };
    this.player = this.add.sprite(this.pos.x, this.pos.y, `char_${id}`).setOrigin(0.5, sh.feet / sh.frameHeight)
      .setDepth(this.depthAt(this.pos.y)).play(`${id}_idle_${this.facing}`);
    this.myLabel = this.makeLabel(this.name);
    this.playIntro(this.pos.x, this.pos.y);
  }

  update(_time: number, deltaMs: number) {
    this.updateOthers(deltaMs);
    if (this.player && this.myLabel) this.placeLabel(this.myLabel, this.player.x, this.player.y, this.who);
    if (this.navigating) placeTitles();
    if (!this.player || pickerOpen() || this.navigating) return;
    const step = (SPEED * Math.min(deltaMs, 50)) / 1000;
    const k = this.keys;
    let dx = (k.right.isDown || k.d.isDown ? 1 : 0) - (k.left.isDown || k.a.isDown ? 1 : 0);
    let dy = (k.down.isDown || k.s.isDown ? 1 : 0) - (k.up.isDown || k.w.isDown ? 1 : 0);
    if (dx || dy) {
      this.path = [];
      const n = Math.hypot(dx, dy);
      dx = (dx / n) * step;
      dy = (dy / n) * step;
    } else if (this.path.length) {
      const wp = this.path[0];
      const ex = wp.x - this.pos.x, ey = wp.y - this.pos.y, d = Math.hypot(ex, ey);
      if (d <= step) {
        dx = ex;
        dy = ey;
        this.path.shift();
      } else {
        dx = (ex / d) * step;
        dy = (ey / d) * step;
      }
    }
    const facing = !dx && !dy ? this.facing : Math.abs(dx) > Math.abs(dy) ? (dx > 0 ? 'east' : 'west') : dy > 0 ? 'south' : 'north';
    this.facing = facing;
    this.moving = !!(dx || dy);
    this.player.play(`${this.who}_${dx || dy ? 'walk' : 'idle'}_${facing}`, true);
    if (dx || dy) {
      this.endIntro();
      const next = move(this.grid, this.pos.x, this.pos.y, dx, dy);
      if (next.x === this.pos.x && next.y === this.pos.y) this.path = []; // stuck: give up the path
      this.pos = next;
      this.follow = true;
      this.player.setPosition(Math.round(next.x), Math.round(next.y)).setDepth(this.depthAt(next.y));
      this.enterZone(zoneAt(this.zones, next.x, next.y));
    }
    if (this.follow && !this.intro) {
      const cam = this.cameras.main;
      const { width, height } = this.scale.gameSize;
      cam.setScroll(cam.scrollX + (this.pos.x - width / 2 - cam.scrollX) * 0.2,
        cam.scrollY + (this.pos.y - 16 - height / 2 - cam.scrollY) * 0.2);
      this.clamp();
    }
    this.sendState();
  }

  private enterZone(z: string | null) {
    if (z === this.zone) return;
    this.zone = z;
    if (z) showPlace(t(`zone_${z}` as Key));
    updatePlay();
  }

  /** Navigate: fly out over the whole club with every place outlined and titled; tapping one takes you there. */
  openNavigate() {
    if (!this.player || this.navigating) return;
    closeSocial();
    this.endIntro();
    this.path = [];
    this.navigating = true;
    const { width, height } = this.scale.gameSize;
    const level = overviewLevel(width, height, this.mapW, this.mapH);
    const line = 2 / ZOOMS[level]; // 2 screen pixels at the overview zoom
    const g = (this.zoneMarks = this.add.graphics().setDepth(LABEL_DEPTH - 1));
    for (const z of this.zones) {
      g.fillStyle(0xffffff, 0.14).fillRect(z.x, z.y, z.width, z.height);
      g.lineStyle(line, 0xffffff, 0.75).strokeRect(z.x, z.y, z.width, z.height);
    }
    this.glide(this.pos.x, this.pos.y, level, 900, false);
    showNav(true);
  }

  /** Back from the overview to the character, wherever it now stands. */
  closeNavigate() {
    if (!this.navigating) return;
    this.navigating = false;
    this.zoneMarks?.destroy();
    showNav(false);
    this.glide(this.pos.x, this.pos.y - 16, ZOOMS.indexOf(1), 900, true);
  }

  /** Put the character in a place (a walkable spot inside it you could also reach on foot), then zoom back in. */
  goTo(name: string) {
    const z = this.zones.find((zone) => zone.name === name);
    const tile = z && arrivalTile(this.grid, z, this.landing);
    if (!tile || !this.player) return;
    const T = this.grid.tile;
    this.pos = { x: tile[0] * T + T / 2, y: tile[1] * T + T - 4 };
    this.facing = 'south';
    this.moving = false;
    this.player.setPosition(this.pos.x, this.pos.y).setDepth(this.depthAt(this.pos.y)).play(`${this.who}_idle_south`);
    this.enterZone(zoneAt(this.zones, this.pos.x, this.pos.y));
    this.sendState(true);
    this.closeNavigate();
  }

  /** Where each place's title goes on the page, in CSS pixels. */
  titleSpots() {
    const cam = this.cameras.main;
    const r = this.game.canvas.getBoundingClientRect();
    const k = r.width / this.scale.gameSize.width;
    return this.zones.map((z) => {
      const a = zoneAnchor(z);
      return { name: z.name, x: r.left + (a.x - cam.worldView.x) * cam.zoom * k, y: r.top + (a.y - cam.worldView.y) * cam.zoom * k };
    });
  }

  /** Tell the world room where we are: on change, at most every SEND_MS (or now, after a reconnect). */
  sendState(force = false) {
    if (!this.player) return;
    const me: Me = { char: this.who, name: this.name, x: Math.round(this.pos.x), y: Math.round(this.pos.y), dir: this.facing, moving: this.moving };
    const key = JSON.stringify(me);
    const now = performance.now();
    if (!force && (key === this.sent.key || now - this.sent.at < SEND_MS)) return;
    this.sent = { key, at: now };
    net?.send({ t: 'me', ...me });
  }

  onNet(m: ServerMsg) {
    onSocial(m);
    if (m.t === 'account' || m.t === 'friends') return;
    if (m.t === 'welcome' || m.t === 'player' || m.t === 'leave') queueMicrotask(peopleChanged);
    if (m.t === 'welcome') {
      this.clearOthers();
      for (const p of m.players) this.upsertOther(p);
      this.sendState(true);
    } else if (m.t === 'player') this.upsertOther(m.p);
    else if (m.t === 'leave') {
      const o = this.others.get(m.id);
      o?.sprite.destroy();
      o?.label.destroy();
      this.others.delete(m.id);
    } else if (m.t === 'queued') setQueued(m.on);
    else {
      setQueued(false);
      showPlace(t('pairedWith').replace('{name}', nameText(m.opponent.name)));
      this.openMatch({ match: m.match, key: m.key, side: m.side, opponent: m.opponent });
    }
  }

  openMatch(m: MatchStart) {
    rememberMatch(m);
    closeSocial();
    this.closeNavigate();
    this.path = [];
    this.scene.sleep();
    this.scene.launch('tennis', m);
  }

  /** Everyone else in the world room, as last heard. */
  players() {
    return [...this.others.values()].map((o) => o.p);
  }

  /** Friends' names show in gold on the map. */
  markFriends(ids: Set<string>) {
    this.friendIds = ids;
    for (const o of this.others.values()) this.colorLabel(o);
  }

  private colorLabel(o: { p: Player; label: Phaser.GameObjects.Text }) {
    o.label.setColor(o.p.m && this.friendIds.has(o.p.m) ? FRIEND_COLOR : '#ffffff');
  }

  clearOthers() {
    for (const o of this.others.values()) {
      o.sprite.destroy();
      o.label.destroy();
    }
    this.others.clear();
  }

  setName(n: Name) {
    this.name = n;
    this.myLabel?.setText(nameText(n));
    this.sendState(true);
    renderSocial();
  }

  /** My look, for the account panel. */
  look() {
    return { name: this.name, char: this.who };
  }

  /** Redraw every name in the current language (also after the browser drops background canvases). */
  relabel() {
    this.myLabel?.setRTL(isRtl()).setText(nameText(this.name)).updateText();
    for (const o of this.others.values()) o.label.setRTL(isRtl()).setText(nameText(o.p.name)).updateText();
  }

  private makeLabel(n: Name) {
    return this.add.text(0, 0, nameText(n), LABEL_STYLE).setOrigin(0.5, 1).setDepth(LABEL_DEPTH).setRTL(isRtl());
  }

  /** Above the head; hidden when zoomed out, where names would only clutter the map. */
  private placeLabel(label: Phaser.GameObjects.Text, x: number, y: number, char: Player['char']) {
    const sh = manifest.spritesheets[`char_${char}`];
    label.setPosition(x, y - sh.feet + 5).setVisible(this.cameras.main.zoom >= 1);
  }

  private upsertOther(p: Player) {
    const sh = manifest.spritesheets[`char_${p.char}`];
    const o = this.others.get(p.id)
      ?? { p, x: p.x, y: p.y, sprite: this.add.sprite(p.x, p.y, `char_${p.char}`), label: this.makeLabel(p.name) };
    const sameName = (a: Name, b: Name) => (typeof a === 'string' || typeof b === 'string' ? a === b : a[0] === b[0] && a[1] === b[1]);
    if (!sameName(o.p.name, p.name)) o.label.setText(nameText(p.name));
    o.p = p;
    o.sprite.setOrigin(0.5, sh.feet / sh.frameHeight);
    this.colorLabel(o);
    this.others.set(p.id, o);
  }

  private updateOthers(deltaMs: number) {
    for (const o of this.others.values()) {
      const ex = o.p.x - o.x, ey = o.p.y - o.y, d = Math.hypot(ex, ey);
      // catch up faster the further behind; jump if far off (first sight, or a long gap)
      const step = (Math.max(SPEED, d * 4) * Math.min(deltaMs, 50)) / 1000;
      if (d <= step || d > 5 * 32) {
        o.x = o.p.x;
        o.y = o.p.y;
      } else {
        o.x += (ex / d) * step;
        o.y += (ey / d) * step;
      }
      o.sprite.setPosition(Math.round(o.x), Math.round(o.y)).setDepth(this.depthAt(o.y))
        .play(`${o.p.char}_${o.p.moving || d > 1 ? 'walk' : 'idle'}_${o.p.dir}`, true);
      this.placeLabel(o.label, o.sprite.x, o.sprite.y, o.p.char);
    }
  }

  /** A tap walks the character to that spot along the shortest path. */
  private onUp(p: Phaser.Input.Pointer) {
    this.pinchFrom = 0;
    const tap = !this.pinched && p.getDistance() < TAP.px && p.getDuration() < TAP.ms;
    if (!this.input.pointer1.isDown && !this.input.pointer2.isDown) this.pinched = false;
    if (!tap || !this.player || pickerOpen()) return;
    const w = this.cameras.main.getWorldPoint(p.x, p.y);
    if (this.navigating) {
      const z = zoneAt(this.zones, w.x, w.y);
      if (z) this.goTo(z);
      return;
    }
    const T = this.grid.tile;
    const goal = nearestFree(this.grid, Math.floor(w.x / T), Math.floor(w.y / T));
    const tiles = goal && findPath(this.grid, [Math.floor(this.pos.x / T), Math.floor((this.pos.y - 1) / T)], goal);
    // feet stand near the bottom of a tile so the sprite overlaps the tile above, like the props
    this.path = (tiles ?? []).map(([tx, ty]) => ({ x: tx * T + T / 2, y: ty * T + T - 4 }));
  }

  /** Show the whole club for a moment, then glide in to the character at the spawn point. */
  private playIntro(x: number, y: number) {
    const target = ZOOMS.indexOf(1);
    if (window.matchMedia('(prefers-reduced-motion: reduce)').matches) return this.glide(x, y, target, 0, true);
    this.intro = true;
    this.time.delayedCall(1200, () => this.intro && this.glide(x, y, target, 1800, true));
  }

  /** Move the camera to centre on (x, y) at a zoom level; at once if the phone asks for less motion. */
  private glide(x: number, y: number, level: number, ms: number, follow: boolean) {
    const z = ZOOMS[level];
    const { width, height } = this.scale.gameSize;
    // aim at the clamped view so the camera doesn't jump at the map edge when the glide ends
    const cx = clampScroll(x - width / 2, z, width, this.mapW) + width / 2;
    const cy = clampScroll(y - height / 2, z, height, this.mapH) + height / 2;
    const cam = this.cameras.main;
    const land = () => {
      this.intro = false;
      this.follow = follow;
      this.level = level;
      cam.setZoom(z).centerOn(cx, cy);
      this.clamp();
    };
    this.follow = false;
    if (!ms || window.matchMedia('(prefers-reduced-motion: reduce)').matches) return land();
    this.intro = true;
    cam.pan(cx, cy, ms, 'Sine.easeInOut', true);
    cam.zoomTo(z, ms, 'Sine.easeInOut', true, (_c: unknown, done: number) => {
      if (done === 1 && this.intro) land();
    });
  }

  /** Any touch, wheel, key or button during the intro stops it where it is. */
  endIntro() {
    if (!this.intro) return;
    this.intro = false;
    const cam = this.cameras.main;
    cam.panEffect.reset();
    cam.zoomEffect.reset();
    // snap to the nearest zoom level so pixel art stays even
    this.level = ZOOMS.reduce((best, z, i) => (Math.abs(Math.log2(z / cam.zoom)) < Math.abs(Math.log2(ZOOMS[best] / cam.zoom)) ? i : best), 0);
    cam.setZoom(ZOOMS[this.level]);
    this.clamp();
  }

  private onMove(p: Phaser.Input.Pointer) {
    const a = this.input.pointer1;
    const b = this.input.pointer2;
    if (a.isDown && b.isDown) {
      this.pinched = true;
      const d = Phaser.Math.Distance.Between(a.x, a.y, b.x, b.y);
      if (!this.pinchFrom) this.pinchFrom = d;
      const ratio = d / this.pinchFrom;
      if (ratio > 1.5 || ratio < 1 / 1.5) {
        this.zoomBy(ratio > 1 ? 1 : -1, (a.x + b.x) / 2, (a.y + b.y) / 2);
        this.pinchFrom = d;
      }
      return;
    }
    if (!p.isDown) return;
    // dragging looks around; the camera goes back to the character when it next moves
    if (p.getDistance() >= TAP.px) this.follow = false;
    const cam = this.cameras.main;
    cam.scrollX -= (p.x - p.prevPosition.x) / cam.zoom;
    cam.scrollY -= (p.y - p.prevPosition.y) / cam.zoom;
    this.clamp();
  }

  /** Keep the view on the map, centring it on any axis where it is smaller than the view. */
  private clamp() {
    const cam = this.cameras.main;
    const { width, height } = this.scale.gameSize;
    cam.setScroll(Math.round(clampScroll(cam.scrollX, cam.zoom, width, this.mapW)),
      Math.round(clampScroll(cam.scrollY, cam.zoom, height, this.mapH)));
  }

  zoomBy(dir: number, px?: number, py?: number) {
    const next = stepLevel(this.level, dir);
    if (next === this.level) return;
    const cam = this.cameras.main;
    const { width, height } = this.scale.gameSize;
    const s = scrollForZoom({ x: cam.scrollX, y: cam.scrollY }, ZOOMS[this.level], ZOOMS[next],
      px ?? width / 2, py ?? height / 2, width, height);
    this.level = next;
    cam.setZoom(ZOOMS[next]).setScroll(s.x, s.y);
    this.clamp();
  }
}

const fit = integerFit(window.innerWidth, window.innerHeight);
const game = new Phaser.Game({
  type: Phaser.AUTO,
  parent: 'game',
  pixelArt: true,
  roundPixels: true,
  backgroundColor: '#2f6b3a',
  width: fit.width,
  height: fit.height,
  scale: { mode: Phaser.Scale.NONE, zoom: fit.zoom },
  // Phaser drops to 6 parallel downloads on Android; the map's ~25 small files load faster all at once.
  loader: { maxParallelDownloads: 32 },
  scene: [MapScene, TennisScene],
});

let netStatus: Status = 'offline';
// connected from MapScene.create, once the character sprites exist to draw other players with
let net: ReturnType<typeof connectWorld> | null = null;
const connect = () => (net ??= connectWorld((m) => scene()?.onNet(m), (s) => {
  netStatus = s;
  renderSocial();
  if (s === 'offline') {
    scene()?.clearOthers(); // stale until the next welcome
    setQueued(false); // the server forgets the queue when we drop
  }
  updatePlay();
}));

// dev hooks for tests: step frames, read connection state
if (import.meta.env.DEV) Object.assign(window, { game, net: () => netStatus });

window.addEventListener('resize', () => {
  const f = integerFit(window.innerWidth, window.innerHeight);
  game.scale.setZoom(f.zoom);
  game.scale.resize(f.width, f.height);
});

// ---------- page UI (HTML, so Arabic text shapes and flips right-to-left natively) ----------
const el = <T extends HTMLElement = HTMLButtonElement>(id: string) => document.getElementById(id) as T;
const scene = () => game.scene.getScene('map') as MapScene | null;
const picker = el<HTMLDivElement>('picker');
const nameInput = el<HTMLInputElement>('my-name');
const pickerOpen = () => !picker.hidden;

function showPicker() {
  nameInput.value = nameText(scene()?.name ?? myName());
  picker.hidden = false;
  el<HTMLButtonElement>('pick-list').querySelector('button')?.focus();
}

for (const [i, c] of CHARACTERS.entries()) {
  const b = document.createElement('button');
  b.type = 'button';
  b.dataset.n = String(i + 1);
  // first frame of the idle-south row, shown at 2x
  b.append(avatar(c.id, 2));
  b.addEventListener('click', () => {
    saveCharacter(c.id);
    picker.hidden = true;
    scene()?.start(c.id);
    renderSocial();
  });
  el('pick-list').append(b);
}

// "Play tennis" shows at the courts while online; pressing it again cancels. The server confirms each change.
let queued = false;
function setQueued(on: boolean) {
  queued = on;
  updatePlay();
}
function updatePlay() {
  const b = el('play');
  b.hidden = !(scene()?.zone === 'tennis_courts' && netStatus === 'online');
  b.textContent = t(queued ? 'waitingForPlayer' : 'playTennis');
  b.classList.toggle('waiting', queued);
}
el('play').addEventListener('click', () => net?.send({ t: 'queue', on: !queued }));
const tennis = () => game.scene.getScene('tennis') as TennisScene;
el('swing').addEventListener('pointerdown', (e) => {
  e.preventDefault(); // no focus or double-tap zoom: a swing must land at once
  tennis().swing();
});
el('match-back').addEventListener('click', () => tennis().leave());

// Navigate: the round mini-map opens the overview; each place gets a title button that follows the map as it pans.
el('nav-thumb').style.backgroundImage = `url(${url(manifest.images.minimap)})`;
const navPlaces = el<HTMLDivElement>('nav-places');
const titles = new Map<string, HTMLButtonElement>();
function showNav(on: boolean) {
  document.body.classList.toggle('navigating', on);
  el<HTMLDivElement>('nav').hidden = !on;
  titles.clear();
  navPlaces.replaceChildren();
  if (!on) return;
  for (const { name } of scene()?.titleSpots() ?? []) {
    const b = document.createElement('button');
    b.type = 'button';
    b.textContent = t(`zone_${name}` as Key);
    b.addEventListener('click', () => scene()?.goTo(name));
    titles.set(name, b);
    navPlaces.append(b);
  }
  placeTitles();
}
function placeTitles() {
  for (const s of scene()?.titleSpots() ?? []) {
    const b = titles.get(s.name);
    if (b) b.style.transform = `translate(${Math.round(s.x)}px, ${Math.round(s.y)}px) translate(-50%, -50%)`;
  }
}
el('navigate').addEventListener('click', () => scene()?.openNavigate());
el('nav-close').addEventListener('click', () => scene()?.closeNavigate());
document.addEventListener('keydown', (e) => e.key === 'Escape' && scene()?.closeNavigate());

let placeTimer = 0;
function showPlace(text: string) {
  const p = el<HTMLDivElement>('place');
  p.textContent = text;
  p.classList.add('on');
  clearTimeout(placeTimer);
  placeTimer = window.setTimeout(() => p.classList.remove('on'), 2000);
}

const labels = () => {
  document.title = t('title');
  el('lang').textContent = t('switchLanguage');
  el('zoom-in').setAttribute('aria-label', t('zoomIn'));
  el('zoom-out').setAttribute('aria-label', t('zoomOut'));
  el('nav-label').textContent = t('navigate');
  el('nav-hint').textContent = t('navHint');
  el('nav-close').setAttribute('aria-label', t('closeMap'));
  el('nav-close').title = t('closeMap');
  if (scene()?.navigating) showNav(true);
  el('pick-title').textContent = t('pickTitle');
  matchLabels();
  updatePlay();
  renderSocial();
  el('name-title').textContent = t('yourName');
  nameInput.placeholder = t('namePlaceholder');
  el('reroll').setAttribute('aria-label', t('anotherName'));
  el('reroll').title = t('anotherName');
  nameInput.value = nameText(scene()?.name ?? myName());
  for (const b of el('pick-list').querySelectorAll('button')) b.setAttribute('aria-label', `${t('character')} ${b.dataset.n}`);
};
el('lang').addEventListener('click', () => {
  setLang(getLang() === 'en' ? 'ar' : 'en');
  labels();
  scene()?.relabel();
});
el('zoom-in').addEventListener('click', () => { scene()?.endIntro(); scene()?.zoomBy(1); });
el('zoom-out').addEventListener('click', () => { scene()?.endIntro(); scene()?.zoomBy(-1); });
document.addEventListener('visibilitychange', () => document.hidden || scene()?.relabel());
const applyCustomName = (raw: string) => {
  const clean = cleanName(raw);
  const cur = scene()?.name ?? myName();
  if (!clean || clean === nameText(cur)) return;
  saveName(clean);
  scene()?.setName(clean);
};
document.addEventListener('focusin', (e) => e.target instanceof HTMLInputElement && scene()?.input.keyboard?.disableGlobalCapture());
document.addEventListener('focusout', (e) => e.target instanceof HTMLInputElement && scene()?.input.keyboard?.enableGlobalCapture());
nameInput.addEventListener('input', () => applyCustomName(nameInput.value));
nameInput.addEventListener('keydown', (e) => {
  if (e.key === 'Enter') nameInput.blur();
});
nameInput.addEventListener('blur', () => {
  const typed = nameInput.value.trim();
  if (typed && typed !== nameText(scene()?.name ?? myName()) && !cleanName(typed)) showPlace(t('nameNotAllowed'));
  applyCustomName(nameInput.value);
  nameInput.value = nameText(scene()?.name ?? myName());
});
el('reroll').addEventListener('click', () => {
  const n = randomName();
  saveName(n);
  scene()?.setName(n);
  nameInput.value = nameText(n);
});
initSocial({
  send: (m) => net?.send(m),
  online: () => netStatus === 'online',
  players: () => scene()?.players() ?? [],
  me: () => scene()?.look() ?? { name: myName(), char: savedCharacter() ?? CHARACTERS[0].id },
  openPicker: showPicker,
  onFriends: (ids) => scene()?.markFriends(ids),
  toast: showPlace,
});
setLang('en');
labels();
