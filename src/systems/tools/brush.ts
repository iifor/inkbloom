// The brush. Restore mode returns a surface to its original colour with generic pigment;
// graffiti mode paints a chosen colour with that colour's pigment. Hold the use button on a
// surface for secondsPerSurface; switching target resets progress.
import { aimedPool, poolStroke } from '@/systems/combat/ink-pools';
import { INK_BRUSH_SECONDS } from '@/world/infection';
import { PALETTE } from '@/content/palette';
import { BRUSH_TIERS } from '@/content/brush-tiers';
import { TUNING } from '@/content/tuning';
import { surfaceAt } from '@/engine/physics/world';
import type { GameContext } from '@/game/types';
import { standingMonsters } from '@/world/city/features';
import { groundSurfaceAt } from '@/world/city/layout';
import { stats } from '@/world/progression';
import { ORIGINAL, graffiti, surfaceCost } from '@/world/paint/surfaces';
import type { InHand, Tool, ToolHud } from './tool';

export type BrushMode = 'restore' | 'graffiti';

const KIND_NAMES = { wall: '墙面', roof: '屋顶', door: '门', ground: '庭院' } as const;
/** Seconds between flecks of paint while the brush works a surface. */
const DAB_INTERVAL = 0.07;

export class Brush implements Tool {
  readonly id = 'brush';
  readonly name = '画笔';
  mode: BrushMode = 'restore';
  colorIndex = 0;
  private target: number | null = null;
  private progress = 0;
  private hint = '';
  /** The wilderness lesson is offered once per session (and shown once ever; see shell/hints). */
  private toldWild = false;
  /** The how-to lesson is offered on the first frame the brush is held. */
  private toldUse = false;
  private stroking = false;
  /** Seconds to the next fleck of paint off the brush. */
  private dabT = 0;
  private readonly hitPoint = { x: 0, y: 0, z: 0 };
  private paintColor = 0;
  private hasPaintTarget = false;
  private strokeKey = '';
  /** A stroke the save rejected; not retried until the target, mode or colour changes. */
  private blocked: { key: string; reason: string } | null = null;

  constructor(private readonly ctx: GameContext) {}

  /** Currently selected graffiti colour (palette index). */
  get color(): number {
    const u = this.ctx.state.unlocked;
    return u[((this.colorIndex % u.length) + u.length) % u.length] ?? 0;
  }

