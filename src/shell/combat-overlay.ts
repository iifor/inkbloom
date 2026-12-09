// Damage you can see: numbers floating off monsters you hit ("破招" when a hit breaks a
// wind-up), a health bar over a monster for
// a few seconds after each hit, and for hits you take a red number by the health bar plus an
// arrow at the screen edge pointing where it came from. Plain DOM over the canvas, positions
// projected from the world each frame. Listens to events only.
import * as THREE from 'three';
import type { Point3 } from '@/game/events';
import type { GameContext, System } from '@/game/types';
import { projectToScreen } from './project';

const NUMBER_LIFE = 0.9;
const BAR_LIFE = 3;
const ARROW_LIFE = 1.1;
const COMBO_WINDOW = 3.5;
/** Hits at least this big get the large gold style. */
const BIG_HIT = 50;
/** Beyond this distance numbers and bars are not drawn. */
const MAX_DIST = 70;
const MAX_DIST_SQ = MAX_DIST * MAX_DIST;
/** Bound simultaneous combat DOM nodes so mass NPC/monster brawls never stall layout. */
const MAX_FLOATERS = 24;
const MAX_BARS = 20;
const MAX_ARROWS = 6;

interface Floater {
  readonly el: HTMLElement;
  readonly at: THREE.Vector3;
  t: number;
  readonly drift: number;
}

interface Bar {
  readonly el: HTMLElement;
  readonly fill: HTMLElement;
  readonly anchor: Point3;
  readonly height: number;
  t: number;
}

interface Arrow {
  readonly el: HTMLElement;
  readonly from: Point3;
  t: number;
}

/** Health bars of players sit apart from monsters' (keyed RIVAL - id), at a player's height. */
const RIVAL = -1000;
const PLAYER_HEIGHT = 1.8;

export class CombatOverlay implements System {
  readonly id = 'combat-overlay';
  private readonly root: HTMLElement;
  private readonly comboEl: HTMLElement;
  private comboCount = 0;
  private comboT = 0;
  private readonly floaters: Floater[] = [];
  private readonly bars = new Map<number | string, Bar>();
  private readonly arrows: Arrow[] = [];
  private readonly release: (() => void)[] = [];
  private readonly top = new THREE.Vector3();

  constructor(
    private readonly ctx: GameContext,
    parent: HTMLElement,
  ) {
    this.root = document.createElement('div');
    this.root.className = 'combat-overlay';
    this.comboEl = document.createElement('div');
    this.comboEl.className = 'combo-badge';
    this.root.append(this.comboEl);
    parent.append(this.root);
    const on = ctx.events.on.bind(ctx.events);
    this.release.push(
      on('shot:hit', ({ killed }) => this.bumpCombo(killed ? 2 : 1, false)),
      on('ink:impact', ({ at, result, remote }) => {
        if (!remote && result !== 'blocked') this.bumpCombo(result === 'down' ? 2 : 1, true);
        if (result !== 'hit') this.number({ ...at, y: at.y + 0.55 }, result === 'down' ? '击倒' : '格挡', result === 'down' ? 'kill' : 'interrupt');
      }),
      on('villager:healed', (e) => this.bar('npc:' + e.id, e.anchor, PLAYER_HEIGHT, e.hp)),
      on('villager:hit', (e) => {
        const key = 'npc:' + e.id;
        this.number({ ...e.anchor, y: e.anchor.y + 1.2 }, e.amount, e.hp ? '' : 'kill');
        if (e.hp) this.bar(key, e.anchor, PLAYER_HEIGHT, e.hp);
        else this.dropBar(key);
      }),
      on('monster:hit', (e) => {
        this.number(e.at, e.amount, e.amount >= BIG_HIT ? 'big' : '');
        this.bar(e.id, e.anchor, e.height, e.hp);
      }),
      on('monster:interrupted', (e) => this.number(e.at, '破招', 'interrupt')),
      on('monster:died', (e) => {
        this.number(e.at, e.amount > 0 ? e.amount : '溺亡', 'kill');
        this.dropBar(e.id);
      }),
      on('player:hurt', (e) => {
        // health damage left of centre, shield damage right, so both stay readable
        if (e.amount > 0) this.selfNumber(`-${Math.round(e.amount)}`, 'hurt', -45);
        if (e.absorbed > 0) this.selfNumber(`-${Math.round(e.absorbed)} 护盾`, 'shield', 55);
        if (e.from) this.arrow(e.from);
      }),
      // other players in the arena (ids apart from monsters'): a head hit reads big
      on('rival:hit', (e) => {
        if (e.amount > 0) this.number(e.at, e.amount, e.hp === 0 ? 'kill' : e.head ? 'big' : '');
        if (e.hp > 0 && !e.overheadHealth) this.bar(RIVAL - e.id, e.anchor, PLAYER_HEIGHT, e.hp);
        else this.dropBar(RIVAL - e.id);
      }),
      on('rival:down', (e) => {
        this.number(e.at, '击倒', 'kill');
        this.dropBar(RIVAL - e.id);
      }),
      // a new scene has different monsters
      on('scene:entered', () => this.clear()),
      on('player:died', () => this.resetCombo()),
    );
  }

