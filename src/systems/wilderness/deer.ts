// Deer grazing at the woods' edge (world/wilderness/wildlife.ts says where each herd lives).
// They wander a little round their meadow with their heads down, look up when someone comes
// near, and when the player comes too close (or runs at them), an ink monster prowls up or a
// fight breaks out nearby, the whole herd bounds away and
// settles to graze wherever it stops. Scenery only: no colliders, nothing synced; each client
// sees its own deer. A herd is put out while the player is still well away from it, and taken
// in again once far behind, so none appear or vanish in plain sight.
import { perfCounter } from '@/game/perf-counters';
import * as THREE from 'three';
import { deerGeometry, POLL, WITHERS } from './deer-mesh';
import type { GameContext } from '@/game/types';
import { WATER_LEVEL } from '@/world/wilderness/generator';
import { type Herd, herdsNearSteps } from '@/world/wilderness/wildlife';
import { pathsOf } from '@/world/wilderness/paths';
import { nearestDanger, wildlifeDangers, type Danger } from './wildlife-danger';

/** Include close herds on initial load/teleport; never leave a populated meadow empty. */
const SHOW = 150;
const HIDE = 190;
/** A herd taken in comes back out no further than this from its own meadow. */
const ROAM = 60;
/** Closer than this they look up; closer than BOLT (RUN_BOLT for a running player or a monster) they flee. */
const WARY = 32;
const BOLT = 17;
const RUN_BOLT = 28;
/** Metres a second at a flat-out bound, and seconds it lasts. */
const FLEE_SPEED = 10;
const FLEE_TIME = 4;

interface Deer {
  readonly root: THREE.Group;
  readonly body: THREE.Mesh;
  readonly neck: THREE.Object3D;
  readonly head: THREE.Object3D;
  time: number;
  pace: number;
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
  const run = THREE.MathUtils.smoothstep(speed, 1, 6);
  const weight = Math.min(1, speed / 0.58);
  for (let i = 0; i < 4; i++) {
    const hind = i >= 2;
    const side = i % 2;
    const trot = side * Math.PI + (hind ? Math.PI / 2 : 0);
    // The forefeet catch the landing just before the lowest point, then
    // the hind feet push off. Stagger the two sides within each beat.
    const bound = (side ? 0.11 : -0.11) + (hind ? Math.PI - 0.64 : (side ? Math.PI : -Math.PI) + 0.64);
    const phase = d.stride + THREE.MathUtils.lerp(trot, bound, run);
    const swing = Math.cos(phase);
    // Speed the hoof backwards during contact, keeping the swing compact.
    const plant = Math.max(0, -swing) ** 6;
    const reach = weight * Math.sin(phase) * (0.19 + run * (0.24 + 0.24 * plant));
    const lift = weight * Math.max(0, swing) * (0.082 + 0.168 * run);
    const hip = hind ? 0.87 : 0.916;
    // A fairly straight foreleg supports the chest. The rear hock flexes
    // backward, keeping both hooves on the same plane on a sloping bank.
    const drop = hip - 0.04 - lift;
    const bend = (hind ? 1 : -1) * Math.acos(Math.min(1, Math.hypot(reach, drop) / 0.88));
    const angle = -Math.atan2(reach, drop) + bend;
    joint.position.set(side ? 0.128 : -0.128, hip, hind ? -0.392 : 0.374);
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
  private readonly coat: THREE.Material;
  private readonly looks = [deerGeometry(false), deerGeometry(true)];
  private readonly out = new Map<string, Out>();
  private readonly stopCounter = perfCounter('deer', () => {
    let n = 0;
    for (const o of this.out.values()) n += o.deer.length;
    return n;
  });
  /** Where herds taken in were last grazing, so they come back out there. */
  private readonly spots = new Map<string, { x: number; z: number }>();
  private checkT = 0;
  private survey: { x: number; z: number; steps: Generator<void, void> } | null = null;

  constructor(
    private readonly ctx: GameContext,
    private readonly root: THREE.Object3D,
    material: THREE.Material,
  ) {
    // Reuse the scene's light, distance and terrain uniforms for the whole herd.
    this.coat = material instanceof THREE.ShaderMaterial
      ? new THREE.ShaderMaterial({
          vertexShader: material.vertexShader, fragmentShader: material.fragmentShader,
          defines: { ...material.defines, PROP_ALBEDO: '' }, uniforms: material.uniforms,
          side: material.side,
        })
      : material;
    this.ownsCoat = this.coat !== material;
  }

  private readonly ownsCoat: boolean;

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
    if (!this.out.size) return;
    const dangers = wildlifeDangers(this.ctx);
    for (const o of this.out.values()) this.move(o, dt, dangers);
  }

