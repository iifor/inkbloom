import { TUNING } from '@/content/tuning';
import { modelLoading } from '@/engine/render/model-loading';
import * as THREE from 'three';
import { MotionBlend } from './motion-blend';
import { DuoLegs } from './duo-legs';
import { DuoRest, seatPhase } from './duo-rest';
import { sharedGltfLoader, type GLTF } from '@/engine/render/gltf-loader';
import { clone } from 'three/examples/jsm/utils/SkeletonUtils.js';
import { makeInkMaterial, NO_SHADOW_LAYER } from '@/engine/render/ink-material';
import { useLocalSkinning } from '@/engine/render/local-skinning';
import {
  characterAlbedoMaterial,
  characterMaterial,
  cloneCharacterGeometry,
  enableCharacterPaint,
} from '@/engine/render/character-paint';
import type { Occupation, ResidentMotion } from '@/world/city/resident-routine';
import { color } from '@/content/palette';
import type { NpcFighter } from '@/systems/combat/npc-combat';
import { npcTargetPoint } from '@/systems/combat/npc-projectiles';
import { CONTACT_PHASE } from '@/content/attack-motion';
import { NPC_SWINGS } from '@/content/npc-jobs';
import { kaykitDyeRole, residentDyes } from './resident-dyes';
import { classifySkinnedZones } from './garment-zones';
import { SoleSupport } from './sole-support';
import type { PlayerPose } from './player-pose';
import { finishSteps } from '@/world/math/steps';
import { canReuseSolePose, fallenLift, sampleSolePoseSteps } from './sole-pose';
import { residentBounds } from './resident-bounds';
import { shareResidentSkeletons } from './resident-skeletons';
import { AnimationCadence } from './animation-cadence';
import { npcEquipment } from './npc-equipment';
import { AttackFootwork, type GroundSteps } from './attack-footwork';
import { AttackAim } from './attack-aim';
import { SwimRig } from './player-swim';

import { ResidentWork } from './resident-work';
import { NativeOutfit } from './native-outfit';
import { duoFace } from './duo-face';
import type { Look } from '@/content/characters';
import type { ActivitySite } from '@/world/city/resident-routine';

export const VILLAGER_MODELS = ['rogue', 'mage', 'barbarian', 'knight', 'rogue-hooded'] as const;
export type VillagerModel = (typeof VILLAGER_MODELS)[number];
export const WATER_AIR_MOTIONS = {
  tread: { label: '浮水', clip: 'TreadWater' },
  swim: { label: '游泳', clip: 'Swim' },
  hover: { label: '悬停', clip: 'Hover' },
  fly: { label: '飞行', clip: 'Flying' },
} as const;
export const VILLAGER_MOTIONS = {
  ...WATER_AIR_MOTIONS,
  hit: { label: '受击', clip: 'Hit_React' },
  down: { label: '倒地', clip: 'Death' },
  idle: { label: '待机', clip: 'Idle' },
  walk: { label: '行走', clip: 'Walking_A' },
  run: { label: '奔跑', clip: 'Running_A' },
  jump: { label: '跳跃', clip: 'Jump_Full_Short' },
  interact: { label: '招呼', clip: 'Interact' },
  slash: { label: '挥动', clip: '1H_Melee_Attack_Chop' },
  shoot: { label: '瞄准动作', clip: '1H_Ranged_Shoot' },
  cheer: { label: '欢呼', clip: 'Cheer' },
} as const;
export type VillagerMotion = keyof typeof VILLAGER_MOTIONS | `native-${string}`;
type Motion = { readonly clip: string; readonly label: string; readonly beat?: number };
export type ResidentMotions = Record<ResidentMotion, Motion> & Partial<Record<VillagerMotion, Motion>>;
export const VILLAGER_ROLES: Record<
  VillagerModel,
  { title: string; profession: Exclude<Occupation, 'villager'> | null }
> = {
  rogue: { title: '村民', profession: null },
  'rogue-hooded': { title: '村民', profession: null },
  knight: { title: '守卫', profession: 'guard' },
  barbarian: { title: '伐木工', profession: 'woodcutter' },
  mage: { title: '法师', profession: 'mage' },
};
const pending = new Map<VillagerModel, Promise<GLTF>>();

export function loadVillager(key: VillagerModel): Promise<GLTF> {
  let request = pending.get(key);
  if (!request) {
    request = sharedGltfLoader
      .loadAsync(`${import.meta.env.BASE_URL}models/kaykit/${key}.glb`)
      .catch((error) => {
        pending.delete(key);
        throw error;
      });
    pending.set(key, request);
  }
  return request;
}

