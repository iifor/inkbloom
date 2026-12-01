// Deer grazing at the woods' edge (world/wilderness/wildlife.ts says where each herd lives).
// They wander a little round their meadow with their heads down, look up when someone comes
// near, and when the player comes too close (or runs at them) the whole herd bounds away and
// settles to graze wherever it stops. Scenery only: no colliders, nothing synced; each client
// sees its own deer. A herd is put out while the player is still well away from it, and taken
// in again once far behind, so none appear or vanish in plain sight.
import * as THREE from 'three';
import { color } from '@/content/palette';
import { GeometryBuilder } from '@/engine/render/geometry-builder';
import type { GameContext } from '@/game/types';
import { TUNING } from '@/content/tuning';
import { WATER_LEVEL } from '@/world/wilderness/generator';
import { chunkSaturation } from '@/world/wilderness/wild-monsters';
import { type Herd, herdsNearSteps } from '@/world/wilderness/wildlife';
import { pathsOf } from '@/world/wilderness/paths';

/** Include close herds on initial load/teleport; never leave a populated meadow empty. */
const SHOW = 150;
const HIDE = 190;
/** A herd taken in comes back out no further than this from its own meadow. */
const ROAM = 60;
/** Closer than this they look up; closer than BOLT (or RUN_BOLT at a run) they flee. */
const WARY = 32;
const BOLT = 17;
const RUN_BOLT = 28;
/** Metres a second at a flat-out bound, and seconds it lasts. */
const FLEE_SPEED = 10;
const FLEE_TIME = 4;

/** Where the head and neck hinge on the body (local, deer facing +z). */
const SHOULDER = new THREE.Vector3(0, 0.92, 0.42);

/** Body and legs; and the neck and head, built round the shoulder so they can bow to graze. */
function deerGeometry(stag: boolean) {
  const brown = color('brown');
  const cream = color('cream');
  const ball = new THREE.SphereGeometry(1, 10, 7);
  const leg = new THREE.CylinderGeometry(1, 0.7, 1, 6);
  const cone = new THREE.ConeGeometry(1, 1, 5);
  const m = new THREE.Matrix4();
  const at = (x: number, y: number, z: number, sx: number, sy: number, sz: number, rx = 0): THREE.Matrix4 =>
    m.compose(
      new THREE.Vector3(x, y, z),
      new THREE.Quaternion().setFromEuler(new THREE.Euler(rx, 0, 0)),
      new THREE.Vector3(sx, sy, sz),
    );
  const b = new GeometryBuilder();
  b.meshSmooth(ball, at(0, 1.0, 0, 0.25, 0.28, 0.62), brown);
  b.meshSmooth(ball, at(0, 0.86, 0.04, 0.2, 0.15, 0.48), cream);
  // the white rump and a short tail
  b.meshSmooth(ball, at(0, 1.04, -0.56, 0.16, 0.17, 0.08), cream);
  b.meshSmooth(cone, at(0, 1.12, -0.62, 0.05, 0.14, 0.05, -2.3), brown);
  const upper = new GeometryBuilder();
  upper.meshSmooth(leg, at(0, -0.22, 0, 0.062, 0.46, 0.065), brown);
  const lower = new GeometryBuilder();
  lower.meshSmooth(leg, at(0, -0.21, 0, 0.033, 0.42, 0.034), brown);
  lower.meshSmooth(ball, at(0, -0.44, 0.018, 0.042, 0.04, 0.065), color('charcoal'));
  const h = new GeometryBuilder();
  // neck up and forward from the shoulder, the head at its end (relative to the shoulder)
  h.meshSmooth(leg, at(0, 0.31, 0.24, 0.095, 0.86, 0.1, 0.66), brown);
  h.meshSmooth(ball, at(0, 0.63, 0.50, 0.1, 0.11, 0.2, 0.35), brown);
  h.meshSmooth(ball, at(0, 0.58, 0.66, 0.055, 0.05, 0.06), color('charcoal'));
  for (const side of [-1, 1]) {
    h.meshSmooth(cone, at(side * 0.08, 0.76, 0.40, 0.035, 0.12, 0.02, -0.4), brown);
    if (stag) {
      // a small pair of branching antlers
      h.meshSmooth(leg, at(side * 0.05, 0.86, 0.44, 0.015, 0.28, 0.015, -0.25), color('bark'));
      h.meshSmooth(leg, at(side * 0.07, 0.92, 0.53, 0.012, 0.14, 0.012, 0.6), color('bark'));
    }
  }
  ball.dispose();
  leg.dispose();
  cone.dispose();
  return { body: b.build(), head: h.build(), upper: upper.build(), lower: lower.build() };
}

