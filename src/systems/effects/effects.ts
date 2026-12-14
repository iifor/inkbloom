import { footContact } from '@/systems/player/footfall';
import { groundUnder, type Ground } from '@/systems/audio/footsteps';
import { windups } from '@/systems/tools/role-trigger';
import { rolePoseSocket, roleReleasePoint } from '@/systems/player/aim-point';
import { roleMove } from '@/content/role-combat';
import { localInk } from '@/systems/figures/ink-transition';
import { InkPatternFx } from './ink-pattern-fx';
import { RoleStrokes } from './role-stroke';
// Visual feedback: ink and colour flecks, and camera shake. Listens to game events only, like
// the audio system, so effects can be removed or restyled without touching gameplay.
import * as THREE from 'three';
import { ACCENT_COLORS, color } from '@/content/palette';
import { TUNING } from '@/content/tuning';
import { ALWAYS_COLOR, GeometryBuilder } from '@/engine/render/geometry-builder';
import { dropGeometry } from '@/engine/render/soft-shapes';
import { makeInkMaterial } from '@/engine/render/ink-material';
import type { GameEvents, Point3 } from '@/game/events';
import type { GameContext, System } from '@/game/types';
import { npcStrokeModel, NpcBattleFx } from './npc-battle-fx';
import { inkPlayerModel } from '@/content/player-model-roster';

const MAX = 700;
const HIDDEN = new THREE.Matrix4().makeScale(0, 0, 0);

interface Fleck {
  x: number;
  y: number;
  z: number;
  vx: number;
  vy: number;
  vz: number;
  /** Upward acceleration (negative falls). */
  lift: number;
  size: number;
  life: number;
  maxLife: number;
}

interface Burst {
  readonly drift?: Point3;
  readonly count: number;
  readonly color: number;
  readonly speed: number;
  readonly up?: number;
  readonly size?: number;
  readonly life?: number;
  readonly lift?: number;
}

interface Ripple {
  readonly mesh: THREE.Mesh;
  radius: number;
  t: number;
  life: number;
}

const MAX_RIPPLES = 12;

export class EffectsSystem implements System {
  readonly id = 'effects';
  private readonly mesh: THREE.InstancedMesh;
  private readonly flecks: (Fleck | null)[] = new Array(MAX).fill(null);
  private readonly ripples: Ripple[] = [];
  private readonly rippleGeo: THREE.BufferGeometry;
  private readonly rippleMat: THREE.Material;
  private cursor = 0;
  private readonly release: (() => void)[] = [];
  private readonly m = new THREE.Matrix4();
  private readonly q = new THREE.Quaternion();
  private readonly v = new THREE.Vector3();
  private readonly s = new THREE.Vector3();
  private readonly c = new THREE.Color();
  private dirty = false;
  private readonly strokes: RoleStrokes;
  private readonly pictures: InkPatternFx;
  private pendingRelease?: GameEvents['role:stroke'];
  private readonly npc: NpcBattleFx;