/** Per-resident skeleton and mixer, shaded by the same paint pass as the village. */
export class ResidentFigure {
  private readonly cadence: AnimationCadence;
  private readonly soles: SoleSupport;
  private readonly meshes: THREE.Mesh[];
  private readonly face: ReturnType<typeof duoFace>;
  private outfit?: NativeOutfit;
  private readonly handViewHeight: number;

  private locomotion?: MotionBlend;
  private legs?: DuoLegs;
  private restPose?: DuoRest;
  private airbornePhase = 0.48;
  private walkCycleMetres = 0;

  applyPlayerLook(look: Look): void {
    const id = look.character;
    if (!this.outfit && (id === 'zhutang' || id === 'yanzhou')) {
      this.locomotion = new MotionBlend();
      this.legs = new DuoLegs(this.model);
      // Cancel the authored arc at the parent of both torso and independent
      // foot targets. Physics owns the height, including during crossfades.
      const jump = this.clips.get('Jump');
      const body = jump?.tracks.find(track => track.name === 'Body.position');
      const root = jump?.tracks.find(track => track.name === 'Bone.position');
      const idleY = this.clips.get('Idle')?.tracks.find(track => track.name === 'Body.position')?.values[1];
      if (jump && body && root && idleY !== undefined) {
        const offsets = new Float32Array(body.values.length);
        for (let i = 0; i < offsets.length; i += 3) {
          offsets[i] = root.values[0]!;
          offsets[i + 1] = root.values[1]! + idleY - body.values[i + 1]!;
          offsets[i + 2] = root.values[2]!;
        }
        const lift = new THREE.VectorKeyframeTrack(root.name, body.times, offsets);
        this.clips.set('Jump_Loop', new THREE.AnimationClip('Jump_Loop', jump.duration,
          jump.tracks.map(track => track === root ? lift : track)));
      }
    }
    this.walkCycleMetres = id === 'zhutang' || id === 'yanzhou' ? TUNING.player.walkCycleMetres[id] : 0;
    (this.outfit ??= new NativeOutfit(this.meshes)).apply(look);
  }
  private groundLift = 0;
  private settledFall?: number;
  private groundedOnce = false;
  private shadowCast = true;
  readonly root: THREE.Group;
  readonly model: THREE.Object3D;
  readonly mixer: THREE.AnimationMixer;
  private readonly material: THREE.ShaderMaterial;
  private readonly clips: Map<string, THREE.AnimationClip>;
  private current?: THREE.AnimationAction;
  private footwork?: AttackFootwork;
  private aim?: AttackAim;
  get attackAim() { return this.aim ??= new AttackAim(this.model); }
  private preview = false;
  private equipment?: THREE.Object3D[];
  private work?: ResidentWork;

  workPose(task: ActivitySite['task'], clock: number): void {
    if (!this.clips.has(this.motions.interact.clip)) return;
    if (!task) {
      if (this.work) { this.work.resetPose(); this.work.root.visible = false; }
      return;
    }
    if (!this.work) {
      this.work = new ResidentWork(this.model);
      this.root.add(this.work.root);
    }
    this.work.update(task, clock, this.root, this.ground);
  }
  private attackPhase = -1;
  private head?: THREE.Bone;
  private headOffset = 0;
  private readonly headBase = new THREE.Quaternion();
  private gazeApplied = false;
  private gazeYaw = 0;
  private gazePitch = 0;
  private readonly headAt = new THREE.Vector3();
  private readonly right = new THREE.Vector3();
  private readonly up = new THREE.Vector3(0, 1, 0);
  private readonly parentRotation = new THREE.Quaternion();
  private readonly gazeRotation = new THREE.Quaternion();
  private readonly pitchRotation = new THREE.Quaternion();

  private swimRig?: SwimRig;
  /** Prepare a private rig before it is needed. The caller owns the finished
   * figure. No partial model is mounted, animated by gameplay, or sent to WebGL. */
  static *prepare(
    source: Pick<GLTF, 'scene' | 'animations'>,
    phase: number,
    identitySeed: number,
    ground?: (x: number, z: number) => number,
  ): Generator<void, ResidentFigure> {
    const rig = yield* ResidentFigure.rigSteps(source, phase, identitySeed);
    return new ResidentFigure(source, phase, VILLAGER_MOTIONS, identitySeed, ground, rig);
  }