interface Deer {
  readonly root: THREE.Group;
  readonly neck: THREE.Object3D;
  readonly upper: THREE.InstancedMesh;
  readonly lower: THREE.InstancedMesh;
  x: number;
  z: number;
  yaw: number;
  /** Where it means to walk to while grazing, and when it next picks somewhere. */
  tx: number;
  tz: number;
  next: number;
  /** 0 head up .. 1 nose in the grass. */
  bow: number;
  /** Seconds left of a bolt (0: not fleeing), its heading, and the bound's phase. */
  flee: number;
  away: number;
  stride: number;
  slopeX: number;
  slopeZ: number;
  sampledX: number;
  sampledZ: number;
}

const joint = new THREE.Object3D();
function poseLegs(d: Deer, speed: number): void {
  const running = speed > 3;
  for (let i = 0; i < 4; i++) {
    const hind = i >= 2;
    const side = i % 2;
    const phase = d.stride + (running
      ? side * 0.35 + (hind ? Math.PI : 0)
      : side * Math.PI + (hind ? Math.PI / 2 : 0));
    const reach = speed ? Math.sin(phase) * (running ? 0.43 : 0.19) : 0;
    const lift = speed ? Math.max(0, Math.cos(phase)) * (running ? 0.22 : 0.08) : 0;
    const drop = 0.80 - lift;
    // Equal-length segments meet at the knee (foreleg) or hock (hind leg).
    const bend = (hind ? 1 : -1) * Math.acos(Math.min(1, Math.hypot(reach, drop) / 0.88));
    const angle = -Math.atan2(reach, drop) + bend;
    joint.position.set(side ? 0.14 : -0.14, 0.84, hind ? -0.36 : 0.36);
    joint.rotation.x = angle;
    joint.updateMatrix();
    d.upper.setMatrixAt(i, joint.matrix);
    joint.position.y -= 0.44 * Math.cos(angle);
    joint.position.z -= 0.44 * Math.sin(angle);
    joint.rotation.x -= 2 * bend;
    joint.updateMatrix();
    d.lower.setMatrixAt(i, joint.matrix);
  }
  d.upper.instanceMatrix.needsUpdate = d.lower.instanceMatrix.needsUpdate = true;
}

function removeDeer(d: Deer): void {
  d.root.removeFromParent();
  d.upper.dispose();
  d.lower.dispose();
}

interface Out {
  readonly herd: Herd;
  readonly deer: Deer[];
  /** Where the herd grazes now: home at first, wherever it last stopped running after. */
  ax: number;
  az: number;
}

// Space for the torso and lowered head, including the larger stags.
const herdSpacing = 1.7;
function closeDeer(herd: Deer[], x: number, z: number, self?: Deer) {
  return herd.find(other => other !== self && (other.x - x) ** 2 + (other.z - z) ** 2 < herdSpacing ** 2);
}

export class WildDeer {
  private readonly looks = [deerGeometry(false), deerGeometry(true)];
  private readonly out = new Map<string, Out>();
  /** Where herds taken in were last grazing, so they come back out there. */
  private readonly spots = new Map<string, { x: number; z: number }>();
  private checkT = 0;
  private survey: { x: number; z: number; steps: Generator<void, void> } | null = null;

  constructor(
    private readonly ctx: GameContext,
    private readonly root: THREE.Object3D,
    private readonly material: THREE.Material,
  ) {}