  constructor(private readonly ctx: GameContext) {
    this.strokes = new RoleStrokes(ctx.renderer.scene);
    this.pictures = new InkPatternFx(ctx.renderer.scene);
    this.npc = new NpcBattleFx(ctx);
    const g = new GeometryBuilder();
    g.meshSmooth(dropGeometry(), new THREE.Matrix4(), 0, ALWAYS_COLOR);
    this.mesh = new THREE.InstancedMesh(g.build(), makeInkMaterial(), MAX);
    this.mesh.frustumCulled = false;
    for (let i = 0; i < MAX; i++) {
      this.mesh.setMatrixAt(i, HIDDEN);
      this.mesh.setColorAt(i, this.c.setRGB(0, 0, 0));
    }
    this.mesh.count = 0;
    ctx.renderer.scene.add(this.mesh);
    const rg = new GeometryBuilder();
    const ring = new THREE.RingGeometry(0.76, 1, 28);
    ring.rotateX(-Math.PI / 2);
    rg.meshSmooth(ring, new THREE.Matrix4(), color('cream'), ALWAYS_COLOR);
    ring.dispose();
    this.rippleGeo = rg.build();
    this.rippleMat = makeInkMaterial();

    const ink = color('charcoal');
    // Monsters use solid ink while dust and chips use graphite.
    const blot = color('ink');
    const on = ctx.events.on.bind(ctx.events);
    const shakeNear = (at: Point3, reach: number, amount: number): void => {
      const d = Math.hypot(at.x - ctx.player.position.x, at.z - ctx.player.position.z);
      if (d < reach) ctx.player.shake(amount * (1 - d / reach));
    };
    this.release.push(
      on('ink:pattern', event => this.pictures.add(event)),
      on('role:stroke', event => {
        // Held attacks already have a continuously updated, hand-bound effect.
        if (event.local && (event.stage === 'ready' || event.stage === 'charged') &&
            windups.get(ctx)?.model === event.model) return;
        // Tools emit before the visible pose updates. Sample this frame's
        // hand on release, especially when the player only tapped the button.
        if (event.local && event.stage === 'release' && roleMove(event.model, event.variant)?.kind === 'ranged')
          this.pendingRelease = event;
        else this.strokes.add(event);
      }),
      on('role:arc', ({ from, to }) => this.strokes.add({
        model: 'mage', stage: 'release', at: from, muzzle: from, end: to,
        direction: new THREE.Vector3().subVectors(to, from).normalize(),
      }, 0.72)),
      on('monster:trail', event => this.strokes.addTip(event)),
      on('npc:strike', ({ origin, target, job, model, stage }) => {
        const at = stage === 'impact' ? target : origin;
        if (Math.hypot(at.x - ctx.player.position.x, at.z - ctx.player.position.z) > 45) return;
        const direction = new THREE.Vector3().subVectors(target, origin).normalize();
        this.strokes.add({ model: model ?? npcStrokeModel[job], stage, at, end: target, direction }, 0.82, true);
      }),
      on('scene:entered', () => { this.pendingRelease = undefined; this.strokes.clear(); this.pictures.clear(); ctx.renderer.footprints.clear(); ctx.renderer.puddles.clear(); }),
      on('ink:attack', ({ at, yaw, color: tint, size, stage, modelAttack }) => {
        if (stage !== 'swing' || modelAttack) return;
        // A short crescent of wet ink follows the hands across the front of the body.
        for (let i = 0; i < 9; i++) {
          const angle = yaw + (i / 8 - 0.5) * 1.7;
          this.burst({ x: at.x - Math.sin(angle) * size, y: at.y + 0.15 * Math.sin(i / 8 * Math.PI),
            z: at.z - Math.cos(angle) * size }, {
            count: 1, color: i % 3 === 0 ? tint : blot, speed: 0.6, up: 0.2,
            size: 0.09 * size, lift: -3, life: 0.2,
          });
        }
      }),
      on('ink:impact', ({ at, result, remote }) => {
        const blocked = result === 'blocked';
        const down = result === 'down';
        this.burst(at, { count: down ? 22 : blocked ? 8 : 14,
          color: blocked ? color('yellow') : blot, speed: blocked ? 3.2 : 4.4,
          up: down ? 1.8 : 0.6, size: down ? 0.13 : 0.08, lift: -7, life: down ? 0.65 : 0.38 });
        if (down) this.ripple(at, 2.8, 0.42);
        if (!remote) {
          ctx.player.shake(down ? 0.42 : blocked ? 0.16 : 0.26);
          ctx.player.punch(blocked ? 0.008 : down ? 0.022 : 0.014);
        }
      }),
      on('npc:alarm', ({ at, stage }) => {
        if (stage === 'repeat') return;
        const spark = { ...at, y: at.y + (stage === 'altar' ? 3 : 1) };
        this.burst(spark, { count: 12, color: color('cream'), speed: 4, up: 2, size: 0.09, lift: -8, life: 0.45 });
        this.burst(spark, { count: 9, color: color('red'), speed: 2, up: 1, size: 0.07, lift: -4, life: 0.8 });
      }),
      on('npc:skill', ({ at, kind }) => {
        if (kind === 'arrow') return;
        this.burst(at, { count: kind === 'heal' ? 3 : 6,
          color: color(kind === 'heal' ? 'green' : kind === 'block' ? 'yellow' : kind === 'food' ? 'orange' : 'blue'),
          speed: 1, up: 0.6, size: 0.055, lift: 1, life: 0.5 });
      }),
      on('well:bloom', ({ at, color: c }) =>
        this.burst(at, { count: 14, color: c, speed: 2.5, up: 1.5, size: 0.1, lift: 2 }),
      ),
      on('shot:impact', ({ at }) => {
        // a puff of paper dust and a few ink chips off the wall
        this.burst(at, { count: 4, color: color('cream'), speed: 1.2, size: 0.07, lift: -2, life: 0.4 });
        this.burst(at, { count: 3, color: ink, speed: 2.5, up: 1, size: 0.035, lift: -9, life: 0.5 });
      }),
      on('shot:hit', ({ killed, heavy }) => {
        if (killed) {
          ctx.player.shake(heavy ? 0.36 : 0.22);
          ctx.player.punch(heavy ? 0.015 : 0.008);
        } else if (heavy) {
          ctx.player.shake(0.22);
          ctx.player.punch(0.011);
        } else {
          ctx.player.shake(0.065);
        }
      }),
      on('monster:interrupted', ({ at }) => {
        this.burst(at, { count: 14, color: color('yellow'), speed: 4.5, up: 1.8, size: 0.1, lift: -5, life: 0.5 });
        this.burst(at, { count: 8, color: color('cream'), speed: 3.2, up: 1.2, size: 0.08, lift: -3, life: 0.45 });
        this.ripple(at, 2.6, 0.38);
        shakeNear(at, 26, 0.32);
      }),
      on('monster:hit', ({ at, amount }) => {
        const big = amount >= 50;
        this.burst(at, { count: big ? 12 : 7, color: blot, speed: big ? 5.2 : 4.2, up: 0.8, size: big ? 0.11 : 0.085, lift: -9 });
        this.burst(at, { count: big ? 8 : 4, color: big ? color('yellow') : color('sky'), speed: big ? 4.4 : 3.0, up: 1.2, size: 0.065, lift: -4, life: 0.42 });
      }),
      on('monster:died', ({ at }) => {
        this.burst(at, { count: 22, color: blot, speed: 6.5, up: 2.2, size: 0.14, lift: -9, life: 0.9 });
        this.burst(at, { count: 6, color: blot, speed: 2.2, size: 0.3, lift: -9, life: 0.7 });
        this.ripple(at, 3.2, 0.48);
      }),
      on('blast', ({ at, radius }) => {
        this.burst(at, { count: 26, color: color('sky'), speed: radius * 2.1, up: 3.2, size: 0.16, lift: -7, life: 0.9 });
        this.burst(at, { count: 18, color: color('orange'), speed: radius * 1.6, up: 2.4, size: 0.14, lift: -6, life: 0.85 });
        this.burst(at, { count: 12, color: color('yellow'), speed: radius * 1.2, up: 1.8, size: 0.1, lift: -3, life: 0.75 });
        this.ripple(at, Math.max(2.5, radius * 1.25), 0.48);
        shakeNear(at, radius * 6, 0.85);
      }),
      on('monster:stroke', ({ kind, stage, at, forward, model, size, tint }) => {
        if (Math.hypot(at.x - ctx.player.position.x, at.z - ctx.player.position.z) > 45) return;
        const avatar = inkPlayerModel(model);
        if (avatar) {
          this.strokes.add({ stage, at, direction: forward, end: at, model: avatar.key }, 0.86, true);
          return;
        }
        const recoil = kind === 'lunge' && stage === 'release';
        const push = stage === 'ready' ? 0.3 : recoil ? -3 : 2.4;
        const drift = { x: forward.x * push, y: forward.y * push, z: forward.z * push };
        this.burst(at, { color: recoil ? color('sand') : tint, drift, count: stage === 'ready' ? 3 : Math.round(6 + 4 * size),
          speed: stage === 'ready' ? 0.55 : 1.4 * size, up: recoil ? 0.85 : 0.38, lift: -4,
          size: (kind === 'spit' ? 0.085 : 0.060) * size, life: stage === 'impact' ? 0.30 : 0.22 });
      }),
      on('player:hurt', ({ melee }) => {
        ctx.player.shake(0.45);
        // a blow up close tips the view up for a moment
        if (melee) ctx.player.punch(TUNING.combat.feel.aimPunch);
      }),
      on('player:jump', ({ air }) => {
        if (!air) return;
        this.burst(ctx.player.position, {
          color: color('cream'), count: 7, speed: 1.25, up: -0.3, lift: -4, size: 0.038, life: 0.27,
        });
      }),
      on('player:step', ({ side }) => {
        if (ctx.scenes.active.ref.kind === 'wild' && ctx.player.waterMode === 'dry')
          this.pressGround(side, 0, groundUnder(ctx, side));
      }),
      on('player:land', ({ impact, water }) => {
        if (impact > 0.5) ctx.player.shake(impact * 0.5);
        // Water contacts already have their own spray and wave emitters.
        if (water || impact < 0.22) return;
        if (ctx.scenes.active.ref.kind === 'wild' && ctx.player.waterMode === 'dry') {
          const ground = groundUnder(ctx);
          if (ground.footing === 'shallows') return;
          const left = this.pressGround(0, impact, ground);
          const right = this.pressGround(1, impact, ground);
          if (left || right) return;
        }
        const { x, y, z } = ctx.player.position;
        this.burst({ x, y: y + 0.04, z }, {
          color: ctx.combat.infected ? blot : color('sand'), count: Math.ceil(impact * 12),
          speed: 0.7 + impact, up: 0.64, size: 0.025 + 0.035 * impact, life: 0.28, lift: -6,
        });
      }),
      on('growth:level', () => this.rainbow(ctx.player.position, 30, 1.2)),
      on('city:completed', (event) => this.altarChange(event)),
    );
  }