  private static *rigSteps(source: Pick<GLTF, 'scene' | 'animations'>, phase: number, identitySeed?: number) {
    const root = new THREE.Group();
    const material = makeInkMaterial({ cloth: true });
    enableCharacterPaint(material);
    const dyes = identitySeed === undefined ? undefined : residentDyes(identitySeed);
    const model = clone(source.scene);
    const face = duoFace(model);
    // The unarmed rogue rests both wrists below the weapon-carrying rigs.
    const handViewHeight = model.getObjectByName('Rogue_Body') ? -0.80 : -0.96;
    shareResidentSkeletons(model);
    root.add(model);
    root.userData.characterFigure = true;
    useLocalSkinning(model, root);
    yield;
    // Exporters omit the dye attribute on entirely fixed parts, e.g. a wizard's
    // staff and face. Only infer a garment layout for models with no authored mask.
    let inferGarments = !!dyes;
    if (inferGarments) model.traverse((part) => {
      if (part instanceof THREE.Mesh && (part.geometry.hasAttribute('_inkdye') || part.geometry.hasAttribute('_swatch')))
        inferGarments = false;
    });
    let head: THREE.Bone | undefined;
    const meshes: THREE.Mesh[] = [];
    model.traverse((object) => {
      if (object instanceof THREE.Bone && /^head$/i.test(object.name)) head = object;
      if (object instanceof THREE.Mesh) meshes.push(object);
    });
    for (const object of meshes) {
      object.geometry = cloneCharacterGeometry(object.geometry);
      const count = object.geometry.getAttribute('position').count;
      const pigment = object.geometry.getAttribute('_inkcolor');
      if (!pigment) throw new Error('Resident model is missing baked palette colors');
      const mask = object.geometry.getAttribute('_inkdye');
      const surface = new Float32Array(count);
      const swatch = object.geometry.getAttribute('_swatch');
      const tiles = swatch ? Array.from({ length: 32 }, (_, tile) => kaykitDyeRole(object.name, tile)) : null;
      const fallbackZones = inferGarments ? classifySkinnedZones(object, pigment) : null;
      const dyed = dyes && (mask || tiles || fallbackZones) ? new Float32Array(count) : null;
      for (let i = 0; i < count; i++) {
        const index = pigment.getX(i);
        const role = mask?.getX(i) ?? (tiles ? tiles[swatch!.getX(i)]! : (fallbackZones?.[i] ?? 0));
        if (dyed) dyed[i] = role && dyes![role] !== undefined ? dyes![role]! : index;
        const hair = role === 3;
        const leather = role === 4 || index === color('brown') || index === color('bark');
        surface[i] = hair ? 3 : dyed && role && role !== 5 ? 0 : characterMaterial(leather ? 'brown' : '', index);
      }
      // The fraction of slot 3 carries hair tip freedom below its rounding
      // boundary. Leave the scalp, face and headwear pinned.
      if (object.name.endsWith('_Head') && tiles) {
        const pos = object.geometry.getAttribute('position');
        const bounds = new THREE.Box3().setFromBufferAttribute(pos as THREE.BufferAttribute);
        const height = Math.max(1e-6, bounds.max.y - bounds.min.y);
        for (let i = 0; i < count; i++) {
          if (surface[i] !== 3) continue;
          const down = (bounds.max.y - pos.getY(i)) / height;
          surface[i] = 3 + 0.4 * THREE.MathUtils.smoothstep(down, 0.16, 0.85);
        }
      }
      object.geometry.setAttribute('aColor', dyed ? new THREE.BufferAttribute(dyed, 1) : pigment);
      object.geometry.setAttribute('aCharacterMaterial', new THREE.BufferAttribute(surface, 1));
      object.geometry.setAttribute(
        'aSurface',
        new THREE.BufferAttribute(new Float32Array(count).fill(-2), 1),
      );
      // This cape uses a single colour swatch. Give the stitching its own
      // bind-space coordinates in the unused pane channel, above the zero
      // reserved for ordinary garments. The player's dye still comes from UV0.
      const pane = new Float32Array(count * 2);
      if (object.name === 'Rogue_Cape') {
        const pos = object.geometry.getAttribute('position');
        const bounds = new THREE.Box3().setFromBufferAttribute(pos as THREE.BufferAttribute);
        const w = Math.max(1e-6, bounds.max.x - bounds.min.x);
        const h = Math.max(1e-6, bounds.max.y - bounds.min.y);
        for (let i = 0; i < count; i++) {
          pane[2 * i] = 1 + (pos.getX(i) - bounds.min.x) / w;
          pane[2 * i + 1] = (pos.getY(i) - bounds.min.y) / h;
        }
      }
      object.geometry.setAttribute('aPane', new THREE.BufferAttribute(pane, 2));
      object.material = characterAlbedoMaterial(object, material);
      object.frustumCulled = false;
      yield;
    }
    const mixer = new THREE.AnimationMixer(model);
    const clips = new Map(source.animations.map((clip) => [clip.name, clip]));
    const idle = clips.get('Idle');
    const current = idle && mixer.clipAction(idle);
    if (current) {
      current.play();
      mixer.update(phase % current.getClip().duration);
    }
    yield;
    const pose = yield* sampleSolePoseSteps(model),
      box = pose.bounds;
    const scale = 1.65 / (box.max.y - box.min.y);
    const reuse = canReuseSolePose(pose, scale, (1 - scale) * model.position.y - box.min.y * scale);
    model.scale.multiplyScalar(scale);
    model.position.y -= box.min.y * scale;
    model.updateMatrixWorld(true);
    // Uniform sizing preserves boot membership for attached rigs. Detached/external
    // skeletons and non-normalized skin weights need the fitted pose measured again.
    const fitted = reuse ? pose : yield* sampleSolePoseSteps(model);
    yield;
    const soles = new SoleSupport(model, fitted);
    yield;
    residentBounds(root, model);
    return { root, material, model, face, handViewHeight, head, meshes, mixer, clips, current, soles };
  }