  update(dt: number): void {
    const { player } = this.ctx;
    const p = player.position;
    if (this.survey && Math.hypot(p.x - this.survey.x, p.z - this.survey.z) > SHOW) {
      this.survey.steps.return();
      this.survey = null;
      this.checkT = 0;
    }
    this.checkT -= dt;
    if (this.checkT <= 0) {
      this.checkT = 1;
      this.survey ??= { x: p.x, z: p.z, steps: this.discover(p.x, p.z) };
      for (const [id, o] of this.out)
        if (Math.hypot(o.ax - p.x, o.az - p.z) > HIDE) {
          for (const d of o.deer) removeDeer(d);
          this.out.delete(id);
          // however far it was chased, it drifts back toward its own meadow
          const dx = o.ax - o.herd.x;
          const dz = o.az - o.herd.z;
          const k = Math.min(1, ROAM / (Math.hypot(dx, dz) || 1));
          this.spots.set(id, { x: o.herd.x + dx * k, z: o.herd.z + dz * k });
        }
      for (const [id, s] of this.spots) if (Math.hypot(s.x - p.x, s.z - p.z) > 1000) this.spots.delete(id);
    }
    const until = performance.now() + 1;
    while (this.survey) {
      if (this.survey.steps.next().done) this.survey = null;
      if (performance.now() >= until) break;
    }
    const running = player.speed > 5;
    for (const o of this.out.values()) this.move(o, dt, p, running);
  }

  private *discover(x: number, z: number): Generator<void, void> {
    const w = this.ctx.wilderness;
    for (const herd of yield* herdsNearSteps(w, x, z, SHOW + ROAM)) {
      if (this.out.has(herd.id)) continue;
      // A herd is judged by where it last grazed, including after being chased.
      const at = this.spots.get(herd.id) ?? herd;
      const nearby = () =>
        Math.hypot(at.x - this.ctx.player.position.x, at.z - this.ctx.player.position.z) <= SHOW;
      if (!nearby() || !this.coloured(at) || this.out.size >= 3) continue;
      yield* pathsOf(w).prepareGround(at.x - 16, at.z - 16, at.x + 16, at.z + 16);
      if (nearby() && this.coloured(at) && this.out.size < 3) this.put(herd, at);
      yield;
    }
  }

  /** Deer keep to land with its colour: grey land is the monsters'. */
  private coloured(at: { x: number; z: number }): boolean {
    const size = TUNING.world.chunkSize;
    const sat = chunkSaturation(this.ctx.wilderness, Math.floor(at.x / size), Math.floor(at.z / size), (c) =>
      this.ctx.cities.progress(c),
    );
    return sat >= TUNING.combat.wild.greyBelow;
  }

  private dryGround(x: number, z: number): boolean {
    const w = this.ctx.wilderness;
    return w.heightAt(x, z) >= WATER_LEVEL + 0.3 && !w.townAt(x, z, 3);
  }

  private supportedStance(x: number, z: number, floor: number): boolean {
    // Leave room for the hooves as the animal turns between terrain samples.
    const w = this.ctx.wilderness;
    const supports = (y: number) => y >= WATER_LEVEL + 0.15 && Math.abs(y - floor) <= 0.85;
    return supports(w.heightAt(x - 1, z)) && supports(w.heightAt(x + 1, z)) &&
      supports(w.heightAt(x, z - 1)) && supports(w.heightAt(x, z + 1));
  }

