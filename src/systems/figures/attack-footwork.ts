import * as THREE from 'three';
import type { ModelKey } from '@/content/role-combat';
import { TUNING } from '@/content/tuning';

// These rigs already move the planted ankle at constant speed. Match their
// measured cycle at 1.65 m, independently of the combat movement speed cap.
const plantedWalkMetres: Partial<Record<ModelKey, number>> = {
  'inkbloom/Yanzhou': TUNING.player.walkCycleMetres.yanzhou,
  'inkbloom/Zhutang': TUNING.player.walkCycleMetres.zhutang,
};

// Net travel of the supporting ankle in one planted walk cycle, in character heights.
// Sprinting during a strike uses faster planted steps, including the recovery.
const strideByModel: Record<ModelKey, number> = {
  assassin: 0.69178,
  archer: 0.69178,
  'inkbloom/Yanzhou': 0.69178,
  'inkbloom/Zhutang': 0.69178,
  yongchao: 0.69,
  feiling: 0.69,
  rogue: 0.32463,
  barbarian: 0.29598,
  knight: 0.28767,
  'animated/BaseCharacter': 0.69178,
  'rpg/Cleric': 0.71508,
  'rpg/Ranger': 0.7273,
  mage: 0.26114,
  'rogue-hooded': 0.3153,
  'rpg/Rogue': 0.71564,
  'rpg/Warrior': 0.72998,
  'rpg/Wizard': 0.69568,
};

// Residual fore/aft displacement inside a stride, measured in GLB scene units.
// Characters sharing these three authored walk clips have identical ankle paths.
const kaykitContact = [
  0, 0.006, 0.036, 0.069, 0.092, 0.097, 0.096, 0.097, 0.094, 0.087, 0.079, 0.055, 0.005, 0.011, 0.041, 0.074,
  0.098, 0.104, 0.101, 0.099, 0.097, 0.095, 0.095, 0.05, 0,
];
const baseContact = [
  0, -0.091, -0.16, -0.163, -0.131, -0.036, 0.026, 0.064, 0.08, 0.086, 0.079, 0.039, -0.017, -0.093, -0.169,
  -0.205, -0.206, -0.176, -0.128, -0.056, 0.009, 0.067, 0.08, 0.055, 0,
];
const rpgContact = [
  0, -0.078, -0.106, -0.086, -0.011, 0.067, 0.101, 0.123, 0.137, 0.128, 0.105, 0.061, -0.009, -0.092, -0.159,
  -0.182, -0.186, -0.148, -0.099, -0.032, 0.028, 0.076, 0.086, 0.056, 0,
];

export function combatStepSpeed(key: ModelKey, sprint: boolean, height = 1.65): number {
  return height * strideByModel[key] * (sprint ? 2.9 : 1.95);
}

/** Ground displacement for one player, independent of attack starts and hit stops. */
export class GroundSteps {
  phase = 0;
  turn = 0;
  moving = false;
  running = false;
  model?: ModelKey;

  advance(dx: number, dz: number, dt: number, aimYaw: number, model?: ModelKey, height = 1.65): void {
    this.model = model;
    const distance = Math.hypot(dx, dz);
    this.moving = dt > 0 && distance > 0.12 * dt && distance < 2;
    if (!this.moving) return;
    const angle = Math.atan2(-dx, -dz) - aimYaw;
    const backwards = Math.cos(angle) < -0.1;
    const facing = backwards ? angle + Math.PI : angle;
    this.turn = Math.atan2(Math.sin(facing), Math.cos(facing));
    const stride = model && strideByModel[model];
    this.running = distance / dt > (stride ? stride * height * 2.35 : 3.5);
    const cycle = model && plantedWalkMetres[model];
    const length = cycle ? (cycle * height) / 1.65 : stride ? stride * height : this.running ? 2.4 : 1.45;
    this.phase = THREE.MathUtils.euclideanModulo(this.phase + (distance * (backwards ? -1 : 1)) / length, 1);
  }
}