  constructor(
    source: Pick<GLTF, 'scene' | 'animations'>,
    phase = 0,
    private readonly motions: ResidentMotions = VILLAGER_MOTIONS,
    identitySeed?: number,
    private readonly ground?: (x: number, z: number) => number,
    rig = finishSteps(ResidentFigure.rigSteps(source, phase, identitySeed)),
  ) {
    modelLoading.revision++;
    this.cadence = new AnimationCadence(identitySeed ?? phase);
    this.root = rig.root;
    this.root.name = motions === VILLAGER_MOTIONS ? 'kaykit-villager' : 'quaternius-villager';
    this.material = rig.material;
    this.model = rig.model;
    this.face = rig.face;
    this.handViewHeight = rig.handViewHeight;
    this.head = rig.head;
    this.meshes = rig.meshes;
    this.mixer = rig.mixer;
    this.clips = rig.clips;
    this.current = rig.current;
    this.soles = rig.soles;
    // The head joint can be at the neck or inside the skull, depending on the rig.
    if (this.head) this.headOffset = 1.52 - this.head.getWorldPosition(new THREE.Vector3()).y;
    this.mixer.addEventListener('finished', () => {
      if (!this.preview) this.play('Idle');
    });
  }

  headPosition(out: THREE.Vector3): void {
    if (!this.head) return;
    this.head.getWorldPosition(out);
    out.y += this.headOffset;
  }

  private action(name: string): THREE.AnimationAction {
    const clip = this.clips.get(name);
    if (!clip) throw new Error(`Resident model is missing ${name}`);
    const existing = this.mixer.existingAction(clip);
    if (existing) return existing;
    const action = this.mixer.clipAction(clip);
    if (name !== 'Idle' && name !== 'Sprint' && name !== this.motions.walk.clip && name !== this.motions.run?.clip &&
        !Object.values(WATER_AIR_MOTIONS).some(m => m.clip === name)) {
      action.setLoop(THREE.LoopOnce, 1);
      action.clampWhenFinished = true;
    }
    return action;
  }

  private play(name: string, fade = 0.25): void {
    this.aim?.reset();
    this.footwork?.stop();
    if (!this.clips.has(name)) return;
    const next = this.action(name);
    if (this.current === next) return;
    const previous = this.current?.getClip();
    if (this.locomotion) {
      // Give the arms a quarter stride to leave or return to the relaxed pose.
      const starting = previous?.name === 'Idle' && name === 'Walk';
      const stopping = previous?.name === 'Walk' && name === 'Idle';
      const settle = this.walkCycleMetres / TUNING.player.walkSpeed * 0.25;
      this.locomotion.start(this.current, next, starting || stopping ? settle : fade);
    } else next.reset().setEffectiveWeight(1).play();
    if (!this.locomotion) this.current?.crossFadeTo(next, fade, false);
    this.current = next;
  }

  celebrate(): void {
    this.play(this.motions.cheer?.clip ?? this.motions.interact.clip);
  }

  setShadow(cast: boolean): void {
    if (this.shadowCast === cast) return;
    this.shadowCast = cast;
    const layer = cast ? 0 : NO_SHADOW_LAYER;
    for (const mesh of this.meshes) mesh.layers.set(layer);
    if (this.equipment) {
      for (const prop of this.equipment) prop.traverse((o) => o.layers.set(layer));
    }
  }