  /** Use the existing fleck pool once per altar, independent of village size. */
  private altarChange({ owner, outcome, at }: GameEvents['city:completed']): void {
    if (outcome === 'observed') return;
    const ink = owner === 'ink';
    const main = color(ink ? 'ink' : 'cream');
    if (outcome === 'loss') {
      this.burst({ ...at, y: at.y + 0.8 }, {
        count: 6, color: main, speed: 0.7, lift: -3, size: 0.07, life: 0.55,
      });
      return;
    }
    // Minglan light opens out from the altar. Xuanmo drops spiral into the pool.
    const accent = color(ink ? 'purple' : 'yellow');
    const radius = ink ? 1.9 : 1.2;
    const count = 20;
    for (let i = 0; i < count; i++) {
      const angle = (i * Math.PI * 2) / count;
      const x = Math.cos(angle);
      const z = Math.sin(angle);
      this.burst({ x: at.x + radius * x, y: at.y + (ink ? 1 : 0.3), z: at.z + radius * z }, {
        count: 1, color: i % 2 ? main : accent, speed: 0.36, size: 0.1, life: 1.1,
        drift: ink ? { x: -1.4 * x - z, y: 0.7, z: x - 1.4 * z } : { x, y: 1.6, z },
        lift: ink ? -2.7 : 0.6,
      });
    }
  }