// Both playable rigs key the hips/root and leg IK controls in their attack clips.
// Give those tracks exclusively to the gait, including independent foot targets.
const upper = new WeakMap<THREE.AnimationClip, THREE.AnimationClip>();
const lower = new WeakMap<THREE.AnimationClip, THREE.AnimationClip>();
function splitClip(clip: THREE.AnimationClip, legs: boolean): THREE.AnimationClip {
  const cache = legs ? lower : upper;
  let part = cache.get(clip);
  if (!part) {
    const tracks = clip.tracks.filter((track) => {
      const node = THREE.PropertyBinding.parseTrackName(track.name).nodeName ?? '';
      const lowerBody = /^(root|body|bone|hips)$|leg|foot|heel|toe|knee|poletarget/i.test(node);
      return lowerBody === legs;
    });
    part = new THREE.AnimationClip(clip.name, clip.duration, tracks);
    cache.set(clip, part);
  }
  return part;
}

/** Sample two disjoint sets of bones on the original skeleton and keep the torso on target. */
export class AttackFootwork {
  private upper?: THREE.AnimationAction;
  private lower?: THREE.AnimationAction;
  private readonly model: THREE.Object3D;
  private readonly spine?: THREE.Object3D;
  private readonly modelRotation = new THREE.Quaternion();
  private readonly spineRotation = new THREE.Quaternion();
  private readonly parentRotation = new THREE.Quaternion();
  private readonly axis = new THREE.Vector3();
  private readonly twist = new THREE.Quaternion();
  private turned = false;
  private contactOffset = 0;

  constructor(private readonly mixer: THREE.AnimationMixer) {
    this.model = mixer.getRoot() as THREE.Object3D;
    this.spine = this.model.getObjectByName('spine') ?? this.model.getObjectByName('Abdomen');
  }

  private undoTurn(): void {
    if (this.contactOffset) {
      for (const child of this.model.children) child.position.z -= this.contactOffset;
      this.contactOffset = 0;
    }
    if (!this.turned) return;
    this.model.quaternion.copy(this.modelRotation);
    this.spine!.quaternion.copy(this.spineRotation);
    this.turned = false;
  }

  sample(
    attack: THREE.AnimationClip,
    attackPhase: number,
    gait: THREE.AnimationClip,
    steps: GroundSteps,
  ): void {
    this.undoTurn();
    if (!this.upper) this.mixer.stopAllAction();
    const arm = this.mixer.clipAction(splitClip(attack, false));
    const leg = this.mixer.clipAction(splitClip(gait, true));
    if (arm !== this.upper) {
      this.upper?.stop();
      this.upper = arm.play();
    }
    if (leg !== this.lower) {
      this.lower?.stop();
      this.lower = leg.play();
    }
    arm.time = THREE.MathUtils.clamp(attackPhase, 0, 0.99999) * attack.duration;
    leg.time = steps.phase * gait.duration;
    this.mixer.update(0);

    if (steps.model && !plantedWalkMetres[steps.model]) {
      const curve = steps.model.startsWith('rpg/')
        ? rpgContact
        : steps.model === 'animated/BaseCharacter'
          ? baseContact
          : kaykitContact;
      const at = THREE.MathUtils.euclideanModulo(steps.phase, 1) * (curve.length - 1);
      const from = Math.floor(at);
      this.contactOffset = THREE.MathUtils.lerp(curve[from]!, curve[from + 1]!, at - from);
      for (const child of this.model.children) child.position.z += this.contactOffset;
    }

    if (!steps.turn || !this.spine?.parent) return;
    this.modelRotation.copy(this.model.quaternion);
    this.spineRotation.copy(this.spine.quaternion);
    this.axis.set(0, 1, 0);
    this.model.quaternion.premultiply(this.twist.setFromAxisAngle(this.axis, steps.turn));
    // Convert the model parent's vertical axis to spine-parent space for the counter-turn.
    if (this.model.parent)
      this.axis.applyQuaternion(this.model.parent.getWorldQuaternion(this.parentRotation));
    this.axis.applyQuaternion(this.spine.parent.getWorldQuaternion(this.parentRotation).invert());
    this.spine.quaternion.premultiply(this.twist.setFromAxisAngle(this.axis, -steps.turn));
    this.turned = true;
  }

  stop(): void {
    this.undoTurn();
    this.upper?.stop();
    this.lower?.stop();
    this.upper = this.lower = undefined;
  }
}
