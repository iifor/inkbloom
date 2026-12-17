import { MotionBlend } from '@/systems/figures/motion-blend';
import { duoFace } from '@/systems/figures/duo-face';
import { modelLoading } from '@/engine/render/model-loading';
import { attackClipPhase, strokeMotion } from '@/content/attack-motion';
import { AttackAim } from '@/systems/figures/attack-aim';
import { ROLE_ATTACKS, roleMove } from '@/content/role-combat';
import { inkCombatModel } from '@/content/player-model-roster';
import * as THREE from 'three';
import { NativeAttackTrail } from '@/systems/figures/native-attack-trail';
import { sharedGltfLoader, type GLTF } from '@/engine/render/gltf-loader';
import { clone } from 'three/examples/jsm/utils/SkeletonUtils.js';
import { useLocalSkinning } from '@/engine/render/local-skinning';
import { WILD_MODELS, type WildModelKey } from '@/content/wild-models';
import { color } from '@/content/palette';
import { ALWAYS_COLOR } from '@/engine/render/geometry-builder';
import { NO_SHADOW_LAYER } from '@/engine/render/ink-material';
import { characterAlbedoMaterial } from '@/engine/render/character-paint';
import { AnimationCadence } from '@/systems/figures/animation-cadence';
import { AttackFootwork } from '@/systems/figures/attack-footwork';
import { SwimRig, swimPoseY } from '@/systems/figures/player-swim';
import { fallenLift } from '@/systems/figures/sole-pose';
import { describeClips, JUMP_CLIP, matchClip, type NativeClipInfo } from '@/systems/figures/clip-labels';
import { ACCENT, modelInkCoat, SECOND_ACCENT } from './ink-coat';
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
  return !!inkCombatModel(key) || imported.has(key) || animalKeys.some((k) => k === key);
}
const templates = new Map<InkAnimalKey, GLTF>();
const pending = new Map<InkAnimalKey, Promise<GLTF | undefined>>();
const mouth = new THREE.Vector3(), pivot = new THREE.Vector3(), pitchAxis = new THREE.Vector3();
const parentRotation = new THREE.Quaternion(), pitchCorrection = new THREE.Quaternion();
const retryAt = new Map<InkAnimalKey, number>();
let nextAnimalSeed = 1;

export function animalModelUrl(key: InkAnimalKey): string {
  const avatar = inkCombatModel(key);
  const file = avatar && 'file' in avatar ? `inkbloom/${avatar.file}.glb`
    : avatar ? (key.includes('/') ? `quaternius/${key}.glb` : `kaykit/${key}.glb`)
    : countryKeys.has(key)
    ? `countryside/${key}.glb`
    : imported.has(key) ? `wild/${key}.glb` : `quaternius/ink-${key}.glb`;
  return `${import.meta.env.BASE_URL}models/${file}`;
}

