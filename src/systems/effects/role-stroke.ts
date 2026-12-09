import * as THREE from 'three';
import { strokeMotion } from '@/content/attack-motion';
import { isHeavy, roleMove, type MoveVariant, type ModelKey } from '@/content/role-combat';
import { color } from '@/content/palette';
import { GeometryBuilder, ALWAYS_COLOR } from '@/engine/render/geometry-builder';
import { makeInkMaterial, NO_SHADOW_LAYER } from '@/engine/render/ink-material';
import type { GameContext } from '@/game/types';
import type { GameEvents, Point3 } from '@/game/events';
import { bladeRelease, chargePoint, contactMark } from './role-stroke-patterns';
import { roleReleasePoint } from '@/systems/player/aim-point';

type Stroke = GameEvents['role:stroke'];

/** Emit the release even on a miss. Only the combat systems report an impact. */
export function roleStroke(ctx: GameContext, model: ModelKey, stage: Stroke['stage'],
  at: Point3, direction: Point3, endpoint?: Point3, variant?: MoveVariant): void {
  const origin = new THREE.Vector3().copy(at);
  const dir = new THREE.Vector3().copy(direction).normalize();
  if (!dir.lengthSq()) dir.set(0, 0, -1);
  const attack = roleMove(model, variant);
  if (!attack) return;
  const wall = stage === 'release' && attack.kind === 'ranged' && !endpoint
    ? ctx.scenes.active.physics.raycast(origin, dir, attack.range) : undefined;
  const limit = wall?.dist ?? attack.range;
  const end = endpoint ? new THREE.Vector3().copy(endpoint) : origin.clone().addScaledVector(dir, limit);
  const muzzle = stage === 'release' && attack.kind === 'ranged' && at === ctx.player.eye
    ? roleReleasePoint(ctx, model) : undefined;
  ctx.events.emit('role:stroke', { model, stage, at: origin, muzzle, direction: dir, end, variant });
  if (wall) ctx.events.emit('shot:impact', { at: end });
}

interface Trail { points: THREE.Vector3[]; tint: number; width: number; age: number; life: number }
const SEGMENTS = 28;
const MAX_TRAILS = 64;
const MAX_TIP_MARKS = 128;
const up = new THREE.Vector3(0, 1, 0);
const axis = new THREE.Vector3(0, 0, 1);

/** Tapered brush marks drawn with the game's palette and depth buffer. */
export class RoleStrokes {
  private readonly trails: Trail[] = [];
  private readonly tips: { a: THREE.Vector3; b: THREE.Vector3; tint: number; width: number; age: number }[] = [];
  private readonly mesh: THREE.InstancedMesh;
  private readonly transform = new THREE.Object3D();
  private readonly segment = new THREE.Vector3();
  private readonly chargeRight = new THREE.Vector3();
  private readonly chargeUp = new THREE.Vector3();
  private readonly pointA = new THREE.Vector3();
  private readonly pointB = new THREE.Vector3();
  private clock = 0;
  private readonly pigment = new THREE.Color();
  constructor(scene: THREE.Scene) {
    const g = new GeometryBuilder();
    const nib = new THREE.CylinderGeometry(1, 1, 1, 6);
    g.mesh(nib, new THREE.Matrix4().makeRotationX(Math.PI / 2), 0, ALWAYS_COLOR);
    nib.dispose();
    const material = makeInkMaterial();
    material.defines.ATTACK_STROKE = '';
    this.mesh = new THREE.InstancedMesh(g.build(), material, (MAX_TRAILS + 3) * SEGMENTS + MAX_TIP_MARKS);
    this.mesh.name = 'role-attack-strokes';
    this.mesh.layers.set(NO_SHADOW_LAYER);
    this.mesh.count = 0;
    this.mesh.frustumCulled = false;
    this.mesh.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
    scene.add(this.mesh);
  }