  combatPose(dt: number, fighter: NpcFighter, distanceSquared = 0): void {

    const freshSwing = fighter.swing >= 0 && (this.attackPhase < 0 || fighter.swing < this.attackPhase);
    dt = this.cadence.step(dt, distanceSquared < 18 * 18 || freshSwing ? 0 : distanceSquared);
    if (!dt) return;
    this.work?.resetPose();
    this.resetGaze();
    if (!this.equipment) {
      this.equipment = npcEquipment(this.model, fighter.job, this.material);
      if (!this.shadowCast) {
        for (const prop of this.equipment) prop.traverse((o) => o.layers.set(NO_SHADOW_LAYER));
      }
    }
    for (const prop of this.equipment) prop.visible = fighter.down <= 0;
    const doGround = fighter.down <= 0 && (distanceSquared <= 32 * 32 || !this.groundedOnce);
    if (doGround || fighter.down > 0) this.resetGrounding();

    this.preview = true; // Hold a completed down animation instead of returning to idle.
    const timing = NPC_SWINGS[fighter.job.weapon];
    const swinging = fighter.down <= 0 && fighter.swing >= 0;
    const bowDraw = swinging && fighter.job.projectile === 'arrow' && this.clips.has('Bow_Draw');
    const drawing = bowDraw && fighter.swing < timing.contact;
    const slash = this.motions.slash?.clip;
    const shot = this.motions.shoot?.clip;
    let names: string[];
    if (fighter.down > 0) names = ['Death', 'Death_A', 'Defeat'];
    else if (swinging) {
      if (fighter.job.projectile === 'arrow') names = [drawing ? 'Bow_Draw' : 'Bow_Shoot', shot ?? '', 'Shoot_1_Hand'];
      else if (fighter.job.projectile === 'magic') names = ['Spell1', shot ?? '', '1H_Ranged_Shoot', 'Shoot_1_Hand'];
      else if (fighter.job.weapon === 'fist') names = [slash === 'Sword_Slash' ? 'Punch' : slash ?? 'Punch', 'Punch', '1H_Melee_Attack_Chop'];
      else names = ['Sword_Slash', slash ?? '', '1H_Melee_Attack_Chop', 'Punch'];
    } else if (fighter.blocking > 0 && fighter.job.shield) names = ['Block', 'Idle_Weapon'];
    else if (fighter.hurt > 0) names = ['Hit_React', 'RecieveHit', 'Hit_A'];
    else if (fighter.healing > 0) {
      names = fighter.job.support === 'heal' ? ['Spell1', this.motions.interact.clip] : [this.motions.interact.clip];
    } else if (fighter.approachHeading !== undefined) {
      names = [fighter.running ? this.motions.run?.clip ?? this.motions.walk.clip : this.motions.walk.clip];
    } else names = [this.motions.idle.clip];
    const clip = names.find((name) => this.clips.has(name)) ?? this.motions.idle.clip;
    // Repeat fast consecutive strikes even when the previous clip has not changed.
    if (freshSwing && this.clips.has(clip)) this.action(clip).reset();
    this.attackPhase = fighter.swing;
    this.play(clip, swinging ? 0.065 : 0.14);
    const striking = swinging && clip !== this.motions.idle.clip;
    const beat = clip === slash ? this.motions.slash?.beat ?? timing.beat : timing.beat;
    let aimPhase = 0;
    if (striking && this.current && this.current.getClip().name === clip) {
      // Sample authored poses on the simulation clock, including when a distant actor skips frames.
      const windup = Math.min(1, fighter.swing / timing.contact);
      const follow = Math.max(0, (fighter.swing - timing.contact) / (timing.end - timing.contact));
      const phase = drawing ? windup : bowDraw ? beat + follow * (1 - beat)
        : beat * windup * windup + (1 - beat) * (1 - (1 - follow) ** 2);
      aimPhase = drawing ? windup : CONTACT_PHASE * windup + (1 - CONTACT_PHASE) * follow;
      this.current.time = Math.min(0.9999, phase) * this.current.getClip().duration;
      this.current.paused = true;
    }
    this.mixer.update(dt);
    if (striking && this.current) this.current.paused = false;
    this.root.rotation.z = 0;
    if (doGround) this.groundFeet();
    else if (fighter.down > 0) this.groundFall();
    if (striking && fighter.target) {
      const target = npcTargetPoint(fighter.target, this.headAt);
      this.attackAim.apply(target, !!fighter.job.projectile, aimPhase, drawing, this.current?.getClip(), beat);
    }
  }

