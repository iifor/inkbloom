import * as T from 'three';
import { CONTACT_PHASE, DRAW_PHASE, releasePhase } from '@/content/attack-motion';
import type { Look } from '@/content/characters';
import { heroClass, heroCombatKey, type HeroClass } from '@/content/player-model-roster';
import { makeInkMaterial } from '@/engine/render/ink-material';
import { chordGeometry, heroGeometry } from './hero-gear-shape';
import type { PlayerPose } from './player-pose';

const { smoothstep } = T.MathUtils;
const hands = { swordsman: ['R'], assassin: ['R', 'L'], archer: ['L'], mage: ['R'] } as const;
const up = new T.Vector3(0, 1, 0);
const cache = new Map<HeroClass, { geometry: T.BufferGeometry; users: number }>();

// Only the immutable ornament is shared. Hand transforms, fingers and the
// animated line between the phoenix's wings belong to one individual rig.
class Grip {
  private readonly fingers: { joint: T.Object3D; saved: T.Quaternion; curl: T.Quaternion }[] = [];
  private readonly rotation = new T.Quaternion();
  private readonly target = new T.Quaternion();
  private readonly axis = new T.Vector3();
  private readonly pose = new T.Euler();
  private readonly side: number;
  readonly mesh: T.Mesh;
  constructor(private readonly hand: T.Object3D, suffix: 'R' | 'L', palm: number,
    geometry: T.BufferGeometry, material: T.Material) {
    this.side = suffix === 'R' ? -1 : 1;
    this.mesh = new T.Mesh(geometry, material);
    this.mesh.name = 'inkbloom-gear-' + suffix;
    this.mesh.position.set(this.side * 0.055 * palm, 0.99 * palm, -0.246 * palm);
    this.mesh.scale.setScalar(11.8 * palm);
    this.mesh.visible = false;
    hand.add(this.mesh);
    const sign = -this.side;
    for (const [n, name] of ['Index', 'Middle', 'Ring', 'Little', 'Thumb'].entries()) {
      for (let i = 0; i < 3; i++) {
        const joint = hand.getObjectByName(name + 'Finger' + (i + 1) + '_' + suffix);
        if (!joint) continue;
        const turn = name === 'Thumb'
          ? new T.Euler(0, sign * [-0.34, -0.85, -0.42][i]!, sign * [0.39, -0.15, -0.1][i]!)
          : new T.Euler(0, 0, sign * [0.81 + n * 0.017, 1.04, 0.71][i]!);
        this.fingers.push({ joint, saved: new T.Quaternion(), curl: new T.Quaternion().setFromEuler(turn) });
      }
    }
  }

  reset(): void {
    if (!this.mesh.visible) return;
    for (const { joint, saved } of this.fingers) joint.quaternion.copy(saved);
    this.mesh.visible = false;
  }

  apply(id: HeroClass, root: T.Quaternion, p: PlayerPose, phase: number, weight: number): void {
    for (const { joint, saved, curl } of this.fingers) {
      saved.copy(joint.quaternion);
      joint.quaternion.multiply(curl);
    }
    this.mesh.visible = true;
    const side = this.side, variant = p.prep?.variant ?? p.action?.variant;
    const gait = 0.064 * p.stride * Math.sin(p.walk) + 0.012 * Math.sin(p.t * 2.3);
    const sweep = smoothstep(phase, 0.21, 0.55) * 2 - 1;
    const pitch = T.MathUtils.clamp(p.pitch, -0.88, 0.92);
    const local = this.hand.getWorldQuaternion(this.rotation).invert().multiply(root);
    const q = this.mesh.quaternion;
    if (id === 'archer') {
      // In the aimed pose the rig already puts the wrist on the sight line.
      // Local X of that wrist points up and Y points along the view.
      q.copy(local).multiply(this.target.setFromEuler(this.pose.set(0.53, -0.94, -0.37 + gait, 'YXZ')));
      this.target.set(Math.SQRT1_2, Math.SQRT1_2, 0, 0);
      q.slerp(this.target, weight);
      return;
    }
    const aim = this.axis;
    if (id === 'mage') {
      aim.set(-0.27 + gait, 1, 0.2 + gait);
      this.target.setFromUnitVectors(up, aim.normalize());
      aim.set(-0.12, 0.52 - 0.47 * sweep + Math.sin(pitch), 0.77 + sweep * 0.35);
    } else if (id === 'assassin') {
      aim.set(side * 0.64, -0.59 + side * gait, 0.45);
      this.target.setFromUnitVectors(up, aim.normalize());
      aim.set(side * (0.36 - sweep * 0.67), -side * 0.23 + pitch * 0.6, 1);
    } else {
      aim.set(-0.62, -0.41 + gait, 0.73);
      this.target.setFromUnitVectors(up, aim.normalize());
      if (variant === 'heavy') {
        // A continuous arc avoids a fast flip through the centre of the sweep.
        const u = smoothstep(phase, 0.25, 0.51);
        aim.set(-Math.cos(Math.PI * u), 0.98 * (1 - u) ** 2 - 0.32 * u + pitch * 0.6,
          Math.sin(Math.PI * u) - 0.44 + 0.98 * u);
      } else {
        const arc = variant === 'follow' ? -sweep : sweep;
        aim.set(arc * 1.16, 0.16 - 0.65 * arc + pitch * 0.65, 0.91);
      }
    }
    q.setFromUnitVectors(up, aim.normalize()).slerp(this.target, 1 - weight).premultiply(local);
  }
}

