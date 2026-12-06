import * as THREE from 'three';
import { sharedGltfLoader, type GLTF } from '@/engine/render/gltf-loader';
import { clone } from 'three/examples/jsm/utils/SkeletonUtils.js';
import { useLocalSkinning } from '@/engine/render/local-skinning';
import { WILD_MODELS, type WildModelKey } from '@/content/wild-models';
import { color } from '@/content/palette';
import { ALWAYS_COLOR } from '@/engine/render/geometry-builder';
import { NO_SHADOW_LAYER } from '@/engine/render/ink-material';
import { AnimationCadence } from '@/systems/figures/animation-cadence';
import { describeClips, matchClip, type NativeClipInfo } from '@/systems/figures/clip-labels';
import type { Pose } from './monster-figure';

const INK = color('ink');
const animalKeys = [
  'frog',
  'rat',
  'snake',
  'snake-angry',
  'spider',
  'wasp',
  'star-mote',
  'star-orb',
  'star-wing',
  'star-brute',
] as const;
const countryAnimals = ['Fox', 'Cow', 'Donkey', 'Horse'] as const;
type CountryAnimal = (typeof countryAnimals)[number];
const countryKeys = new Set<string>(countryAnimals);
export type InkAnimalKey = (typeof animalKeys)[number] | WildModelKey | CountryAnimal;
const imported = new Set<string>(WILD_MODELS.map((m) => m.key));
export function isInkAnimal(key: string): key is InkAnimalKey {
  return imported.has(key) || animalKeys.some((k) => k === key);
}
const templates = new Map<InkAnimalKey, GLTF>();
const pending = new Map<InkAnimalKey, Promise<GLTF | undefined>>();
const mouth = new THREE.Vector3(), pivot = new THREE.Vector3(), pitchAxis = new THREE.Vector3();
const parentRotation = new THREE.Quaternion(), pitchCorrection = new THREE.Quaternion();
const retryAt = new Map<InkAnimalKey, number>();
let nextAnimalSeed = 1;

export function preloadAnimal(key: InkAnimalKey): Promise<GLTF | undefined> {
  const source = templates.get(key);
  if (source) return Promise.resolve(source);
  if (typeof window === 'undefined') return Promise.resolve(undefined);
  const inFlight = pending.get(key);
  if (inFlight) return inFlight;
  if (performance.now() < (retryAt.get(key) ?? 0)) return Promise.resolve(undefined);
  const file = countryKeys.has(key)
    ? `countryside/${key}.glb`
    : imported.has(key)
      ? `wild/${key}.glb`
      : `quaternius/ink-${key}.glb`;
  const request = sharedGltfLoader
    .loadAsync(`${import.meta.env.BASE_URL}models/${file}`)
    .then(
      (gltf) => {
        templates.set(key, gltf);
        pending.delete(key);
        return gltf;
      },
      () => {
        pending.delete(key);
        retryAt.set(key, performance.now() + 15000);
        return undefined;
      },
    );
  pending.set(key, request);
  return request;
}

export function animalTemplate(key: InkAnimalKey): GLTF | undefined {
  const source = templates.get(key);
  if (!source) void preloadAnimal(key);
  return source;
}

/** Return the native GLB animation clips (with Chinese labels) available on a loaded ink model. */
export function animalClipList(key: InkAnimalKey): NativeClipInfo[] {
  const source = templates.get(key);
  return source ? describeClips(source.animations) : [];
}

export class InkAnimal {
  private readonly restHeight: number;
  private readonly floor: number;
  private readonly walkClip: string;
  private readonly runClip: string;
  private readonly meleeClip?: string;
  private readonly rangedClip?: string;
  private readonly jumpClip?: string;
  private readonly hurtClip?: string;
  private readonly deathClip?: string;
  private readonly airborne: boolean;
  private readonly idle: string;
  readonly root = new THREE.Group();
  private readonly cadence = new AnimationCadence(nextAnimalSeed++);
  private readonly mixer: THREE.AnimationMixer;
  private readonly actions = new Map<string, THREE.AnimationAction>();
  private readonly actionsByRaw = new Map<string, THREE.AnimationAction>();
  private current?: THREE.AnimationAction;
  private lastPoseTime?: number;
  private shadowCast = true;
  private readonly chickHead?: THREE.Object3D;
  private chickHeadPitch = 0;
  private feedRig?: { neck: THREE.Object3D; head: THREE.Object3D; lip: THREE.Vector3 };
  private readonly animatedNeck = new THREE.Quaternion();
  private adjustedNeck = false;
  private readonly surfaces: {
    mesh: THREE.Mesh;
    original?: Float32Array;
    flash?: number;
    paint: 'ink' | 'trim' | 'primary' | 'secondary' | 'eye';
    pigment: THREE.BufferAttribute;
  }[] = [];