  /** Flecks of every colour rising from a ring around the player's feet. They start a couple of
   * metres out so none passes through the camera. */
  private rainbow(at: Point3, count: number, speed: number): void {
    for (let i = 0; i < count; i++) {
      const c = ACCENT_COLORS[i % ACCENT_COLORS.length]!;
      const a = (i / count) * Math.PI * 2;
      const r = 2 + Math.random();
      this.burst(
        { x: at.x + Math.cos(a) * r, y: at.y + 0.2, z: at.z + Math.sin(a) * r },
        { count: 1, color: c, speed: speed * 0.6, up: speed * 1.5, size: 0.1, lift: 1.5, life: 1.6 },
      );
    }
  }

  private pressGround(side: number, impact: number, ground: Ground): boolean {
    const { player, renderer, wilderness } = this.ctx;
    const snow = ground.snow;
    if (player.flying || player.pilotBoat || (snow < 0.48 && !ground.sandKind && (ground.puddle ?? 0) <= 0.12)) return false;
    const p = player.position;
    const yaw = player.walkYaw, sign = side ? 1 : -1;
    const sin = Math.sin(yaw), cos = Math.cos(yaw);
    const sole = footContact(p, yaw, side, impact > 0);
    const { x, z } = sole;
    const y = wilderness.heightAt(x, z);
    // No ghost trail on terrain underneath a bridge, boat or high ledge.
    if (Math.abs(p.y - y) > 0.28) return false;
    const force = Math.min(1, impact * 1.8 + player.speed * 0.07);
    if (ground.puddle && ground.puddle > 0.12 && snow < 0.18) {
      const kick = impact > 0 ? 0.9 : 0.44;
      renderer.puddleSplash(x, y, z, ground.puddle * (0.64 + 0.36 * force),
        sin * 0.46 + sign * cos * kick, cos * 0.46 - sign * sin * kick);
      return true;
    }
    const now = performance.now() / 1000;
    if (snow < 0.48) {
      const damp = Math.min(1, Math.max(ground.dampSand ?? 0, ground.wet));
      renderer.footprints.press(x, y, z, sole.yaw, 0.76 + 0.24 * force, now, damp);
      // Wet grains bind together. Dry grains fan back from the lifting heel.
      const loose = 1 - damp;
      if (loose > 0.18) {
        const wind = renderer.atmosphere.weather;
        const kick = 0.24 + 0.35 * force;
        this.burst({ x: x + sin * 0.075, y: y + 0.025, z: z + cos * 0.075 }, {
          color: color('sand'), count: Math.ceil((4 + 8 * force) * loose),
          size: 0.020 + 0.017 * force, up: 0.62 + 0.60 * force,
          speed: 0.45 + 0.35 * force, lift: -7.2, life: 0.26 + 0.15 * force,
          drift: { x: sin * kick + cos * sign * 0.16 + wind.windX * 0.09, y: 0,
            z: cos * kick - sin * sign * 0.16 + wind.windZ * 0.09 },
        });
      }
      return true;
    }
    renderer.footprints.press(x, y, z, sole.yaw, snow * (0.85 + 0.15 * force), now);
    this.burst({ x, y: y + 0.05, z }, {
      color: color('snow'), count: 6 + Math.round(8 * force),
      size: 0.027 + 0.018 * force, up: 0.84 + 0.58 * force,
      speed: 0.63 + 0.48 * force, lift: -7.5, life: 0.34 + 0.14 * force,
      drift: { x: sin * 0.4 + sign * cos * 0.2, y: 0, z: cos * 0.4 - sign * sin * 0.2 },
    });
    return true;
  }