  private put(herd: Herd, at: { x: number; z: number }): void {
    const deer: Deer[] = [];
    for (let i = 0; i < herd.count; i++) {
      const r = (k: number): number => {
        const v = Math.sin(herd.seed * 0.0001 + i * 12.9898 + k * 78.233) * 43758.5453;
        return v - Math.floor(v);
      };
      const d = 2 + r(3) * 7;
      let x = at.x, z = at.z;
      let placed = false;
      for (let attempt = 0; attempt < 8; attempt++) {
        const a = r(2) * Math.PI * 2 + attempt * Math.PI / 4;
        x = at.x + Math.cos(a) * d;
        z = at.z + Math.sin(a) * d;
        if (!closeDeer(deer, x, z) && this.dryGround(x, z) &&
          this.supportedStance(x, z, this.ctx.wilderness.heightAt(x, z))) {
          placed = true;
          break;
        }
      }
      if (!placed) continue;
      const look = this.looks[i === 0 && r(0) < 0.6 ? 1 : 0]!;
      const root = new THREE.Group();
      root.name = `deer:${herd.id}:${i}`;
      const body = new THREE.Mesh(look.body, this.material);
      const neck = new THREE.Group();
      neck.position.copy(SHOULDER);
      neck.add(new THREE.Mesh(look.head, this.material));
      const upper = new THREE.InstancedMesh(look.upper, this.material, 4);
      const lower = new THREE.InstancedMesh(look.lower, this.material, 4);
      for (const limbs of [upper, lower]) {
        limbs.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
        limbs.boundingSphere = new THREE.Sphere(new THREE.Vector3(0, 0.5, 0), 1.2);
      }
      root.add(body, neck, upper, lower);
      // fawns and hinds a little smaller than the stag
      root.scale.setScalar(0.8 + 0.25 * r(1));
      this.root.add(root);
      deer.push({
        root,
        neck,
        upper,
        lower,
        x,
        z,
        yaw: r(4) * Math.PI * 2,
        tx: x,
        tz: z,
        next: r(5) * 6,
        bow: 1,
        flee: 0,
        away: 0,
        stride: r(6) * 6,
        slopeX: 0,
        slopeZ: 0,
        sampledX: Infinity,
        sampledZ: Infinity,
      });
    }
    if (deer.length) this.out.set(herd.id, { herd, deer, ax: at.x, az: at.z });
    else this.spots.delete(herd.id);
  }