  constructor(
    private readonly key: InkAnimalKey,
    gltf: Pick<GLTF, 'scene' | 'animations'>,
    material: THREE.Material,
    appearance?: { slots?: Readonly<Record<string, number>>; tint?: { from: number; to: number } },
  ) {
    const model = clone(gltf.scene);
    if (key === 'cute/Chicken') this.chickHead = model.getObjectByName('Head');
    this.root.name = `ink-${key}`;
    this.root.add(model);
    useLocalSkinning(model, this.root);
    this.mixer = new THREE.AnimationMixer(model);
    for (const clip of gltf.animations) {
      const divider = countryKeys.has(key) ? '|' : '_';
      const action = this.mixer.clipAction(clip);
      this.actionsByRaw.set(clip.name, action);
      this.actions.set(clip.name.slice(clip.name.lastIndexOf(divider) + 1), action);
    }
    const rawNames = gltf.animations.map((c) => c.name);
    this.airborne = rawNames.some((n) => /fly|hover|float/i.test(n));
    this.idle =
      matchClip(rawNames, [/^idle$/i, /^idle/i, /^fly/i, /^hover/i]) ?? rawNames[0] ?? 'Idle';
    this.walkClip =
      matchClip(rawNames, [/^walk/i, /^crawl|slither/i, /^fly/i, /^run/i, /^jump/i]) ?? this.idle;
    this.runClip =
      matchClip(rawNames, [/^run|sprint|gallop|fast|charge/i, /^fly.*fast/i, /^fly/i, /^walk/i, /^jump/i]) ??
      this.walkClip;
    this.meleeClip = matchClip(rawNames, [
      /^bite|punch|slash|claw|headbutt|sword/i,
      /^attack$/i,
      /^attack[_\s-]?1/i,
      /^attack/i,
      /^strike/i,
    ]);
    this.rangedClip =
      matchClip(rawNames, [/^spell|cast|magic|spit|shoot|throw|breath/i, /^attack[_\s-]?2|special/i]) ??
      this.meleeClip;
    this.jumpClip = matchClip(rawNames, [/^jump|hop|leap/i]);
    this.hurtClip = matchClip(rawNames, [/^hit|hurt|damage|flinch/i]);
    this.deathClip = matchClip(rawNames, [/^death|die/i]);
    this.current = this.actionsByRaw.get(this.idle) ?? this.actions.values().next().value;
    this.current?.play();
    this.mixer.update(0);
    model.updateMatrixWorld(true);
    const bounds = new THREE.Box3().setFromObject(model, true);
    this.floor = bounds.min.y;
    this.restHeight = bounds.max.y - bounds.min.y;
    // These imports have an offset root. Centre the rest pose on the collision body.
    if (this.airborne || key === 'star-brute' || imported.has(key) || countryKeys.has(key)) {
      const center = bounds.getCenter(new THREE.Vector3());
      model.position.x -= center.x;
      model.position.z -= center.z;
    }
    model.traverse((mesh) => {
      if (!(mesh instanceof THREE.Mesh)) return;
      const slot = mesh.material.name;
      if (countryKeys.has(key) && slot === 'Muzzle') {
        const head = model.getObjectByName('Head'), neck = model.getObjectByName('Neck1');
        if (head && neck) {
          model.updateMatrixWorld(true);
          const muzzle = new THREE.Box3().setFromObject(mesh, true);
          // The cow also uses this pigment on the tail. Sample only the nose end of the mesh.
          const tip = muzzle.max.z - (muzzle.max.z - muzzle.min.z) * 0.15;
          const point = new THREE.Vector3(), lip = new THREE.Vector3(0, Infinity, 0);
          for (let i = 0; i < mesh.geometry.getAttribute('position').count; i++) {
            mesh.localToWorld(mesh.getVertexPosition(i, point));
            if (point.z >= tip && point.y < lip.y) lip.copy(point);
          }
          this.feedRig = { head, neck, lip: head.worldToLocal(lip) };
        }
      }
      mesh.geometry = mesh.geometry.clone();
      const count = mesh.geometry.getAttribute('position').count;
      const pigment = new THREE.BufferAttribute(new Float32Array(count).fill(-1), 1);
      mesh.geometry.setAttribute('aColor', pigment);
      mesh.geometry.setAttribute(
        'aSurface',
        new THREE.BufferAttribute(new Float32Array(count).fill(countryKeys.has(key) ? -1 : ALWAYS_COLOR), 1),
      );
      mesh.geometry.setAttribute('aPane', new THREE.BufferAttribute(new Float32Array(count * 2), 2));
      mesh.material = material;
      mesh.frustumCulled = false;
      const low = slot.toLowerCase();
      const paint =
        ['Yellow', 'Pink', 'LightGreen', 'Material.001', 'Marker'].includes(slot) ||
        /glow|gem|crystal|orb|magic|energy|fire|flame|rune/.test(low)
          ? 'primary'
          : ['Red', 'LightBlue', 'Orange', 'Teeth'].includes(slot)
            ? 'secondary'
            : slot === 'EyeWhite' || /eye|pupil|iris/.test(low)
              ? 'eye'
              : /bone|skull|horn|claw|beak|wing|armor|armour|metal|steel|gold|crown|weapon|staff|sword|blade|hat|hood|cape|cloak|belt|trim|detail|belly|mane|tail|shell|spike|teeth|fang|cloth|robe|scarf/.test(
                    low,
                  )
                ? 'trim'
                : 'ink';
      const baked = mesh.geometry.getAttribute('_inkcolor');
      const tint = appearance?.tint,
        solid = appearance?.slots?.[slot];
      const original = baked
        ? Float32Array.from({ length: count }, (_, i) => {
            const value = baked.getX(i);
            return tint && value === tint.from ? tint.to : value;
          })
        : solid !== undefined
          ? new Float32Array(count).fill(solid)
          : undefined;
      if (original) pigment.array.set(original);
      this.surfaces.push({ mesh, paint, pigment, original });
    });
    if (this.surfaces.length > 1 && this.surfaces.every((s) => s.paint === 'ink')) {
      for (let i = 1; i < this.surfaces.length; i += 2) this.surfaces[i]!.paint = 'trim';
    }
  }