  private *discover(x: number, z: number): Generator<void, void> {
    const w = this.ctx.wilderness;
    for (const herd of yield* herdsNearSteps(w, x, z, SHOW + ROAM)) {
      if (this.out.has(herd.id)) continue;
      // A herd is judged by where it last grazed, including after being chased.
      const at = this.spots.get(herd.id) ?? herd;
      const nearby = () =>
        Math.hypot(at.x - this.ctx.player.position.x, at.z - this.ctx.player.position.z) <= SHOW;
      if (!nearby() || this.out.size >= 3) continue;
      yield* pathsOf(w).prepareGround(at.x - 16, at.z - 16, at.x + 16, at.z + 16);
      if (nearby() && this.out.size < 3) this.put(herd, at);
      yield;
    }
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
      const body = new THREE.Mesh(look.body, this.coat);
      const neck = new THREE.Mesh(look.neck, this.coat);
      const head = new THREE.Mesh(look.head, this.coat);
      neck.position.copy(WITHERS);
      head.position.copy(POLL);
      neck.add(head);
      const upper = new THREE.InstancedMesh(look.upper, this.coat, 4);
      const lower = new THREE.InstancedMesh(look.lower, this.coat, 4);
      for (const limbs of [upper, lower]) {
        limbs.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
        limbs.boundingSphere = new THREE.Sphere(new THREE.Vector3(0, 0.5, 0), 1.2);
      }
      root.add(body, neck, upper, lower);
      // fawns and hinds a little smaller than the stag
      root.scale.setScalar(look === this.looks[1] ? 1.02 + 0.06 * r(1) : 0.8 + 0.19 * r(1));
      this.root.add(root);
      deer.push({
        root, body, neck, head,
        time: 8 * r(7),
        pace: 0,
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

  private move(o: Out, dt: number, dangers: readonly Danger[]): void {
    const w = this.ctx.wilderness;
    let startle: Danger | undefined;
    for (const d of o.deer) {
      startle = dangers.find(k => Math.hypot(d.x - k.x, d.z - k.z) < (k.fierce ? RUN_BOLT : BOLT));
      if (startle) break;
    }
    // one bolts, they all bolt, away from whatever startled them
    if (startle && o.deer.every((d) => d.flee <= 0.5))
      for (const d of o.deer) {
        d.flee = FLEE_TIME * (0.85 + 0.3 * Math.random());
        d.away = Math.atan2(d.z - startle.z, d.x - startle.x) + (Math.random() - 0.5) * 0.6;
      }
    let sx = 0;
    let sz = 0;
    let watched: ReturnType<typeof nearestDanger>;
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
      } else if ((watched = nearestDanger(dangers, d.x, d.z, WARY))) {
        // heads up, watching
        face = Math.atan2(watched.danger.z - d.z, watched.danger.x - d.x);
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
      d.time += dt;
      d.bow = THREE.MathUtils.damp(d.bow, bowTo, d.flee > 0 ? 6.5 : 2.9, dt);
      d.pace = THREE.MathUtils.damp(d.pace, speed, 14, dt);
      // a bounding gait: up off all four, a stretch, down again
      const run = THREE.MathUtils.smoothstep(d.pace, 1, 6);
      d.stride += dt * THREE.MathUtils.lerp(d.pace * 5.2, 7 + d.pace * 0.6, run);
      poseLegs(d, d.pace);
      const hop = run * (1 - Math.cos(d.stride)) * 0.115;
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
      const boundPitch = -run * Math.sin(d.stride) * 0.083;
      d.root.rotation.set(pitch + boundPitch, Math.PI / 2 - d.yaw, roll, 'YXZ');
      const breath = Math.sin(d.time * 2.14);
      const bob = run * Math.sin(d.stride - 0.54);
      d.body.scale.y = 1 + 0.005 * breath;
      const graze = d.bow * (1 - run);
      d.neck.rotation.x = 1.974 * graze + 0.014 * breath + run * 0.24 + 0.072 * bob;
      // Rotate the poll back as the neck lowers. The muzzle grazes the
      // meadow while the crown stays above the eyes.
      d.head.rotation.set(
        -1.075 * graze + 0.023 * Math.sin(d.time * 4.1) - run * 0.16 - 0.095 * bob,
        (1 - run) * (0.12 * Math.sin(d.time * 1.4) + 0.048 * Math.sin(d.time * 2.4)),
        0.035 * Math.sin(d.time * 1.85),
        'YXZ',
      );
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
    this.stopCounter();
    this.survey?.steps.return();
    this.survey = null;
    for (const o of this.out.values()) for (const d of o.deer) removeDeer(d);
    this.out.clear();
    if (this.ownsCoat) this.coat.dispose();
    for (const l of this.looks) {
      l.body.dispose();
      l.head.dispose();
      l.neck.dispose();
      l.upper.dispose();
      l.lower.dispose();
    }
  }
}