export class HeroGear {
  private readonly material: T.Material;
  private readonly frame = new T.Quaternion();
  private readonly grips: Grip[] = [];
  private readonly point = new T.Vector3();
  private chord?: [T.Mesh, T.Mesh];
  private readonly delta = new T.Vector3();
  private readonly palm: number;
  private readonly drawHand?: T.Object3D;
  private current?: HeroClass;

  constructor(private readonly model: T.Object3D, portrait = false) {
    this.material = portrait ? new T.MeshStandardMaterial({ vertexColors: true, metalness: 0.21, roughness: 0.46 })
      : makeInkMaterial({ cloth: true });
    this.drawHand = model.getObjectByName('Fist_R');
    this.palm = this.drawHand?.getObjectByName('IndexFinger1_R')?.position.y ?? 0;
  }

  private equip(id: HeroClass): void {
    this.clear();
    this.current = id;
    let entry = cache.get(id);
    if (!entry) cache.set(id, entry = { geometry: heroGeometry(id), users: 0 });
    entry.users++;
    for (const suffix of hands[id]) {
      const hand = this.model.getObjectByName('Fist_' + suffix);
      const palm = hand?.getObjectByName('IndexFinger1_' + suffix)?.position.y;
      if (!hand || !palm || palm < 0) continue;
      const grip = new Grip(hand, suffix, palm, entry.geometry, this.material);
      if (id === 'assassin' && suffix === 'L') grip.mesh.scale.x *= -1;
      this.grips.push(grip);
      if (id === 'archer') {
        const thread = chordGeometry();
        this.chord = [new T.Mesh(thread, this.material), new T.Mesh(thread, this.material)];
        grip.mesh.add(...this.chord);
      }
    }
  }

  reset(): void {
    for (const grip of this.grips) grip.reset();
  }

  update(look: Look, p: PlayerPose): void {
    this.reset();
    if (p.held || p.dying >= 0 || p.swim || p.glide || p.flight?.blend || p.rest || p.rowing) return;
    const id = heroClass(look);
    if (this.current !== id) this.equip(id);
    const phase = p.hurt > 0 ? 0 : p.prep ? DRAW_PHASE * p.prep.fraction
      : p.action?.kind === 'attack' ? releasePhase(heroCombatKey(look), p.action.variant, p.action.t) : 0;
    const weight = smoothstep(phase, 0, (p.prep ?? p.action)?.variant === 'heavy' ? DRAW_PHASE : 0.23)
      * (1 - smoothstep(phase, 0.5, 0.8));
    (this.model.parent ?? this.model).getWorldQuaternion(this.frame);
    for (const grip of this.grips) grip.apply(id, this.frame, p, phase, weight);
    if (this.chord) {
      const draw = weight * (1 - smoothstep(phase, CONTACT_PHASE, 0.48));
      const v = this.point.set(-0.17, 0, 0);
      if (draw > 0 && this.drawHand) {
        this.drawHand.localToWorld(v.set(-0.055, 0.99, -0.246).multiplyScalar(this.palm));
        this.grips[0]!.mesh.worldToLocal(v);
        v.x = T.MathUtils.lerp(-0.17, v.x, draw);
        v.y *= draw;
        v.z *= draw;
      }
      for (const [i, strand] of this.chord.entries()) {
        this.delta.set(-0.17, i ? -0.61 : 0.61, 0).sub(v);
        strand.position.copy(v);
        strand.scale.y = this.delta.length();
        strand.quaternion.setFromUnitVectors(up, this.delta.normalize());
      }
    }
  }

  private clear(): void {
    if (!this.current) return;
    this.reset();
    for (const grip of this.grips) grip.mesh.removeFromParent();
    this.grips.length = 0;
    this.chord?.[0].geometry.dispose();
    this.chord = undefined;
    const entry = cache.get(this.current)!;
    if (--entry.users === 0) {
      entry.geometry.dispose();
      cache.delete(this.current);
    }
    this.current = undefined;
  }

  dispose(): void {
    this.clear();
    this.material.dispose();
  }
}