  private bumpCombo(add: number, ink: boolean): void {
    this.comboCount = this.comboT > 0 ? this.comboCount + add : add;
    this.comboT = COMBO_WINDOW;
    if (this.comboCount < 2) return;
    this.comboEl.textContent = `${this.comboCount} 连击`;
    this.comboEl.classList.toggle('ink', ink);
    this.comboEl.classList.toggle('high', this.comboCount >= 6);
    this.comboEl.classList.add('show');
    this.comboEl.classList.remove('pop');
    // Force reflow so rapid consecutive hits replay the crisp pulse.
    void this.comboEl.offsetWidth;
    this.comboEl.classList.add('pop');
  }

  private resetCombo(): void {
    this.comboCount = 0;
    this.comboT = 0;
    this.comboEl.classList.remove('show', 'pop', 'high', 'ink');
  }

  private readonly viewport = { width: 0, height: 0 };

  private withinRange(at: Point3): boolean {
    const p = this.ctx.player.position;
    const dx = at.x - p.x,
      dy = at.y - p.y,
      dz = at.z - p.z;
    return dx * dx + dy * dy + dz * dz <= MAX_DIST_SQ;
  }

  private number(at: Point3, amount: number | string, style: string): void {
    if (!this.withinRange(at)) return;
    if (this.floaters.length >= MAX_FLOATERS) this.floaters.shift()?.el.remove();
    const el = document.createElement('div');
    el.className = `dmg ${style}`;
    el.textContent = typeof amount === 'string' ? amount : String(Math.max(1, Math.round(amount)));
    this.root.append(el);
    this.floaters.push({
      el,
      at: new THREE.Vector3(at.x, at.y + 0.4, at.z),
      t: 0,
      drift: (Math.random() - 0.5) * 30,
    });
  }

  private bar(id: number | string, anchor: Point3, height: number, hp: number): void {
    let b = this.bars.get(id);
    if (!b) {
      if (!this.withinRange(anchor)) return;
      if (this.bars.size >= MAX_BARS) {
        const oldest = this.bars.keys().next().value;
        if (oldest !== undefined) this.dropBar(oldest);
      }
      const el = document.createElement('div');
      el.className = 'mbar';
      const fill = document.createElement('i');
      el.append(fill);
      this.root.append(el);
      b = { el, fill, anchor, height, t: 0 };
      this.bars.set(id, b);
    }
    b.t = 0;
    b.fill.style.width = `${Math.max(0, Math.min(1, hp)) * 100}%`;
    b.el.classList.toggle('low', hp < 0.3);
  }

  private dropBar(id: number | string): void {
    this.bars.get(id)?.el.remove();
    this.bars.delete(id);
  }