  private move(o: Out, dt: number, p: THREE.Vector3, running: boolean): void {
    const w = this.ctx.wilderness;
    const close = Math.min(...o.deer.map((d) => Math.hypot(d.x - p.x, d.z - p.z)));
    // one bolts, they all bolt, away from the player
    if (close < (running ? RUN_BOLT : BOLT) && o.deer.every((d) => d.flee <= 0.5))
      for (const d of o.deer) {
        d.flee = FLEE_TIME * (0.85 + 0.3 * Math.random());
        d.away = Math.atan2(d.z - p.z, d.x - p.x) + (Math.random() - 0.5) * 0.6;
      }
    let sx = 0;
    let sz = 0;
    for (const d of o.deer) {
      let speed = 0;
      let face = d.yaw;
      let bowTo = 0;
      if (d.flee > 0) {
        d.flee -= dt;
        speed = FLEE_SPEED * Math.min(1, d.flee / 1.2 + 0.25);
        // veer off water and town walls rather than run into them
        const open = (a: number): boolean => {
          const x = d.x + Math.cos(a) * 6;
          const z = d.z + Math.sin(a) * 6;
          return this.dryGround(x, z);
        };
        if (!open(d.away)) d.away += open(d.away + 0.8) ? 0.8 : open(d.away - 0.8) ? -0.8 : Math.PI;
        face = d.away;
        if (d.flee <= 0) {
          d.tx = d.x;
          d.tz = d.z;
          d.next = 3 + Math.random() * 4;
        }
      } else if (Math.hypot(d.x - p.x, d.z - p.z) < WARY) {
        // heads up, watching
        face = Math.atan2(p.z - d.z, p.x - d.x);
      } else {
        d.next -= dt;
        if (d.next <= 0) {
          const a = Math.random() * Math.PI * 2;
          const r = Math.random() * 8;
          d.tx = o.ax + Math.cos(a) * r;
          d.tz = o.az + Math.sin(a) * r;
          d.next = 5 + Math.random() * 9;
        }
        const to = Math.hypot(d.tx - d.x, d.tz - d.z);
        if (to > 0.4 && w.heightAt(d.tx, d.tz) > WATER_LEVEL + 0.2) {
          speed = 0.6;
          face = Math.atan2(d.tz - d.z, d.tx - d.x);
        }
        // mostly nose down, now and then a look round
        bowTo = Math.sin(d.next * 0.9 + d.stride) > -0.6 ? 1 : 0.1;
      }
      if (speed > 0) {
        const dx = Math.cos(face), dz = Math.sin(face);
        const neighbour = closeDeer(o.deer, d.x + dx * herdSpacing, d.z + dz * herdSpacing, d);
        if (neighbour) {
          const side = dx * (neighbour.z - d.z) - dz * (neighbour.x - d.x);
          face += side >= 0 ? -Math.PI / 3 : Math.PI / 3;
        }
      }
      // turn toward where it is headed, quickly when running
      let turn = face - d.yaw;
      turn = Math.atan2(Math.sin(turn), Math.cos(turn));
      d.yaw += turn * Math.min(1, dt * (d.flee > 0 ? 8 : 2.5));
      const ground = w.heightAt(d.x, d.z);
      let floor = ground;
      if (speed > 0) {
        const step = speed * dt;
        const x = d.x + Math.cos(d.yaw) * step;
        const z = d.z + Math.sin(d.yaw) * step;
        const nextFloor = w.heightAt(x, z);
        if (nextFloor >= WATER_LEVEL + 0.3 && Math.abs(nextFloor - ground) <= step * 0.85
          && !closeDeer(o.deer, x, z, d) && !w.townAt(x, z, 3) && (Math.hypot(x - d.sampledX, z - d.sampledZ) < 0.35 ||
            this.supportedStance(x, z, nextFloor))) {
          d.x = x;
          d.z = z;
          floor = nextFloor;
        } else {
          speed = 0;
          if (d.flee > 0) d.away = d.yaw + Math.PI / 2;
          else d.next = 0;
        }
      }
      d.bow += (bowTo - d.bow) * Math.min(1, dt * 2.5);
      // a bounding gait: up off all four, a stretch, down again
      d.stride += dt * (speed > 3 ? 7 + speed * 0.6 : speed * 5.2);
      poseLegs(d, speed);
      const hop = speed > 3 ? (1 - Math.cos(d.stride)) * 0.14 : 0;
      d.root.position.set(d.x, floor + hop, d.z);
      // Measure the ground across the stance. Turning on the spot reuses the same gradient.
      if (Math.hypot(d.x - d.sampledX, d.z - d.sampledZ) >= 0.35) {
        d.slopeX = w.heightAt(d.x + 0.5, d.z) - w.heightAt(d.x - 0.5, d.z);
        d.slopeZ = w.heightAt(d.x, d.z + 0.5) - w.heightAt(d.x, d.z - 0.5);
        d.sampledX = d.x;
        d.sampledZ = d.z;
      }
      const cos = Math.cos(d.yaw), sin = Math.sin(d.yaw);
      const forwardSlope = d.slopeX * cos + d.slopeZ * sin;
      const sideSlope = d.slopeX * sin - d.slopeZ * cos;
      const pitch = -Math.atan(THREE.MathUtils.clamp(forwardSlope, -0.85, 0.85));
      const roll = Math.atan(THREE.MathUtils.clamp(sideSlope, -0.85, 0.85) * Math.cos(pitch));
      const boundPitch = speed > 3 ? Math.sin(d.stride) * 0.10 : 0;
      d.root.rotation.set(pitch + boundPitch, Math.PI / 2 - d.yaw, roll, 'YXZ');
      d.neck.rotation.x = d.bow * 2.10 - (speed > 3 ? 0.3 : 0);
      sx += d.x;
      sz += d.z;
    }
    // they graze where they end up
    if (o.deer.every((d) => d.flee <= 0)) {
      o.ax = sx / o.deer.length;
      o.az = sz / o.deer.length;
    }
  }

  dispose(): void {
    this.survey?.steps.return();
    this.survey = null;
    for (const o of this.out.values()) for (const d of o.deer) removeDeer(d);
    this.out.clear();
    for (const l of this.looks) {
      l.body.dispose();
      l.head.dispose();
      l.upper.dispose();
      l.lower.dispose();
    }
  }
}