  update(dt: number): void {
    const { input, scenes, player } = this.ctx;
    this.hasPaintTarget = false;
    // on its first frame in hand (the brush is held from the start, before the HUD listens)
    if (!this.toldUse) {
      this.toldUse = true;
      this.ctx.events.emit('toast', {
        text: '按住左键唤回原色 · 右键切换复原 / 自由点染',
        seconds: 5,
        once: 'brush-use',
      });
    }
    if (input.pressed('alt')) {
      this.mode = this.mode === 'restore' ? 'graffiti' : 'restore';
      if (this.mode === 'graffiti')
        this.ctx.events.emit('toast', { text: 'Q/R 或滚轮换颜色', seconds: 4, once: 'graffiti-colours' });
    }
    const wheel = input.takeWheel();
    if (input.pressed('nextColor') || wheel > 0) this.colorIndex++;
    if (input.pressed('prevColor') || wheel < 0) this.colorIndex--;

    const pool = aimedPool(this.ctx, (BRUSH_TIERS[this.ctx.state.inventory.brushTier] ?? BRUSH_TIERS[0]).range);
    if (pool) {
      const [id, site] = pool;
      const key = 'pool:' + id + ':' + site.since;
      if (this.strokeKey !== key || !input.held('use')) this.progress = 0;
      this.strokeKey = key;
      this.target = null;
      this.hint = '按住左键给墨迹染色';
      this.setStroking(input.held('use'));
      this.hasPaintTarget = this.stroking;
      if (this.stroking) {
        this.paintColor = this.color;
        Object.assign(this.hitPoint, { x: site.x, y: site.y + 0.06, z: site.z });
        this.progress = Math.min(1, this.progress + dt / INK_BRUSH_SECONDS);
        poolStroke.set(this.ctx, { id, fraction: this.progress, color: this.color });
        this.dabT -= dt;
        if (this.dabT <= 0) {
          this.dabT = DAB_INTERVAL;
          this.ctx.events.emit('paint:dab', { at: { ...this.hitPoint }, color: this.color });
        }
        if (this.progress >= 1) this.ctx.apply({ kind: 'paintInkPool', pool: id });
      } else poolStroke.delete(this.ctx);
      return;
    }
    if (this.strokeKey.startsWith('pool:')) {
      this.strokeKey = '';
      this.progress = 0;
      poolStroke.delete(this.ctx);
    }
    const scene = scenes.active;
    if (scene.ref.kind !== 'city') {
      this.target = null;
      this.progress = 0;
      this.hint = '';
      if (!this.toldWild) {
        this.toldWild = true;
        this.ctx.events.emit('toast', {
          text: '野外的颜色会随附近的城一起恢复',
          seconds: 5,
          once: 'wild-colour',
        });
      }
      this.setStroking(false);
      return;
    }
    const cityId = scene.ref.id;
    const layout = this.ctx.cities.byId(cityId);
    const tier = BRUSH_TIERS[this.ctx.state.inventory.brushTier] ?? BRUSH_TIERS[0];
    const hit = scene.physics.raycast(player.eye, player.forward, tier.range);
    // the ink curtain is not a collider, but nothing behind it can be painted
    const curtain = scene.brushStop?.(player.eye, player.forward) ?? null;
    if (curtain !== null && curtain < (hit?.dist ?? tier.range)) {
      this.target = null;
      this.progress = 0;
      this.hint = curtain > TUNING.tide.pushRange ? '走近墨帘' : '按住左键推回墨潮';
      this.setStroking(input.held('use') && curtain <= TUNING.tide.pushRange);
      return;
    }
    // a yard is the land itself, not a collider: look it up where the ray met the ground
    const surface = hit
      ? (surfaceAt(hit) ??
        (layout && hit.box.group === 'ground' ? groundSurfaceAt(layout, hit.point.x, hit.point.z) : null))
      : null;
    if (surface === null || !layout) {
      this.target = null;
      this.progress = 0;
      this.hint = '';
      this.setStroking(false);
      return;
    }
    const info = layout.surfaces[surface]!;
    this.paintColor = this.mode === 'restore' ? info.color : this.color;
    const current = this.ctx.state.cities.get(cityId)?.states[surface] ?? 0;
    const want = this.mode === 'restore' ? ORIGINAL : graffiti(this.color);
    const cost = surfaceCost(info);
    this.hint = `${KIND_NAMES[info.kind]} · ${cost} 份颜料${this.mode === 'restore' ? '' : `（${PALETTE[this.color]!.name}）`}`;
    if (current === want) {
      this.hint = `${KIND_NAMES[info.kind]} · 已完成`;
      this.target = null;
      this.progress = 0;
      this.setStroking(false);
      return;
    }
    // Check what applyPatch would check before the player spends a second on the stroke.
    const saved = this.ctx.state.cities.get(cityId);
    const guards = saved ? standingMonsters(layout, saved.defeated, info.chunk).length : 0;
    if (guards) {
      this.hint = `这个街区还有 ${guards} 只墨怪，先赶走它们（按 2 换武器）`;
      this.target = null;
      this.progress = 0;
      this.setStroking(false);
      return;
    }
    const inv = this.ctx.state.inventory;
    const have = inv.generic;
    const key = `${cityId}:${surface}:${want}`;
    const reason =
      have < cost
        ? `颜料不足（需要 ${cost}，剩 ${have}）`
        : this.blocked?.key === key
          ? this.blocked.reason
          : null;
    if (reason) {
      this.hint = `${KIND_NAMES[info.kind]} · ${reason}`;
      this.target = null;
      this.progress = 0;
      this.setStroking(false);
      return;
    }
    if (surface !== this.target || key !== this.strokeKey) {
      this.target = surface;
      this.strokeKey = key;
      this.progress = 0;
    }
    if (!input.held('use')) {
      this.progress = Math.max(0, this.progress - dt * 2);
      this.setStroking(false);
      return;
    }
    this.setStroking(true);
    if (hit) Object.assign(this.hitPoint, { x: hit.point.x, y: hit.point.y, z: hit.point.z });
    this.hasPaintTarget = hit !== null;
    // flecks of the colour going on, so the stroke is seen where it lands, not only in the HUD
    this.dabT -= dt;
    if (hit && this.dabT <= 0) {
      this.dabT = DAB_INTERVAL;
      const c = this.mode === 'restore' ? info.color : this.color;
      this.ctx.events.emit('paint:dab', { at: { ...this.hitPoint }, color: c });
    }
    this.progress += (dt * stats(this.ctx.state.growth).skill) / 100 / tier.secondsPerSurface;
    if (this.progress < 1) return;
    this.progress = 0;
    const r =
      this.mode === 'restore'
        ? this.ctx.apply({ kind: 'restore', city: cityId, surface })
        : this.ctx.apply({ kind: 'paint', city: cityId, surface, color: this.color });
    if (!r.ok) {
      this.blocked = { key, reason: r.reason };
      this.setStroking(false);
      this.ctx.events.emit('toast', { text: r.reason });
      return;
    }
    const shown = this.mode === 'restore' ? info.color : this.color;
    this.ctx.events.emit('paint:bloom', { at: { ...this.hitPoint }, color: shown });
    this.setStroking(false);
  }

  private setStroking(on: boolean): void {
    if (!on) this.hasPaintTarget = false;
    if (on === this.stroking) return;
    this.stroking = on;
    this.ctx.events.emit('brush:stroke', { stroking: on });
  }

  hud(): ToolHud {
    const inv = this.ctx.state.inventory;
    const modeLine =
      this.mode === 'restore'
        ? `修复 · 颜料 ${inv.generic}`
        : `涂鸦 · ${PALETTE[this.color]!.name} · 颜料 ${inv.generic}`;
    return {
      lines: [modeLine, this.hint].filter(Boolean),
      progress: (this.target !== null || this.strokeKey.startsWith('pool:')) && this.progress > 0 ? this.progress : null,
      swatch: this.mode === 'graffiti' ? this.color : null,
    };
  }

  onEquip(): void {
    this.toldUse = false;
  }

  inHand(): InHand {
    return {
      item: 'brush',
      aiming: false,
      painting: this.stroking,
      paintColor: this.mode === 'graffiti' ? this.color : this.paintColor,
      paintTarget: this.stroking && this.hasPaintTarget ? this.hitPoint : undefined,
    };
  }

  onUnequip(): void {
    poolStroke.delete(this.ctx);
    this.strokeKey = '';
    this.setStroking(false);
    this.target = null;
    this.progress = 0;
  }
}