  /** Keep the shoulder line behind the eye and the forearms reaching forward. */
  frameHands(camera?: THREE.Camera): void {
    this.root.rotation.set(0.96, Math.PI, 0, 'XYZ');
    this.root.position.set(0, this.handViewHeight, -0.99);
    if (camera) {
      this.root.quaternion.premultiply(camera.quaternion);
      this.root.position.applyQuaternion(camera.quaternion).add(camera.position);
    }
  }

  private armMeshes?: { mesh: THREE.Mesh; full: THREE.BufferAttribute | null; arms: THREE.BufferAttribute | null; visible: boolean }[];
  private armsShown = false;

  keepArms(): void {
    this.setArmsOnly(true);
  }

  private setArmsOnly(enabled: boolean): void {
    if (this.armsShown === enabled) return;
    this.armsShown = enabled;
    this.armMeshes ??= this.prepareArmMeshes();
    for (const { mesh, full, arms, visible } of this.armMeshes) {
      mesh.geometry.setIndex(enabled ? arms : full);
      mesh.visible = !enabled || visible;
    }
  }

  private prepareArmMeshes() {
    const parts = [];
    for (const mesh of this.meshes) {
      const full = mesh.geometry.index;
      if (/arm(left|right)|^(1H_|2H_|Badge_)|_(Staff|Bow)$/i.test(mesh.name)) continue;
      const joints = mesh.geometry.getAttribute('skinIndex');
      const weights = mesh.geometry.getAttribute('skinWeight');
      if (!(mesh instanceof THREE.SkinnedMesh) || !joints || !weights) {
        parts.push({ mesh, full, arms: full, visible: false });
        continue;
      }
      const arm = mesh.skeleton.bones.map(b => /arm|hand|wrist|finger|thumb|fist/i.test(b.name));
      const keep = (v: number) => {
        let w = 0;
        for (let j = 0; j < 4; j++) if (arm[joints.getComponent(v, j)]) w += weights.getComponent(v, j);
        return w > 0.5;
      };
      const index = mesh.geometry.index;
      const count = index?.count ?? joints.count;
      const triangles: number[] = [];
      for (let i = 0; i + 2 < count; i += 3) {
        const a = index?.getX(i) ?? i, b = index?.getX(i+1) ?? i+1, c = index?.getX(i+2) ?? i+2;
        if (keep(a) && keep(b) && keep(c)) triangles.push(a,b,c);
      }
      mesh.geometry.setIndex(triangles);
      parts.push({ mesh, full, arms: mesh.geometry.index, visible: triangles.length > 0 });
    }
    return parts;
  }
  private lastTime?: number;
  swimming(active: boolean): SwimRig | undefined {
    if (active) this.swimRig ??= new SwimRig(this.model);
    this.swimRig?.stow(active);
    return this.swimRig;
  }
  poseAttack(name: string, phase: number, steps?: GroundSteps, time?: number): THREE.AnimationClip | undefined {
    const dt = time === undefined || this.lastTime === undefined ? 1 / 60 : THREE.MathUtils.clamp(time - this.lastTime, 0, 0.1);
    this.lastTime = time;
    this.locomotion?.clear();
    this.face?.(dt, name);
    this.resetGaze();
    this.resetGrounding();
    this.aim?.reset();
    const clip = this.clips.get(name);
    if (!clip) return;
    this.preview = true;
    if (steps?.moving) {
      const gaitName = this.motions.walk.clip;
      const gait = this.clips.get(gaitName);
      if (gait) {
        this.footwork ??= new AttackFootwork(this.mixer);
        this.footwork.sample(clip, phase, gait, steps);
        this.current = undefined;
        return clip;
      }
    }
    this.footwork?.stop();
    const action = this.action(name);
    if (this.current !== action) {
      this.mixer.stopAllAction();
      action.reset().setEffectiveWeight(1).play();
      this.current = action;
    }
    action.time = Math.min(0.9999, Math.max(0, phase)) * action.getClip().duration;
    this.mixer.update(0);
    return clip;
  }

