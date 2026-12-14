import * as THREE from 'three';
import { strokeMotion } from '@/content/attack-motion';
import { isHeavy, roleMove, type MoveVariant, type ModelKey } from '@/content/role-combat';
import { color } from '@/content/palette';
import { GeometryBuilder, ALWAYS_COLOR } from '@/engine/render/geometry-builder';
import { makeInkMaterial, NO_SHADOW_LAYER } from '@/engine/render/ink-material';
import type { GameContext } from '@/game/types';
import type { GameEvents, Point3 } from '@/game/events';
import { bladeRelease, brushRelease, chargePoint, contactMark, shadowRelease } from './role-stroke-patterns';
import { arrowBurst, blessing, flowerRelease, lightning, starfall } from './role-spells';
import type { PoseSocket } from '@/systems/player/aim-point';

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
  // A cast into open sky or a vertical wall dissipates at the hand, without a fake floor target.
  const field = model === 'rpg/Wizard' || (model === 'inkbloom/Zhutang' && !!variant) ||
    (model === 'archer' && isHeavy(variant));
  const missedField = field && !endpoint && (!wall || wall.normal.y <= 0.35);
  ctx.events.emit('role:stroke', { model, stage, at: origin, local: at === ctx.player.eye, direction: dir, end, variant, missedField });
  if (wall) ctx.events.emit('shot:impact', { at: end });
}

interface Trail { points: THREE.Vector3[]; tint: number; width: number; age: number; life: number }
const SEGMENTS = 28;
const MAX_TRAILS = 80;
const MAX_FLIGHTS = 16;
interface Flight {
  start: THREE.Vector3; end: THREE.Vector3; beside: THREE.Vector3;
  age: number; life: number; heavy: boolean; archer: boolean; follow: boolean;
}
const MAX_TIP_MARKS = 128;
const up = new THREE.Vector3(0, 1, 0);
const axis = new THREE.Vector3(0, 0, 1);