/** `progress` follows the download only when this call starts it. */
export function preloadAnimal(
  key: InkAnimalKey,
  progress?: (event: ProgressEvent) => void,
): Promise<GLTF | undefined> {
  const source = templates.get(key);
  if (source) return Promise.resolve(source);
  if (typeof window === 'undefined') return Promise.resolve(undefined);
  const inFlight = pending.get(key);
  if (inFlight) return inFlight;
  if (performance.now() < (retryAt.get(key) ?? 0)) return Promise.resolve(undefined);
  const request = sharedGltfLoader
    .loadAsync(animalModelUrl(key), progress)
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
  private attackAim?: AttackAim;
  private viewAnchor?: { height: number; forward: number; frame: THREE.Vector4 };
  private readonly limbSamples: { mesh: THREE.Mesh; index: number }[] = [];
  private readonly limbPoint = new THREE.Vector3();
  private readonly limbAnchorRest = new THREE.Vector3();
  private readonly limbFrameRest = new THREE.Vector3();
  private readonly limbAnchorNow = new THREE.Vector3();
  private readonly bodyInverse = new THREE.Matrix4();
  /** Stable eye relative to the feet, measured once from the imported rest pose. */
  firstPersonAnchor() {
    if (this.viewAnchor) return this.viewAnchor;
    const head = new THREE.Box3(), body = new THREE.Box3(), limbs = new THREE.Box3();
    const point = new THREE.Vector3();
    const model = this.root.children[0]!;
    model.updateMatrixWorld(true);
    const inverse = this.root.matrixWorld.clone().invert();
    const visible: { mesh: THREE.Mesh; indices: number[] }[] = [];
    for (const { mesh } of this.surfaces) {
      const indices: number[] = [];
      const bones = mesh instanceof THREE.SkinnedMesh ? mesh.skeleton.bones : [];
      const joints = mesh.geometry.getAttribute('skinIndex');
      const weights = mesh.geometry.getAttribute('skinWeight');
      const onHead = bones.map(bone => {
        for (let b: THREE.Object3D | null = bone; b; b = b.parent)
          if (/head|eye|jaw|snout/i.test(b.name)) return true;
        return false;
      });
      // Several imports bind the entire face or shell to Body. Only draw
      // identified forelimbs and held equipment in the owner's camera.
      const isForelimb = (node: THREE.Object3D | null): boolean => {
        for (; node && node !== model; node = node.parent)
          if (/^arm[._ -]?[lr]$|upper.?arm|lower.?arm|forearm|hand|wrist|^fore[lr]|front(?:up|low)?leg|frontfoot|weapon|gun|staff|sword|club/i.test(node.name)) return true;
        return false;
      };
      const limbBones = bones.map(isForelimb);
      const attachment = isForelimb(mesh);
      const mask = new Float32Array(mesh.geometry.getAttribute('position').count);
      for (let i = 0; i < mask.length; i++) {
        mesh.getVertexPosition(i, point).applyMatrix4(mesh.matrixWorld).applyMatrix4(inverse);
        body.expandByPoint(point);
        let weight = 0;
        let limbWeight = 0;
        if (joints && weights) for (let k = 0; k < 4; k++) {
          const joint = joints.getComponent(i, k), influence = weights.getComponent(i, k);
          if (onHead[joint]) weight += influence;
          if (limbBones[joint]) limbWeight += influence;
        }
        mask[i] = attachment ? 1 : limbWeight;
        if (mask[i]! >= 0.65) {
          limbs.expandByPoint(point);
          indices.push(i);
        }
        if (weight > 0.45) head.expandByPoint(point);
      }
      if (indices.length) visible.push({ mesh, indices });
      mesh.geometry.setAttribute('aFirstPersonWeight', new THREE.BufferAttribute(mask, 1));
    }
    const face = head.isEmpty() ? body : head;
    // Size the view once from the rest pose so attacks never zoom the hands.
    const center = limbs.getCenter(new THREE.Vector3());
    // Track a fixed sample of the visible skin. This works for rigid hand-held
    // equipment and for rigs whose jump or attack moves the whole skeleton.
    const step = Math.max(1, Math.ceil(visible.reduce((n, part) => n + part.indices.length, 0) / 32));
    let next = 0;
    for (const { mesh, indices } of visible) {
      for (; next < indices.length; next += step) this.limbSamples.push({ mesh, index: indices[next]! });
      next -= indices.length;
    }
    this.measureLimbCenter(this.limbAnchorRest);
    const size = limbs.getSize(new THREE.Vector3());
    const extent = Math.max(size.x / 1.55, size.y / 0.68, size.z / 0.95, this.restHeight * 0.2);
    // Leave room for the sword hand at rest as well as the blade at full extension.
    if (this.key === 'rpg/Warrior') center.z -= extent * 0.24;
    this.limbFrameRest.copy(center);
    const hover = this.airborne ? 0.27 : 0;
    const scale = (1 - hover) / this.restHeight;
    this.viewAnchor = {
      frame: new THREE.Vector4(center.x, center.y, center.z, 1 / extent),
      height: hover + (THREE.MathUtils.lerp(face.min.y, face.max.y, 0.58) - this.floor) * scale,
      forward: Math.max(0, (head.isEmpty() ? face.max.z : THREE.MathUtils.lerp(face.min.z, face.max.z, 0.67)) * scale),
    };
    return this.viewAnchor;
  }
  private measureLimbCenter(target: THREE.Vector3): void {
    target.set(0, 0, 0);
    if (!this.limbSamples.length) return;
    this.root.parent?.updateWorldMatrix(true, false);
    this.root.updateMatrixWorld(true);
    this.bodyInverse.copy(this.root.matrixWorld).invert();
    for (const { mesh, index } of this.limbSamples) {
      mesh.getVertexPosition(index, this.limbPoint).applyMatrix4(mesh.matrixWorld).applyMatrix4(this.bodyInverse);
      target.add(this.limbPoint);
    }
    target.divideScalar(this.limbSamples.length);
  }

  attackSeconds(ranged: boolean): number | undefined {
    const key = ranged ? this.rangedClip : this.meleeClip;
    return key ? this.actionsByRaw.get(key)?.getClip().duration : undefined;
  }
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
  private swimRig?: SwimRig;
  private readonly idle: string;
  readonly root = new THREE.Group();
  private readonly cadence = new AnimationCadence(nextAnimalSeed++);
  private readonly mixer: THREE.AnimationMixer;
  private readonly face: ReturnType<typeof duoFace>;
  private readonly actions = new Map<string, THREE.AnimationAction>();
  private readonly actionsByRaw = new Map<string, THREE.AnimationAction>();
  private current?: THREE.AnimationAction;
  private trail?: NativeAttackTrail;
  get attackTrail(): NativeAttackTrail { return this.trail ??= new NativeAttackTrail(this.root); }
  private fadingFrom?: THREE.AnimationAction;
  private playerBlend?: MotionBlend;
  private transitionAt = 0;
  private worldActor?: number;
  private footwork?: AttackFootwork;
  private lastPoseTime?: number;
  private jumpStartedAt?: number;
  private shadowCast = true;
  private readonly chickHead?: THREE.Object3D;
  private chickHeadPitch = 0;
  private feedRig?: { neck: THREE.Object3D; head: THREE.Object3D; lip: THREE.Vector3 };
  private readonly animatedNeck = new THREE.Quaternion();
  private adjustedNeck = false;
  private readonly surfaces: {
    mesh: THREE.Mesh;
    material: THREE.Material;
    original?: Float32Array;
    /** The flash colour, or the accents last painted into a coat that has them. */
    painted?: string;
    accented?: boolean;
    paint: 'ink' | 'trim' | 'primary' | 'secondary' | 'eye';
    pigment: THREE.BufferAttribute;
  }[] = [];

  constructor(
    private readonly key: InkAnimalKey,
    gltf: Pick<GLTF, 'scene' | 'animations'>,
    private readonly material: THREE.Material,
    appearance?: {
      slots?: Readonly<Record<string, number>>;
      /** Swaps of baked pigments, for animals whose import lost their natural colour. */
      dyes?: ReadonlyMap<number, number>;
      /** Wear the ink coat of a monster instead of the model's own colours. */
      inked?: boolean;
    },
  ) {
    modelLoading.revision++;
    const model = clone(gltf.scene);
    if (key === 'cute/Chicken') this.chickHead = model.getObjectByName('Head');
    this.root.name = `ink-${key}`;
    this.root.add(model);
    this.root.userData.characterFigure = true;
    useLocalSkinning(model, this.root);
    this.mixer = new THREE.AnimationMixer(model);
    this.face = duoFace(model);
    for (const clip of gltf.animations) {
      const divider = countryKeys.has(key) ? '|' : '_';
      const action = this.mixer.clipAction(clip);
      this.actionsByRaw.set(clip.name, action);
      this.actions.set(clip.name.slice(clip.name.lastIndexOf(divider) + 1), action);
    }
    const rawNames = gltf.animations.map((c) => c.name);
    this.airborne = !inkCombatModel(key) && rawNames.some((n) => /fly|hover|float/i.test(n));
    this.idle =
      matchClip(rawNames, [/^idle$/i, /^idle/i, /^fly/i, /^hover/i]) ?? rawNames[0] ?? 'Idle';
    this.walkClip =
      matchClip(rawNames, [/^walk/i, /^crawl|slither/i, /^fly/i, /^run/i, /^jump/i]) ?? this.idle;
    this.runClip =
      matchClip(rawNames, [/^run|sprint|gallop|fast|charge/i, /^fly.*fast/i, /^fly/i, /^walk/i, /^jump/i]) ??
      this.walkClip;
    const role = inkCombatModel(key);
    this.meleeClip = role ? ROLE_ATTACKS[role.key].clip : matchClip(rawNames, [
      /melee_attack|dagger_attack|sword_attack|staff_attack/i, /^bite|punch|slash|claw|headbutt|sword/i,
      /^attack$/i,
      /^attack[_\s-]?1/i,
      /^attack/i,
      /^strike/i,
    ]);
    this.rangedClip =
      matchClip(rawNames, [/ranged_shoot|^spell|cast|magic|spit|shoot|throw|breath/i, /^attack[_\s-]?2|special/i]) ??
      this.meleeClip;
    this.jumpClip = matchClip(rawNames, [JUMP_CLIP]);
    this.hurtClip = matchClip(rawNames, [/^hit|hurt|damage|flinch|recievehit/i]);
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
    const bones = key.startsWith('skeleton/');
    const dyes = appearance?.inked && imported.has(key) && !bones ? modelInkCoat(gltf.scene) : appearance?.dyes;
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
      const pane = new Float32Array(count * 2);
      mesh.geometry.setAttribute('aPane', new THREE.BufferAttribute(pane, 2));
      mesh.frustumCulled = false;
      const low = slot.toLowerCase();
      const paint = key.startsWith('star-') && slot !== 'EyeWhite'
        // The star creatures name their body "Marker" and their pupils "Ink".
        ? slot === 'Marker' ? 'ink' : 'primary'
        : ['Yellow', 'Pink', 'LightGreen', 'Material.001', 'Marker'].includes(slot) ||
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
      const solid = appearance?.slots?.[slot];
      // A skeleton keeps its painted bones, but its eyes burn like every other monster's.
      const sockets = appearance?.inked && bones && /Eyes/.test(mesh.name);
      const original = baked
        ? Float32Array.from({ length: count }, (_, i) => {
            const value = baked.getX(i);
            return sockets ? ACCENT : dyes?.get(value) ?? value;
          })
        : solid !== undefined
          ? new Float32Array(count).fill(solid)
          : undefined;
      if (original) pigment.array.set(original);
      const accented = original?.some((value) => value < 0);
      // Read by makeInkAnimalMaterial only: these corners are luminous eyes.
      const lit = paint === 'primary' && (key.startsWith('star-') || key === 'spider');
      for (let i = 0; i < count; i++) if (original ? original[i] === ACCENT : lit) pane[2 * i + 1] = 1;
      // An ink coat is painted from the palette; the texture would cover it.
      mesh.material = appearance?.inked && (dyes || sockets) && baked ? material
        : characterAlbedoMaterial(mesh, material, imported.has(key) ? (appearance?.inked ? 'inked' : 'faded') : undefined);
      this.surfaces.push({ mesh, material: mesh.material, paint, pigment, original, accented });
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
    this.attackAim?.reset();
    if (p.localEyes && !this.viewAnchor) this.firstPersonAnchor();
    if (this.chickHeadPitch) this.peck(0);
    if (this.adjustedNeck && this.feedRig) {
      this.feedRig.neck.quaternion.copy(this.animatedNeck);
      this.adjustedNeck = false;
    }
    const rawDt = Math.max(0, Math.min(0.2, p.t - (this.lastPoseTime ?? p.t)));
    const firstFrame = this.lastPoseTime === undefined;
    this.lastPoseTime = p.t;
    if (this.worldActor !== p.worldActor) this.jumpStartedAt = undefined;
    if (p.nativeOnly && p.air && !p.flying) this.jumpStartedAt ??= p.t;
    else this.jumpStartedAt = undefined;
    let clip = this.idle;
    let phase = p.t / (p.nativeOnly ? this.actionsByRaw.get(clip)?.getClip().duration || 1 : this.airborne ? 0.45 : 2.5);
    let oneShot = false;
    if (p.clipName && this.actionsByRaw.has(p.clipName)) {
      clip = p.clipName;
      const dur = this.actionsByRaw.get(clip)?.getClip().duration ?? 1;
      phase = (p.t / Math.max(0.25, dur)) % 1;
    } else if (p.dying >= 0) {
      clip = this.deathClip ?? this.idle;
      phase = p.dying;
      oneShot = !!this.deathClip;
    } else if (p.swimming && this.actionsByRaw.has('Swim')) {
      clip = p.stride > 0.05 ? 'Swim' : 'TreadWater';
      phase = p.t / this.actionsByRaw.get(clip)!.getClip().duration;
    } else if (p.hurt > 0 && this.hurtClip) {
      clip = this.hurtClip;
      phase = 1 - Math.min(1, p.hurt);
      oneShot = true;
    } else if (p.attack >= 0) {
      const role = inkCombatModel(this.key);
      const chosen = role && (p.nativeOnly || p.variant) ? roleMove(role.key, p.variant)?.clip : p.rangedAttack ? this.rangedClip : this.meleeClip;
      clip = chosen ?? this.idle;
      phase = role ? attackClipPhase(role.key, p.attack, p.variant) : p.attack;
      oneShot = !!chosen;
    } else if (p.flying && this.actionsByRaw.has('Flying')) {
      clip = p.stride <= 0.05 && this.actionsByRaw.has('Hover') ? 'Hover' : 'Flying';
      phase = p.t / this.actionsByRaw.get(clip)!.getClip().duration;
    } else if (p.stride > 0.1 || p.air) {
      // Wild actors report a fraction of top speed. Player stride can exceed 1.
      const playerStride = p.nativeOnly && p.worldActor === undefined;
      const running = p.stride > (playerStride ? 1.15 : 0.8);
      clip = p.air && !p.flying && this.jumpClip ? this.jumpClip : running ? this.runClip : this.walkClip;
      oneShot = p.nativeOnly === true && clip === this.jumpClip && this.jumpStartedAt !== undefined;
      phase = p.nativeOnly ? (p.t - (oneShot ? this.jumpStartedAt! : 0)) / (this.actionsByRaw.get(clip)?.getClip().duration || 1)
        : this.airborne ? p.t / 0.45 : p.walk / (2 * Math.PI);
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
      const steps = p.groundSteps;
      const gait = steps?.moving && p.attack >= 0 && oneShot && p.hurt <= 0 && p.dying < 0 &&
        !p.air && !p.swimming && !p.flying && !p.rest && !p.clipName && !p.localEyes && inkCombatModel(this.key)
        ? this.actionsByRaw.get(this.walkClip) : undefined;
      if (action && gait && steps) {
        this.playerBlend?.clear();
        this.fadingFrom = undefined;
        this.footwork ??= new AttackFootwork(this.mixer);
        this.footwork.sample(action.getClip(), phase, gait.getClip(), steps);
        this.current = undefined;
      } else if (action) {
        this.footwork?.stop();
        const changed = action !== this.current;
        const reassigned = this.worldActor !== p.worldActor;
        const playerMotion = p.nativeOnly && p.worldActor === undefined && !p.clipName &&
          p.dying < 0 && p.hurt <= 0 && p.attack < 0 && inkCombatModel(this.key);
        if (playerMotion && !reassigned && !firstFrame) {
          this.playerBlend ??= new MotionBlend();
          if (changed) {
            this.fadingFrom?.stop();
            this.fadingFrom = undefined;
            this.playerBlend.start(this.current, action, p.swimming ? 0.22 : 0.14);
            this.current = action;
          }
          this.playerBlend.advance(rawDt, p.t);
        } else if (changed || reassigned) {
          if (this.playerBlend) {
            this.playerBlend.clear();
            this.mixer.stopAllAction();
            this.current = undefined;
            this.playerBlend = undefined;
          }
          this.fadingFrom?.stop();
          this.fadingFrom = undefined;
          const waterTransition = p.swimming || this.current?.getClip().name === 'Swim' ||
            this.current?.getClip().name === 'TreadWater';
          if (changed && !reassigned && (p.worldActor !== undefined || (waterTransition && p.dying < 0))) {
            this.fadingFrom = this.current;
            this.transitionAt = p.t;
          } else if (changed) this.current?.stop();
          action.setEffectiveWeight(1).play();
          this.current = action;
          this.worldActor = p.worldActor;
        }
        if (this.fadingFrom) {
          const duration = p.attack >= 0 || p.hurt > 0 ? 0.075 : 0.12;
          const t = THREE.MathUtils.clamp((p.t - this.transitionAt) / duration, 0, 1);
          const weight = t * t * (3 - 2 * t);
          this.fadingFrom.setEffectiveWeight(1 - weight);
          action.setEffectiveWeight(weight);
          if (t >= 1) { this.fadingFrom.stop(); this.fadingFrom = undefined; }
        }
        if (changed || stepDt > 0 || urgent) {
          const fraction = oneShot ? Math.min(0.99999, Math.max(0, phase)) : ((phase % 1) + 1) % 1;
          action.time = fraction * action.getClip().duration;
          this.mixer.update(0);
        }
      }
    }

    if (p.localEyes && this.limbSamples.length && this.viewAnchor) {
      this.measureLimbCenter(this.limbAnchorNow);
      this.limbAnchorNow.sub(this.limbAnchorRest).multiplyScalar(0.72).add(this.limbFrameRest);
      const frame = this.viewAnchor.frame;
      frame.set(this.limbAnchorNow.x, this.limbAnchorNow.y, this.limbAnchorNow.z, frame.w);
    }
    this.face?.(rawDt, clip);
    const hover = this.airborne ? height * 0.27 : 0;
    const fit = (height - hover) / this.restHeight;
    const squash = p.nativeOnly ? 1 : 1 - 0.94 * Math.max(0, p.dying);
    const hurtImpact = !p.nativeOnly && p.hurt > 0 ? Math.sin(p.hurt * Math.PI) : 0;
    const sy = squash * (1 - 0.22 * hurtImpact);
    const sxz = 1 + 0.18 * hurtImpact;
    const fall = p.clipName && p.clipName === this.deathClip ? Math.min(1, phase) : Math.max(0, p.dying);
    this.root.position.set(p.x, p.y + (hover * (1 - fall) - this.floor * fit) * sy, p.z);
    this.root.rotation.set(
      -(p.roll ?? 0),
      p.yaw + (countryKeys.has(this.key) ? 0 : this.key === 'wasp' ? Math.PI / 2 : Math.PI),
      p.nativeOnly ? 0 : 0.18 * p.hurt,
      'YXZ',
    );
    if (p.roll) {
      const radius = height * 0.45;
      this.root.position.y += radius * (1 - Math.cos(p.roll));
    }
    if (!p.nativeOnly && p.attack >= 0 && !p.clipName && !(p.rangedAttack ? this.rangedClip : this.meleeClip)) {
      this.root.rotateX(-0.45 * Math.sin(Math.PI * p.attack));
    }
    this.root.scale.set(fit * sxz, fit * sy, fit * sxz);
    if (p.nativeOnly && clip === this.deathClip && fall > 0.35 && distanceSquared < 32 ** 2) {
      this.root.position.y += fallenLift(this.root, p.y, fall);
    }
    if ((p.aimTarget || p.aimPitch !== undefined) && p.nativeOnly && !p.localEyes && !p.swimming &&
        p.attack >= 0 && p.hurt <= 0 && p.dying < 0 && !p.clipName) {
      const role = inkCombatModel(this.key);
      const move = role && roleMove(role.key, p.variant);
      if (role && move) {
        const aim = this.attackAim ??= new AttackAim(this.mixer.getRoot() as THREE.Object3D);
        const attackClip = this.actionsByRaw.get(clip)?.getClip();
        aim.apply(p.aimTarget ?? aim.alongView(p.x, p.y, p.z, p.yaw, p.aimPitch ?? 0),
          move.kind === 'ranged', p.aimDraw ?? p.attack, p.aimDraw !== undefined,
          attackClip, strokeMotion(role.key, p.variant).beat, this.current ? undefined : p.groundSteps?.turn);
        if (aim.releaseSocket) p.releaseSocket?.(aim.releaseSocket);
      }
    }
    const swimming = !!p.swimming || clip === 'Swim' || clip === 'TreadWater';
    if (swimming && !this.swimRig && inkCombatModel(this.key))
      this.swimRig = new SwimRig(this.mixer.getRoot() as THREE.Object3D);
    this.swimRig?.stow(swimming);
    if (p.swimming && p.dying < 0)
      this.swimRig?.align(this.root, swimPoseY(p.y, true), p.t, p.stride > 0.05, p.onStroke);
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
        const b = p.colors[1] ?? a;
        const painted = p.flash ? `${a}` : surface.accented ? `${a}/${b}` : '';
        if (surface.painted === painted) continue;
        surface.mesh.material = p.flash ? this.material : surface.material;
        if (p.flash) pigment.array.fill(a);
        else for (let i = 0; i < original.length; i++) {
          const value = original[i]!;
          pigment.array[i] = value === ACCENT ? a : value === SECOND_ACCENT ? b : value;
        }
        surface.painted = painted;
        pigment.needsUpdate = true;
        continue;
      }
      let index = INK;
      if (p.flash) index = a;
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