  peck(strength: number): void {
    if (!this.chickHead) return;
    const pitch = strength * 0.95;
    this.chickHead.rotateX(pitch - this.chickHeadPitch);
    this.chickHeadPitch = pitch;
  }

  setShadow(cast: boolean): void {
    if (this.shadowCast === cast) return;
    this.shadowCast = cast;
    const layer = cast ? 0 : NO_SHADOW_LAYER;
    for (const { mesh } of this.surfaces) mesh.layers.set(layer);
  }

  pose(p: Pose, height: number, foodY?: number, distanceSquared = 0): void {
    if (this.chickHeadPitch) this.peck(0);
    if (this.adjustedNeck && this.feedRig) {
      this.feedRig.neck.quaternion.copy(this.animatedNeck);
      this.adjustedNeck = false;
    }
    const rawDt = Math.max(0, Math.min(0.2, p.t - (this.lastPoseTime ?? p.t)));
    const firstFrame = this.lastPoseTime === undefined;
    this.lastPoseTime = p.t;
    let clip = this.idle;
    let phase = p.t / (this.airborne ? 0.45 : 2.5);
    let oneShot = false;
    if (p.clipName && this.actionsByRaw.has(p.clipName)) {
      clip = p.clipName;
      const dur = this.actionsByRaw.get(clip)?.getClip().duration ?? 1;
      phase = (p.t / Math.max(0.25, dur)) % 1;
    } else if (p.dying >= 0) {
      clip = this.deathClip ?? this.idle;
      phase = p.dying;
      oneShot = !!this.deathClip;
    } else if (p.hurt > 0 && this.hurtClip) {
      clip = this.hurtClip;
      phase = 1 - Math.min(1, p.hurt);
      oneShot = true;
    } else if (p.attack >= 0) {
      const chosen = p.rangedAttack ? this.rangedClip : this.meleeClip;
      clip = chosen ?? this.idle;
      phase = p.attack;
      oneShot = !!chosen;
    } else if (p.stride > 0.1 || p.air) {
      clip = p.air && this.jumpClip ? this.jumpClip : p.stride > 1.15 ? this.runClip : this.walkClip;
      phase = this.airborne ? p.t / 0.45 : p.walk / (2 * Math.PI);
    }
    const urgent = firstFrame || !!p.clipName || p.dying >= 0 || p.hurt > 0 || p.attack >= 0;
    const stepDt = this.cadence.step(rawDt, urgent ? 0 : distanceSquared);
    if (countryKeys.has(this.key)) {
      const gait =
        p.stride > 1.8
          ? 'Gallop'
          : p.stride > 0.1
            ? 'Walk'
              : this.key !== 'Fox' && (foodY !== undefined || p.t % 15 < 6)
              ? 'Eating'
              : 'Idle';
      const next = this.actions.get(gait)!;
      if (next !== this.current) {
        next.reset().fadeIn(0.28).play();
        this.current?.fadeOut(0.28);
        this.current = next;
      }
      next.timeScale =
        p.stride > 0.1 ? THREE.MathUtils.clamp(p.stride / (gait === 'Gallop' ? 3.5 : 0.95), 0.55, 1.5) : 0.85;
      if (stepDt > 0 || firstFrame) this.mixer.update(stepDt);
    } else {
      const action = this.actionsByRaw.get(clip) ?? this.actions.get(clip);
      if (action) {
        const changed = action !== this.current;
        if (changed) {
          this.current?.stop();
          action.play();
          this.current = action;
        }
        if (changed || stepDt > 0 || urgent) {
          const fraction = oneShot ? Math.min(0.99999, Math.max(0, phase)) : ((phase % 1) + 1) % 1;
          action.time = fraction * action.getClip().duration;
          this.mixer.update(0);
        }
      }
    }

    const hover = this.airborne ? height * 0.27 : 0;
    const fit = (height - hover) / this.restHeight;
    const squash = 1 - 0.94 * Math.max(0, p.dying);
    const hurtImpact = p.hurt > 0 ? Math.sin(p.hurt * Math.PI) : 0;
    const sy = squash * (1 - 0.22 * hurtImpact);
    const sxz = 1 + 0.18 * hurtImpact;
    this.root.position.set(p.x, p.y + (hover - this.floor * fit) * sy, p.z);
    this.root.rotation.set(
      -(p.roll ?? 0),
      p.yaw + (countryKeys.has(this.key) ? 0 : this.key === 'wasp' ? Math.PI / 2 : Math.PI),
      0.18 * p.hurt,
      'YXZ',
    );
    if (p.roll) {
      const radius = height * 0.45;
      this.root.position.y += radius * (1 - Math.cos(p.roll));
    }
    if (p.attack >= 0 && !p.clipName && !(p.rangedAttack ? this.rangedClip : this.meleeClip)) {
      this.root.rotateX(-0.45 * Math.sin(Math.PI * p.attack));
    }
    this.root.scale.set(fit * sxz, fit * sy, fit * sxz);
    if (foodY !== undefined && this.feedRig) {
      const { head, neck, lip } = this.feedRig;
      head.localToWorld(mouth.copy(lip));
      if (mouth.y < foodY) {
        neck.getWorldPosition(pivot);
        mouth.sub(pivot);
        const forward = mouth.x * Math.sin(p.yaw) + mouth.z * Math.cos(p.yaw);
        const radius = Math.hypot(forward, mouth.y);
        const angle = Math.asin(THREE.MathUtils.clamp((foodY - pivot.y) / Math.max(radius, 0.001), -1, 1))
          - Math.atan2(mouth.y, forward);
        neck.parent!.getWorldQuaternion(parentRotation);
        pitchAxis.set(Math.cos(p.yaw), 0, -Math.sin(p.yaw)).applyQuaternion(parentRotation.invert());
        this.animatedNeck.copy(neck.quaternion);
        neck.quaternion.premultiply(pitchCorrection.setFromAxisAngle(pitchAxis, -angle));
        this.adjustedNeck = true;
      }
    }
    this.root.visible = true;
    const a = p.colors[0] ?? color('green');
    for (const surface of this.surfaces) {
      const { paint, pigment, original } = surface;
      if (original) {
        const flash = p.flash ? a : undefined;
        if (surface.flash === flash) continue;
        if (flash === undefined) pigment.array.set(original);
        else pigment.array.fill(flash);
        surface.flash = flash;
        pigment.needsUpdate = true;
        continue;
      }
      let index = INK;
      if (p.flash) index = color('cream');
      else if (paint === 'primary') index = a;
      else if (paint === 'eye') index = color('cream');
      else if (paint === 'secondary') index = p.colors[1] ?? a;
      else if (paint === 'trim') index = color('charcoal');
      if (pigment.getX(0) === index) continue;
      pigment.array.fill(index);
      pigment.needsUpdate = true;
    }
  }

  dispose(): void {
    this.root.removeFromParent();
    this.mixer.stopAllAction();
    this.mixer.uncacheRoot(this.mixer.getRoot());
    for (const { mesh } of this.surfaces) {
      mesh.geometry.dispose();
      if (mesh instanceof THREE.SkinnedMesh) mesh.skeleton.dispose();
    }
  }
}