  burst(at: Point3, b: Burst): void {
    for (let k = 0; k < b.count; k++) {
      const theta = Math.random() * Math.PI * 2;
      const phi = Math.acos(2 * Math.random() - 1);
      const sp = b.speed * (0.4 + 0.6 * Math.random());
      const life = (b.life ?? 0.7) * (0.6 + 0.4 * Math.random());
      const i = this.cursor;
      this.cursor = (this.cursor + 1) % MAX;
      this.flecks[i] = {
        x: at.x,
        y: at.y,
        z: at.z,
        vx: Math.sin(phi) * Math.cos(theta) * sp + (b.drift?.x ?? 0),
        vy: Math.cos(phi) * sp + (b.up ?? 0) + (b.drift?.y ?? 0),
        vz: Math.sin(phi) * Math.sin(theta) * sp + (b.drift?.z ?? 0),
        lift: b.lift ?? -9,
        size: (b.size ?? 0.1) * (0.6 + 0.8 * Math.random()),
        life,
        maxLife: life,
      };
      this.mesh.setColorAt(i, this.c.setRGB(b.color, 0, 0));
      this.mesh.instanceColor!.needsUpdate = true;
    }
    this.dirty = true;
  }

  /** Expanding painterly shockwave ring along the ground. */
  ripple(at: Point3, radius: number, life = 0.42): void {
    if (this.ripples.length >= MAX_RIPPLES) {
      const oldest = this.ripples.shift()!;
      oldest.mesh.removeFromParent();
    }
    const mesh = new THREE.Mesh(this.rippleGeo, this.rippleMat);
    const groundY = this.ctx.scenes.active.physics.groundBelow(at.x, at.y + 0.8, at.z, 6) ?? at.y;
    mesh.position.set(at.x, groundY + 0.08, at.z);
    mesh.scale.set(0.3, 1, 0.3);
    this.ctx.renderer.scene.add(mesh);
    this.ripples.push({ mesh, radius, t: 0, life });
  }