  private selfNumber(text: string, style: string, offset: number): void {
    const el = document.createElement('div');
    el.className = `selfdmg ${style}`;
    el.textContent = text;
    el.style.left = `calc(50% + ${Math.round(offset + (Math.random() - 0.5) * 24)}px)`;
    this.root.append(el);
    setTimeout(() => el.remove(), 900);
  }

  private arrow(from: Point3): void {
    if (this.arrows.length >= MAX_ARROWS) this.arrows.shift()?.el.remove();
    const el = document.createElement('div');
    el.className = 'hurt-arrow';
    this.root.append(el);
    this.arrows.push({ el, from, t: 0 });
  }

  private project(p: THREE.Vector3): { x: number; y: number } | null {
    return projectToScreen(this.ctx.renderer, p, MAX_DIST, this.viewport);
  }

  update(dt: number): void {
    if (this.comboT > 0) {
      this.comboT -= dt;
      if (this.comboT <= 0) this.resetCombo();
    }
    if (!this.floaters.length && !this.bars.size && !this.arrows.length) return;
    // Read canvas CSS dimensions once before writing any inline styles to avoid forced reflows.
    const canvas = this.ctx.renderer.renderer.domElement;
    this.viewport.width = canvas.clientWidth;
    this.viewport.height = canvas.clientHeight;
    for (let i = this.floaters.length - 1; i >= 0; i--) {
      const f = this.floaters[i]!;
      f.t += dt;
      if (f.t >= NUMBER_LIFE) {
        f.el.remove();
        this.floaters.splice(i, 1);
        continue;
      }
      const s = this.project(f.at);
      if (!s) {
        f.el.style.opacity = '0';
        continue;
      }
      const k = f.t / NUMBER_LIFE;
      const pop = k < 0.14 ? 0.65 + (k / 0.14) * 0.72 : k < 0.3 ? 1.37 - ((k - 0.14) / 0.16) * 0.37 : 1;
      const arcY = -56 * k + 18 * k * k;
      f.el.style.opacity = String(1 - k * k);
      f.el.style.transform = `translate(${s.x + f.drift * k}px, ${s.y + arcY}px) translate(-50%, -50%) scale(${pop.toFixed(2)})`;
    }
    for (const [id, b] of this.bars) {
      b.t += dt;
      if (b.t >= BAR_LIFE) {
        this.dropBar(id);
        continue;
      }
      const s = this.project(this.top.set(b.anchor.x, b.anchor.y + b.height + 0.35, b.anchor.z));
      b.el.style.opacity = s ? String(Math.min(1, (BAR_LIFE - b.t) * 2)) : '0';
      if (s) b.el.style.transform = `translate(${s.x}px, ${s.y}px) translate(-50%, -50%)`;
    }
    const { player } = this.ctx;
    for (let i = this.arrows.length - 1; i >= 0; i--) {
      const a = this.arrows[i]!;
      a.t += dt;
      if (a.t >= ARROW_LIFE) {
        a.el.remove();
        this.arrows.splice(i, 1);
        continue;
      }
      // bearing of the attacker relative to where the player looks: 0 ahead, positive to the left
      const toward = Math.atan2(-(a.from.x - player.position.x), -(a.from.z - player.position.z));
      const rel = toward - player.yaw;
      a.el.style.opacity = String(1 - a.t / ARROW_LIFE);
      a.el.style.transform = `translate(-50%, -50%) rotate(${-rel}rad) translateY(-140px)`;
    }
  }

  private clear(): void {
    this.resetCombo();
    for (const f of this.floaters) f.el.remove();
    for (const b of this.bars.values()) b.el.remove();
    for (const a of this.arrows) a.el.remove();
    this.floaters.length = 0;
    this.bars.clear();
    this.arrows.length = 0;
  }

  dispose(): void {
    for (const r of this.release) r();
    this.root.remove();
  }
}