  add(event: Stroke, scale = 1, simulatedProjectile = false): void {
    const { shape, tint, width } = strokeMotion(event.model, event.variant);
    const ready = event.stage === 'ready';
    const ranged = roleMove(event.model, event.variant)!.kind === 'ranged';
    const forward = new THREE.Vector3().copy(event.direction);
    const right = new THREE.Vector3().crossVectors(forward, up);
    if (right.lengthSq() < 0.0001) right.set(1, 0, 0);
    right.normalize();
    const vertical = right.clone().cross(forward);
    const from = (x: number, y: number, z: number) => new THREE.Vector3().copy(event.at)
      .addScaledVector(right, x * scale).addScaledVector(vertical, y * scale).addScaledVector(forward, z * scale);
    const add = (sample: (t: number) => THREE.Vector3, pigment: number, thickness: number, life: number, delay = 0) => {
      if (this.trails.length >= MAX_TRAILS) this.trails.shift();
      this.trails.push({ points: Array.from({ length: SEGMENTS + 1 }, (_, i) => sample(i / SEGMENTS)),
        tint: pigment, width: thickness * scale, age: -delay, life });
    };
    const heavy = isHeavy(event.variant);
    const cream = color('cream');
    const circle = (radius: number, z: number, pigment: number, life: number) =>
      add(t => from(radius * Math.cos(t * Math.PI * 2), radius * Math.sin(t * Math.PI * 2), z), pigment, 0.045, life);

    if (event.stage === 'impact') {
      contactMark({ from, add }, event.model, event.variant, tint, heavy);
      return;
    }
    if (event.stage === 'charged') {
      for (const side of [-1, 1]) add(t => from(0.27 + side * (0.28 - 0.27 * t), -0.20, 0.76 + t * 0.07),
        cream, 0.035, 0.24);
      return;
    }
    if (ready && (shape === 'spell' || shape === 'bolt')) {
      const radius = shape === 'spell' ? 0.16 : 0.10;
      for (const side of [-1, 1]) add(t => {
        const a = side * Math.PI * t;
        return from(0.25 + radius * Math.cos(a) * (1 - t), -0.18 + radius * Math.sin(a), 0.8 + t * 0.20);
      }, side === 1 ? tint : cream, 0.025, roleMove(event.model, event.variant)!.interval * 0.35);
      return;
    }
    if (ready) {
      // Two short strokes gather beside the attacking hand, clear of the sight line.
      for (const sign of [-1, 1]) add(t => from(0.31 + sign * (1 - t) * 0.13,
        -0.19 - (1 - t) * 0.12, 0.75 + t * 0.15), tint, Math.max(0.02, width * 0.45),
        roleMove(event.model, event.variant)!.interval * 0.24);
      return;
    }
    const reverse = event.variant === 'follow' || (heavy && (event.model === 'rpg/Rogue' || event.model === 'rpg/Warrior'));
    if (ranged) {
      const start = event.muzzle ? new THREE.Vector3().copy(event.muzzle) : from(0.18, -0.14, 0.55);
      const end = new THREE.Vector3().copy(event.end);
      const shot = end.clone().sub(start).normalize();
      const beside = new THREE.Vector3().crossVectors(shot, up);
      if (beside.lengthSq() < 0.0001) beside.copy(right);
      beside.normalize();
      const above = beside.clone().cross(shot);
      const atHand = (x: number, y: number, z: number) => start.clone()
        .addScaledVector(beside, x * scale).addScaledVector(above, y * scale).addScaledVector(shot, z * scale);
      // The moving tip soon shrinks in perspective. Keep a short, recognizable release at the hand.
      const radius = heavy ? 0.27 : 0.17;
      if (shape === 'spell') {
        for (const sign of [-1, 1]) add(t => {
          const a = sign * Math.PI + t * Math.PI * 1.12;
          return atHand(radius * Math.cos(a), radius * Math.sin(a), 0.30 + t * 0.36);
        }, sign === 1 ? tint : cream, heavy ? 0.037 : 0.024, 0.25);
      } else {
        for (const sign of [-1, 1]) add(t => atHand(sign * radius * (1 - t),
          (shape === 'arrow' ? -0.07 : 0.10) * (1 - t), 0.27 + t * (shape === 'arrow' ? 0.48 : 0.26)),
          sign === 1 ? tint : cream, heavy ? 0.042 : 0.025, 0.17);
      }
      if (simulatedProjectile) return;
      add(t => start.clone().lerp(end, t * t), shape === 'arrow' ? cream : tint, width * 1.18, heavy ? 0.29 : 0.21);
      if (shape === 'arrow') {
        for (const side of [-1, 1]) add(t => start.clone().lerp(end, t * t)
          .addScaledVector(right, side * Math.sin(Math.PI * t) * (heavy ? 0.15 : 0.055)), tint, width * 0.60, 0.21);
      }
      if (shape !== 'arrow') add(t => {
        const a = t * Math.PI * (shape === 'spell' ? 8 : 4) * (event.variant === 'follow' || heavy ? -1 : 1);
        const r = Math.sin(Math.PI * t) * (shape === 'spell' ? 0.22 : 0.09) * (heavy ? 1.6 : 1);
        return start.clone().lerp(end, t * t).addScaledVector(right, r * Math.cos(a)).addScaledVector(vertical, r * Math.sin(a));
      }, shape === 'spell' ? event.model === 'rpg/Cleric' ? cream : color('pink') : color('sky'), width * 0.5, 0.24);
      return;
    }
    if (shape === 'daggers') {
      const hand = reverse ? -1 : 1;
      add(t => from(hand * (0.36 - t * 0.28), -0.30 + t * 0.12, 0.37 + t * 1.18), tint, width, 0.16);
      add(t => from(hand * (0.40 - t * 0.24), -0.32 + t * 0.10, 0.39 + t * 0.84), color('cream'), width * 0.45, 0.12);
      return;
    }
    if (shape === 'jab') {
      circle(heavy ? 0.26 : 0.15, 1.25, cream, 0.17);
      for (const sign of [-1, 1]) add(t => from(0.28 * (1 - t) + 0.045 * sign, -0.18 + t * 0.13,
        0.55 + t * 1.05), tint, width * 0.56, 0.15);
      return;
    }
    bladeRelease({ from, add }, event.model, tint, width, heavy, reverse);
  }