  poseAt(names: readonly string[], time: number, stance?: PlayerPose, verticalSpeed = 0, groundSpeed = stance?.groundSpeed): void {
    this.resetGaze();
    this.resetGrounding();
    this.preview = true; // Keep one-shot actions at their final pose until gameplay changes state.
    const dt = Math.min(0.1, Math.max(0, time - (this.lastTime ?? time)));
    this.lastTime = time;
    const name = names.find(clip => this.clips.has(clip));
    const resting = this.locomotion && name === 'Sit_Down' ? stance?.rest : undefined;
    const wasAirborne = this.current?.getClip().name === 'Jump_Loop';
    const leavingSplitGait = !this.current && stance?.groundSteps?.moving;
    if (name) this.play(name, stance ? 0.16 : name === 'Jump_Loop' ? 0.15 : 0.25);
    if (this.locomotion && this.current && this.walkCycleMetres && (name === 'Walk' || name === 'Run')) {
      const speed = groundSpeed ?? (stance?.stride ?? (name === 'Run' ? 1.7 : 1)) * TUNING.player.walkSpeed;
      const sprint = name === 'Run' && this.clips.has('Sprint') ? this.action('Sprint') : undefined;
      this.locomotion.ground(
        this.current, dt, stance?.backpedal ? -speed : speed, this.walkCycleMetres, sprint,
        leavingSplitGait ? stance?.groundSteps?.phase : undefined,
      );
    } else this.locomotion?.advance(dt);
    if (resting && this.current) {
      // The same reversible phase follows the camera into and out of rest.
      this.current.setEffectiveTimeScale(0);
      this.current.time = Math.min(0.99999, seatPhase(resting)) * this.current.getClip().duration;
    }
    if (this.locomotion && this.current && name === 'Jump_Loop') {
      // Flight occupies 24–72% of Jump. Skip the grounded frames and
      // ease through velocity resets on double jumps.
      const target = 0.48 - 0.21 * THREE.MathUtils.clamp(verticalSpeed / TUNING.player.jumpSpeed, -1, 1);
      const phase = THREE.MathUtils.damp(this.airbornePhase, target, 20, dt);
      this.airbornePhase = wasAirborne
        ? THREE.MathUtils.clamp(phase, this.airbornePhase - 1.65 * dt, this.airbornePhase + 1.65 * dt)
        : target;
      this.current.setEffectiveTimeScale(0);
      this.current.time = this.airbornePhase * this.current.getClip().duration;
    }
    this.mixer.update(dt);
    if (!resting && this.locomotion?.blendingLegs) this.legs?.align();
    this.face?.(dt, name ?? '');
    if (name === 'Death') this.groundFall();
    if (resting) {
      (this.restPose ??= new DuoRest(this.root)).apply(resting);
      this.legs?.align(this.restPose.kneeDirection(resting));
    } else if (stance && name) {
      const moving = THREE.MathUtils.smoothstep(stance.stride, 0, 1);
      // Ground idle feet, but leave the airborne phase of a run intact.
      if (moving < 1 && stance.ground) {
        this.groundLift = this.soles.lift(stance.y, stance.ground, true) * (1 - moving);
        this.model.position.y += this.groundLift;
      }
      const pitch = THREE.MathUtils.clamp(stance.pitch * 0.42, -0.26, 0.29);
      const glance = 0.045 * Math.sin(time * 0.83) * (1 - moving);
      this.turnHead(dt, glance, pitch + 0.012 * Math.sin(time * 2.1));
    }
  }

  previewMotion(motion: VillagerMotion, firstPerson: boolean, dt: number): void {
    this.resetGrounding();

    this.preview = true;
    this.setArmsOnly(firstPerson);
    const name = this.motions[motion]!.clip;
    this.swimming(name === 'Swim' || name === 'TreadWater');
    if (!this.clips.has(name)) return;
    this.action(name).setLoop(THREE.LoopRepeat, Infinity);
    this.play(name);
    this.locomotion?.advance(dt);
    this.mixer.update(dt);
    if (this.locomotion?.blendingLegs) this.legs?.align();
    this.face?.(dt, name);
    if (!firstPerson && name === 'Death') this.groundFall();
    if (!firstPerson && (motion === 'idle' || motion === 'walk' || motion === 'run')) this.groundFeet();
  }

  update(
    dt: number,
    close: boolean,
    motion: ResidentMotion = 'idle',
    lookAt?: { x: number; y: number; z: number },
    distanceSquared = 0,
  ): void {

    dt = this.cadence.step(dt, close ? 0 : distanceSquared);
    if (!dt) return;
    this.work?.resetPose();
    this.resetGaze();
    for (const prop of this.equipment ?? []) prop.visible = false;
    this.attackPhase = -1;
    const doGround = close || distanceSquared <= 32 * 32 || !this.groundedOnce;
    if (doGround) this.resetGrounding();
    if (this.preview) this.play(this.motions.idle.clip);
    this.preview = false;
    this.root.rotation.z = 0;

    if (close) this.play(this.motions.idle.clip);
    else if (motion === 'walk') this.play(this.motions.walk.clip);
    else if (
      this.current?.getClip().name === 'Idle' ||
      this.current?.getClip().name === this.motions.walk.clip
    ) {
      this.play(this.motions[motion]?.clip ?? this.motions.idle.clip);
    }
    this.mixer.update(dt);
    this.applyGaze(dt, lookAt);
    if (doGround) this.groundFeet();
  }