/** Tapered brush marks drawn with the game's palette and depth buffer. */
export class RoleStrokes {
  private readonly trails: Trail[] = [];
  private readonly flights: Flight[] = [];
  private readonly tips: { a: THREE.Vector3; b: THREE.Vector3; tint: number; width: number; age: number }[] = [];
  private readonly mesh: THREE.InstancedMesh;
  private readonly transform = new THREE.Object3D();
  private readonly segment = new THREE.Vector3();
  private readonly chargeRight = new THREE.Vector3();
  private readonly chargeUp = new THREE.Vector3();
  private readonly chargeOrigin = new THREE.Vector3();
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
    this.mesh = new THREE.InstancedMesh(g.build(), material, (MAX_TRAILS + 5) * SEGMENTS + MAX_TIP_MARKS + MAX_FLIGHTS * 6);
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
    const add = (sample: (t: number) => THREE.Vector3, pigment: number, thickness: number, life: number,
      delay = 0, segments = SEGMENTS) => {
      segments = Math.min(segments, SEGMENTS);
      if (this.trails.length >= MAX_TRAILS) this.trails.shift();
      this.trails.push({ points: Array.from({ length: segments + 1 }, (_, i) => sample(i / segments)),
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
      if (event.model === 'inkbloom/Zhutang') {
        flowerRelease({ from: atHand, add }, start, end, beside, above,
          event.variant, simulatedProjectile, !!event.missedField);
        return;
      }
      if (shape === 'arrow') {
        const archer = event.model === 'archer';
        for (const side of [-1, 1]) add(t => atHand(side * 0.14 * (1-t), -0.07 * (1-t), 0.26 + t*0.5),
          tint, heavy ? 0.033 : 0.02, 0.14);
        if (!simulatedProjectile) {
          if (this.flights.length >= MAX_FLIGHTS) this.flights.shift();
          const life = Math.max(0.12, Math.min(0.36, start.distanceTo(end) / 75));
          this.flights.push({ start, end, beside, age: 0, life, heavy, archer, follow: event.variant === 'follow' });
          if (archer && heavy && !event.missedField) arrowBurst(add, end, life);
        }
        return;
      }
      const radius = heavy ? 0.34 : 0.22;
      for (const sign of [-1, 1]) add(t => atHand(radius * Math.cos(Math.PI*t),
        sign * radius * Math.sin(Math.PI*t), 0.12 + t*0.18), sign === 1 ? tint : cream, 0.034, 0.26);
      if (simulatedProjectile) return;
      if (shape === 'bolt') lightning(add, start, end, beside, above, heavy);
      else if (event.model === 'rpg/Cleric') blessing(add, end, beside, above, heavy);
      else if (!event.missedField) starfall(add, end, event.variant);
      return;
    }
    if (event.model === 'inkbloom/Yanzhou') {
      brushRelease({ from, add }, event.variant, tint, width);
      return;
    }
    if (event.model === 'assassin') {
      shadowRelease({ from, add }, event.variant, width);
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

  clear(): void { this.flights.length = 0; this.trails.length = 0; this.tips.length = 0; this.mesh.count = 0; }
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

  private drawString(count: number, grip: THREE.Object3D, hand: THREE.Object3D, fraction: number): number {
    const nock = hand.getWorldPosition(this.chargeOrigin);
    const center = grip.getWorldPosition(this.pointA);
    this.pigment.setRGB(color('cream'), 0, 0);
    // Endpoints of Ranger_Bow in its animated WeaponR local frame.
    for (const x of [-1.10, 1.057]) {
      this.pointB.set(x, -0.168, -0.07).applyMatrix4(grip.matrixWorld);
      this.drawSegment(count++, this.pointB, nock, 0.004 + fraction * 0.003);
    }
    this.pointB.lerpVectors(nock, center, 1.35);
    this.pigment.setRGB(color('sprout'), 0, 0);
    this.drawSegment(count++, nock, this.pointB, 0.009 + fraction * 0.007);
    return count;
  }

  update(dt: number, charge?: {
    model: ModelKey; variant?: MoveVariant; fraction: number; eye: THREE.Vector3; forward: THREE.Vector3;
    socket?: PoseSocket;
  }, ward?: THREE.Vector3): void {
    this.clock += dt;
    let count = 0;
    // Short moving silhouette. Damage still resolves on the calibrated release frame.
    for (let i = this.flights.length - 1; i >= 0; i--) {
      const f = this.flights[i]!;
      f.age += dt;
      const t = f.age / f.life;
      if (t >= 1) { this.flights.splice(i, 1); continue; }
      const length = Math.max(0.001, f.start.distanceTo(f.end));
      const tail = Math.max(0, t - 0.93/length);
      const head = this.pointA.lerpVectors(f.start, f.end, t);
      const back = this.pointB.lerpVectors(f.start, f.end, tail);
      this.pigment.setRGB(f.archer ? color('yellow') : color('cream'), 0, 0);
      this.drawSegment(count++, head, back, f.heavy ? 0.035 : 0.023);
      this.pigment.setRGB(f.archer ? color('teal') : color('sprout'), 0, 0);
      for (const sign of [-1, 1]) {
        head.lerpVectors(f.start, f.end, tail + (t-tail)*0.32);
        const spread = f.archer ? (f.heavy ? 0.24 : f.follow ? 0.18 : 0.13) : 0.095;
        back.lerpVectors(f.start, f.end, tail).addScaledVector(f.beside, spread * sign);
        this.drawSegment(count++, head, back, 0.027);
        if (f.archer && (f.follow || f.heavy)) {
          // The second vane travels with the shaft and never spawns a second impact.
          head.lerpVectors(f.start, f.end, Math.max(0, tail - 0.21 / length));
          back.lerpVectors(f.start, f.end, Math.max(0, tail - 0.61 / length))
            .addScaledVector(f.beside, spread * sign * 0.8);
          this.pigment.setRGB(color('yellow'), 0, 0);
          this.drawSegment(count++, head, back, 0.022);
          this.pigment.setRGB(color('teal'), 0, 0);
        }
      }
      head.lerpVectors(f.start, f.end, tail);
      if (f.archer) this.pigment.setRGB(f.follow ? color('yellow') : color('green'), 0, 0);
      back.lerpVectors(f.start, f.end, Math.max(0, tail - (f.heavy ? 3.5 : 1.6)/length));
      this.drawSegment(count++, head, back, f.heavy ? 0.023 : 0.012);
    }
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
      const segments = trail.points.length - 1;
      for (let j = Math.floor(tail * segments); j < Math.ceil(head * segments); j++) {
        const a = trail.points[j]!, b = trail.points[j + 1]!;
        const lo = Math.max(0, tail * segments - j);
        const hi = Math.min(1, head * segments - j);
        if (hi <= lo || a.distanceToSquared(b) < 1e-10) continue;
        const t = (j + (lo + hi) * 0.5) / segments;
        const w = trail.width * (0.23 + 0.77 * Math.sin(Math.PI * t)) * (1 - k * k);
        this.drawSegment(count++, this.pointA.copy(a).lerp(b, lo), this.pointB.copy(a).lerp(b, hi), w);
      }
    }
    if (ward) {
      // Visible for precisely as long as the shield can still absorb damage.
      for (const side of [-1, 1]) {
        this.pigment.setRGB(side > 0 ? color('sky') : color('cream'), 0, 0);
        for (let j = 0; j <= SEGMENTS; j++) {
          const t = j / SEGMENTS, a = this.clock * 2.7 + t * 2.65;
          this.pointB.set(ward.x + side * 0.67 * Math.cos(a), ward.y + 0.32 + t * 0.63,
            ward.z + side * 0.67 * Math.sin(a));
          if (j) this.drawSegment(count++, this.pointA, this.pointB, 0.006 + 0.014 * Math.sin(t * Math.PI));
          this.pointA.copy(this.pointB);
        }
      }
    }
    if (charge?.model === 'archer' && charge.socket?.drawHand) {
      // HeroGear owns the visible string. Only the luminous arrow belongs here.
      const start = charge.socket.drawHand.getWorldPosition(this.chargeOrigin);
      const tip = charge.socket.node.getWorldPosition(this.pointA).addScaledVector(charge.forward, 0.19);
      this.pigment.setRGB(color('yellow'), 0, 0);
      this.drawSegment(count++, start, tip, 0.006 + 0.005 * charge.fraction);
      const side = this.chargeRight.crossVectors(charge.forward, up).normalize();
      this.pigment.setRGB(color('teal'), 0, 0);
      for (const sign of [-1, 1]) {
        this.pointB.copy(tip).addScaledVector(charge.forward, -0.1).addScaledVector(side, sign * 0.04);
        this.drawSegment(count++, this.pointB, tip, 0.012);
      }
    } else if (charge?.socket?.drawHand) {
      count = this.drawString(count, charge.socket.node, charge.socket.drawHand, charge.fraction);
    } else if (charge) {
      const { fraction: f, forward, eye, socket } = charge;
      const origin = socket ? socket.node.getWorldPosition(this.chargeOrigin) : eye;
      const motion = strokeMotion(charge.model, charge.variant);
      const right = this.chargeRight.crossVectors(forward, up);
      if (right.lengthSq() < 0.0001) right.set(1, 0, 0);
      right.normalize();
      const vertical = this.chargeUp.crossVectors(right, forward);
      const accent = charge.model === 'archer' ? color('teal') : charge.model === 'assassin' ? color('sky')
        : charge.model === 'inkbloom/Zhutang' ? color('yellow') : color('cream');
      for (let arc = 0; arc < 2; arc++) {
        this.pigment.setRGB(arc ? accent : motion.tint, 0, 0);
        for (let j = 0; j <= SEGMENTS; j++) {
          const t = j / SEGMENTS;
          const local = chargePoint(this.segment, motion, arc ? -1 : 1, t, f, this.clock, !!socket, charge.model);
          this.pointB.copy(origin).addScaledVector(forward, local.z)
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