  update(dt: number): void {
    this.npc.update();
    const morph = localInk.get(this.ctx);
    this.pictures.update(dt, morph?.pattern, morph?.model, this.ctx.state.clock, this.ctx.player.position,
      this.ctx.scenes.active.physics.ground);
    if (this.pendingRelease) {
      const event = this.pendingRelease;
      this.pendingRelease = undefined;
      this.strokes.add({ ...event, muzzle: roleReleasePoint(this.ctx, event.model) });
    }
    const winding = windups.get(this.ctx);
    this.strokes.update(dt, winding && {
      ...winding, eye: this.ctx.player.eye, forward: this.ctx.player.forward,
      socket: rolePoseSocket(this.ctx, winding.model),
    }, this.ctx.combat.shieldLeft > 0 && this.ctx.combat.alive ? this.ctx.player.position : undefined);
    for (let i = this.ripples.length - 1; i >= 0; i--) {
      const r = this.ripples[i]!;
      r.t += dt;
      if (r.t >= r.life) {
        r.mesh.removeFromParent();
        this.ripples.splice(i, 1);
        continue;
      }
      const k = r.t / r.life;
      const ease = 1 - (1 - k) * (1 - k);
      const s = 0.35 + ease * r.radius;
      const yFade = Math.max(0.01, 1 - k);
      r.mesh.scale.set(s, yFade, s);
    }
    if (!this.dirty) return;
    // Keep centimetre-sized flecks distinct even a million metres from spawn.
    const player = this.ctx.player.position;
    this.mesh.position.set(Math.round(player.x / 512) * 512, 0, Math.round(player.z / 512) * 512);
    let alive = false;
    // draw only up to the last fleck in flight, not all MAX slots every frame
    let top = 0;
    for (let i = 0; i < MAX; i++) {
      const f = this.flecks[i];
      if (!f) continue;
      f.life -= dt;
      if (f.life <= 0) {
        this.flecks[i] = null;
        this.mesh.setMatrixAt(i, HIDDEN);
        continue;
      }
      alive = true;
      top = i + 1;
      f.vy += f.lift * dt;
      const drag = Math.exp(-2.5 * dt);
      f.vx *= drag;
      f.vz *= drag;
      f.x += f.vx * dt;
      f.y += f.vy * dt;
      f.z += f.vz * dt;
      const k = f.size * Math.min(1, (f.life / f.maxLife) * 2);
      this.mesh.setMatrixAt(i, this.m.compose(this.v.set(f.x - this.mesh.position.x, f.y, f.z - this.mesh.position.z), this.q, this.s.set(k, k, k)));
    }
    this.mesh.instanceMatrix.needsUpdate = true;
    this.mesh.count = top;
    this.dirty = alive;
  }

  dispose(): void {
    this.npc.dispose();
    this.strokes.dispose();
    this.pictures.dispose();
    for (const r of this.release) r();
    for (const r of this.ripples) r.mesh.removeFromParent();
    this.ripples.length = 0;
    this.rippleGeo.dispose();
    this.rippleMat.dispose();
    this.mesh.geometry.dispose();
    this.mesh.removeFromParent();
  }
}