  private resetGrounding(): void {
    this.legs?.restore();
    this.restPose?.restore();
    this.model.position.y -= this.groundLift;
    this.groundLift = 0;
  }

  private groundFall(): void {
    const action = this.current;
    if (!action) return;
    const phase = action.time / action.getClip().duration;
    if (phase < 0.35) {
      this.groundFeet();
      return;
    }
    // A held fall uses body contact. Recompute foot support on recovery even at a distance.
    this.groundedOnce = false;
    if (!action.paused) this.settledFall = undefined;
    this.groundLift = this.settledFall ?? fallenLift(this.model, 0, phase);
    if (action.paused) this.settledFall = this.groundLift;
    this.model.position.y += this.groundLift;
  }

  private groundFeet(): void {
    this.groundedOnce = true;
    this.groundLift = this.soles.lift(this.root.getWorldPosition(this.headAt).y, this.ground);
    this.model.position.y += this.groundLift;
  }

  private resetGaze(): void {
    // Restore the animated pose before the mixer, also for rigs without a head track.
    if (this.gazeApplied && this.head) this.head.quaternion.copy(this.headBase);
    this.gazeApplied = false;
  }

  private applyGaze(dt: number, target?: { x: number; y: number; z: number }): void {
    if (!this.head?.parent || !this.clips.size) return;
    if (!target && Math.abs(this.gazeYaw) + Math.abs(this.gazePitch) < 0.0001) return;
    this.head.getWorldPosition(this.headAt);
    const bodyYaw = this.root.rotation.y;
    let yaw = 0,
      pitch = 0;
    if (target) {
      const dx = target.x - this.headAt.x,
        dz = target.z - this.headAt.z;
      const difference = Math.atan2(dx, dz) - bodyYaw;
      yaw = THREE.MathUtils.clamp(Math.atan2(Math.sin(difference), Math.cos(difference)), -0.5, 0.5);
      pitch = THREE.MathUtils.clamp(Math.atan2(target.y - this.headAt.y, Math.hypot(dx, dz)), -0.35, 0.3);
    }
    this.turnHead(dt, yaw, pitch);
  }

  private turnHead(dt: number, yaw: number, pitch: number): void {
    if (!this.head?.parent) return;
    const bodyYaw = this.root.rotation.y;
    const ease = 1 - Math.exp(-9 * dt);
    this.gazeYaw += (yaw - this.gazeYaw) * ease;
    this.gazePitch += (pitch - this.gazePitch) * ease;
    if (Math.abs(this.gazeYaw) + Math.abs(this.gazePitch) < 0.0001) return;
    this.headBase.copy(this.head.quaternion);
    this.head.parent.getWorldQuaternion(this.parentRotation);
    this.right.set(Math.cos(bodyYaw), 0, -Math.sin(bodyYaw));
    this.gazeRotation.setFromAxisAngle(this.up, this.gazeYaw);
    this.pitchRotation.setFromAxisAngle(this.right, -this.gazePitch);
    this.gazeRotation.multiply(this.pitchRotation);
    // Convert a world-space adjustment into the bone parent's axes (rigs differ).
    this.pitchRotation
      .copy(this.parentRotation)
      .invert()
      .multiply(this.gazeRotation)
      .multiply(this.parentRotation);
    this.head.quaternion.copy(this.pitchRotation).multiply(this.headBase);
    this.gazeApplied = true;
  }

  private lastMelt = -1;
  showInfection(melt: number): void {
    if (this.lastMelt === melt) return;
    this.lastMelt = melt;
    this.root.visible = melt < 1;
    this.material.uniforms.uInfectionHeight!.value = melt > 0 ? this.root.position.y + Math.min(1, melt / 0.6) * 2.3 : -1e8;
    const slump = Math.max(0, (melt - 0.6) / 0.4);
    this.root.scale.set(1 + 0.35 * slump, 1 - 0.98 * slump, 1 + 0.35 * slump);
  }

  dispose(): void {
    this.mixer.stopAllAction();
    this.mixer.uncacheRoot(this.model);
    this.root.removeFromParent();
    const skeletons = new Set<THREE.Skeleton>();
    this.model.traverse((object) => {
      if (object instanceof THREE.Mesh) object.geometry.dispose();
      if (object instanceof THREE.SkinnedMesh) skeletons.add(object.skeleton);
    });
    for (const skeleton of skeletons) skeleton.dispose();
    this.material.dispose();
  }
}

export { ResidentFigure as KayKitVillager };