  addTip({ from, to, tint, width }: GameEvents['monster:trail']): void {
    if (this.tips.length === MAX_TIP_MARKS) this.tips.shift();
    this.tips.push({ a: new THREE.Vector3().copy(from), b: new THREE.Vector3().copy(to), tint, width, age: 0 });
  }

  clear(): void { this.trails.length = 0; this.tips.length = 0; this.mesh.count = 0; }
  private drawSegment(i: number, a: THREE.Vector3, b: THREE.Vector3, width: number): void {
    this.segment.subVectors(b, a);
    const length = this.segment.length();
    this.transform.position.copy(a).lerp(b, 0.5);
    this.transform.quaternion.setFromUnitVectors(axis, this.segment.divideScalar(length || 1));
    this.transform.scale.set(width, width, length * 1.04);
    this.transform.updateMatrix();
    this.mesh.setMatrixAt(i, this.transform.matrix);
    this.mesh.setColorAt(i, this.pigment);
  }

  update(dt: number, charge?: {
    model: ModelKey; variant?: MoveVariant; fraction: number; eye: THREE.Vector3; forward: THREE.Vector3;
  }): void {
    this.clock += dt;
    let count = 0;
    for (let i = this.tips.length - 1; i >= 0; i--) {
      const tip = this.tips[i]!;
      tip.age += dt;
      const fade = 1 - tip.age / 0.16;
      if (fade <= 0) { this.tips.splice(i, 1); continue; }
      this.pigment.setRGB(tip.tint, 0, 0);
      this.drawSegment(count++, tip.a, tip.b, tip.width * fade);
    }
    for (let i = this.trails.length - 1; i >= 0; i--) {
      const trail = this.trails[i]!;
      trail.age += dt;
      if (trail.age < 0) continue;
      const k = trail.age / trail.life;
      if (k >= 1) { this.trails.splice(i, 1); continue; }
      const head = Math.min(1, 0.08 + k * 3.8);
      const tail = Math.max(0, (k - 0.26) / 0.74);
      this.pigment.setRGB(trail.tint, 0, 0);
      for (let j = Math.floor(tail * SEGMENTS); j < Math.ceil(head * SEGMENTS); j++) {
        const a = trail.points[j]!, b = trail.points[j + 1]!;
        const lo = Math.max(0, tail * SEGMENTS - j);
        const hi = Math.min(1, head * SEGMENTS - j);
        if (hi <= lo || a.distanceToSquared(b) < 1e-10) continue;
        const t = (j + (lo + hi) * 0.5) / SEGMENTS;
        const w = trail.width * (0.23 + 0.77 * Math.sin(Math.PI * t)) * (1 - k * k);
        this.drawSegment(count++, this.pointA.copy(a).lerp(b, lo), this.pointB.copy(a).lerp(b, hi), w);
      }
    }
    if (charge) {
      const { fraction: f, forward, eye } = charge;
      const motion = strokeMotion(charge.model, charge.variant);
      const right = this.chargeRight.crossVectors(forward, up);
      if (right.lengthSq() < 0.0001) right.set(1, 0, 0);
      right.normalize();
      const vertical = this.chargeUp.crossVectors(right, forward);
      // Keep the weapon signature below the sight line throughout the aiming window.
      for (let arc = 0; arc < 2; arc++) {
        this.pigment.setRGB(arc ? color('cream') : motion.tint, 0, 0);
        for (let j = 0; j <= SEGMENTS; j++) {
          const t = j / SEGMENTS;
          const local = chargePoint(this.segment, motion, arc ? -1 : 1, t, f, this.clock);
          this.pointB.copy(eye).addScaledVector(forward, local.z)
            .addScaledVector(right, local.x).addScaledVector(vertical, local.y);
          if (j) this.drawSegment(count++, this.pointA, this.pointB, (0.008 + f * 0.009) * (0.35 + Math.sin(t * Math.PI)));
          this.pointA.copy(this.pointB);
        }
      }
    }
    this.mesh.count = count;
    if (count) {
      for (const attribute of [this.mesh.instanceMatrix, this.mesh.instanceColor!]) {
        attribute.clearUpdateRanges();
        attribute.addUpdateRange(0, count * attribute.itemSize);
        attribute.needsUpdate = true;
      }
    }
  }
  dispose(): void {
    this.mesh.removeFromParent();
    this.mesh.geometry.dispose();
    (this.mesh.material as THREE.Material).dispose();
    this.mesh.dispose();
  }
}
