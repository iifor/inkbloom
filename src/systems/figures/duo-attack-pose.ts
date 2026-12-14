import { AnimationClip, MathUtils, Matrix4, Object3D, Quaternion, Vector3 } from 'three';
import { attackClipPhase, CONTACT_PHASE, DRAW_PHASE, strokeMotion } from '@/content/attack-motion';
import type { HeroCombatKey } from '@/content/player-model-roster';
import type { MoveVariant } from '@/content/role-combat';

const ease = MathUtils.smoothstep;
// Both melee clips already accelerate through the approach. Applying the full
// cubic rate on top compresses their sweep to a few frames. Ease the double
// acceleration, keeping the contact frame, gait and recovery on their clocks.
export function duoAttackPhase(key: HeroCombatKey, phase: number, variant?: MoveVariant): number {
  const native = attackClipPhase(key, phase, variant);
  if (phase <= 0 || phase >= CONTACT_PHASE || key === 'archer' || key === 'inkbloom/Zhutang') return native;
  const linear = strokeMotion(key, variant).beat * phase / CONTACT_PHASE;
  return MathUtils.lerp(native, linear, 0.7);
}

const eased = new WeakMap<AnimationClip, AnimationClip>();

// These clips begin and end with raised arms. Ease their dense arm tracks to
// idle at both ends, so the mixer's crossfade also starts in the recovered pose.
// Never write into shared GLB tracks or touch the authored impact and leg keys.
export function duoAttackClips(clips: AnimationClip[]): AnimationClip[] {
  const idle = clips.find(c => c.name === 'Idle');
  if (!idle) return clips;
  return clips.map(clip => {
    if (!['Sword_Slash', 'Punch', 'Shoot_1_Hand'].includes(clip.name)) return clip;
    const cached = eased.get(clip);
    if (cached) return cached;
    const initial = new Quaternion(), q = new Quaternion();
    const tracks = clip.tracks.map(track => {
      if (!/^(Upper|Lower)Arm_[LR]\.quaternion$/.test(track.name) || track.times.length < 10) return track;
      const rest = idle.tracks.find(t => t.name === track.name);
      if (!rest) return track;
      initial.fromArray(rest.values);
      const out = track.clone();
      for (let i = 0; i < out.times.length; i++) {
        const t = out.times[i]! / clip.duration;
        const w = 1 - ease(t, 0, 0.13) + ease(t, 0.72, 1);
        if (w) q.fromArray(out.values, 4 * i).slerp(initial, w).toArray(out.values, 4 * i);
      }
      return out;
    });
    const result = new AnimationClip(clip.name, clip.duration, tracks);
    eased.set(clip, result);
    return result;
  });
}

type Arm = { upper: Object3D; elbow: Object3D; hand: Object3D; side: number };
const openLeft = new Quaternion(0.5, 0.5, 0.5, 0.5);
const raisedRight = new Quaternion(-0.5, 0.5, 0.5, -0.5);
const vertical = new Vector3(0, 1, 0);

/** A reversible layer over the aimed clip. Only the archer changes release
 * hands. All other roles keep the original lead wrist and spine at contact. */
export class DuoAttackPose {
  private readonly saved = new Map<Object3D, Quaternion>();
  readonly left?: Arm;
  readonly right?: Arm;
  private readonly torso?: Object3D;
  private readonly head?: Object3D;
  private active = false;
  private readonly frame = new Quaternion();
  private readonly rotation = new Quaternion();
  private readonly inverse = new Quaternion();
  private readonly basis = new Matrix4();
  private readonly origin = new Vector3();
  private readonly target = new Vector3();
  private readonly axis = new Vector3();
  private readonly pole = new Vector3();
  private readonly from = new Vector3();
  private readonly to = new Vector3();
  private readonly joint = new Vector3();
  private readonly delta = new Vector3();

  constructor(model: Object3D) {
    const bone = (name: string) => {
      const node = model.getObjectByName(name);
      if (node) this.saved.set(node, new Quaternion());
      return node;
    };
    const arm = (suffix: string, side: number) => {
      const upper = bone('UpperArm_' + suffix), elbow = bone('LowerArm_' + suffix), hand = bone('Fist_' + suffix);
      if (!upper || !elbow || !hand) return;
      return { upper, elbow, hand, side };
    };
    this.left = arm('L', 1);
    this.right = arm('R', -1);
    this.torso = bone('Torso');
    this.head = bone('Head');
  }

  reset(): void {
    if (!this.active) return;
    for (const [node, q] of this.saved) node.quaternion.copy(q);
    this.active = false;
  }

  // Rotate a sampled bone in world space, keeping the clip's twist about the limb.
  private turn(bone: Object3D, rotation: Quaternion): void {
    bone.parent!.getWorldQuaternion(this.inverse).invert();
    rotation.premultiply(this.inverse).multiply(this.inverse.invert());
    bone.quaternion.premultiply(rotation);
  }

  private align(bone: Object3D, end: Object3D, target: Vector3, weight: number): void {
    bone.getWorldPosition(this.origin);
    end.getWorldPosition(this.from).sub(this.origin).normalize();
    this.to.subVectors(target, this.origin).normalize();
    this.rotation.setFromUnitVectors(this.from, this.to);
    this.rotation.slerp(this.inverse.identity(), 1 - weight);
    this.turn(bone, this.rotation);
  }

  // Two linked segments, bent down and out. Use measured world lengths so
  // both skeletons retain their own arm proportions, including actor scale.
  private reach(arm: Arm, weight: number, x: number, y: number, z: number, anchor = arm.upper, raised = false): void {
    if (weight <= 0) return;
    const { upper, elbow, hand, side } = arm;
    upper.getWorldPosition(this.origin);
    elbow.getWorldPosition(this.joint);
    const a = this.origin.distanceTo(this.joint);
    const b = hand.getWorldPosition(this.from).distanceTo(this.joint);
    this.delta.set(x, y, z).applyQuaternion(this.frame).multiplyScalar(a);
    anchor.getWorldPosition(this.target).add(this.delta);
    this.axis.subVectors(this.target, this.origin);
    const d = MathUtils.clamp(this.axis.length(), Math.abs(a - b) + 0.001, (a + b) * 0.985);
    this.axis.normalize();
    const along = (a * a + d * d - b * b) / (2 * d);
    // Let the drawing elbow open to the side instead of folding down in front of the chest.
    if (raised) this.pole.set(-1, -0.13, -0.68);
    else this.pole.set(0.65 * side, -1, -0.17);
    this.pole.applyQuaternion(this.frame);
    this.pole.addScaledVector(this.axis, -this.pole.dot(this.axis)).normalize();
    this.joint.copy(this.origin).addScaledVector(this.axis, along)
      .addScaledVector(this.pole, Math.sqrt(Math.max(0, a * a - along * along)));
    this.target.copy(this.origin).addScaledVector(this.axis, d);
    this.align(upper, elbow, this.joint, weight);
    this.align(elbow, hand, this.target, weight);
  }

  // Build a sight frame through the virtual release socket, including for
  // remote avatars with only a view direction. Bone +Y runs toward the fingers.
  private arc(left: Arm, right: Arm, focus: Vector3, gesture: number, carry: number, spread: number): void {
    left.upper.getWorldPosition(this.origin);
    this.frame.setFromRotationMatrix(this.basis.lookAt(focus, this.origin, vertical));
    this.reach(left, gesture, -0.78, 0.39, 1.52);
    left.hand.getWorldPosition(this.origin);
    this.frame.setFromRotationMatrix(this.basis.lookAt(focus, this.origin, vertical));
    this.rotation.copy(this.frame).multiply(openLeft);
    this.rotation.premultiply(left.elbow.getWorldQuaternion(this.inverse).invert());
    left.hand.quaternion.slerp(this.rotation, gesture);
    this.reach(right, gesture, -0.43 * carry, 0, -spread - 0.18 * carry, left.hand, true);
    this.rotation.copy(this.frame).multiply(raisedRight);
    this.rotation.premultiply(right.elbow.getWorldQuaternion(this.inverse).invert());
    right.hand.quaternion.slerp(this.rotation, gesture);
  }

  apply(root: Object3D, key: HeroCombatKey, variant: MoveVariant | undefined, phase: number, focus: Vector3): void {
    const { left, right, torso, head } = this;
    if (!left || !right || !torso || phase <= 0 || phase >= 1) return;
    for (const [node, q] of this.saved) q.copy(node.quaternion);
    this.active = true;
    root.getWorldQuaternion(this.frame);
    const archer = key === 'archer', assassin = key === 'assassin', mage = key === 'inkbloom/Zhutang';
    const heavy = variant === 'heavy', follow = variant === 'follow';
    const lift = ease(phase, 0, heavy ? DRAW_PHASE : 0.23);
    const gather = lift * (1 - ease(phase, heavy ? DRAW_PHASE : 0.24, CONTACT_PHASE));
    const carry = ease(phase, CONTACT_PHASE, 0.52) * (1 - ease(phase, 0.52, 0.82));
    const gesture = lift * (1 - ease(phase, 0.5, 0.8));

    // Counter-rotate the head so shifting weight never pulls the gaze off target.
    const lean = archer ? -0.05 * gesture : assassin ? (heavy ? 0.23 : 0.13) * gather + 0.11 * carry
      : mage ? -0.075 * gather + 0.045 * carry : (heavy ? 0.19 : 0.08) * gather + 0.09 * carry;
    const twist = archer ? -0.52 * gesture : assassin ? -0.37 * gather + (follow ? 0.34 : 0.13) * carry
      : mage ? 0.065 * gather : (heavy ? -0.21 : -0.07) * gather + (heavy ? 0.33 : 0.09) * carry;
    if (lean || twist) {
      const gaze = head?.getWorldQuaternion(this.inverse);
      torso.rotateX(lean).rotateY(twist);
      if (head && gaze) head.quaternion.copy(head.parent!.getWorldQuaternion(this.rotation).invert().multiply(gaze));
    }

    if (archer) {
      this.arc(left, right, focus, gesture, carry, heavy ? 1.53 : follow ? 1.4 : 1.31);
      return;
    }
    if (assassin) {
      // A compact sideways anticipation, releasing into the original contact pose.
      if (!follow) this.reach(right, gather, -0.31, heavy ? -0.58 : -0.34, heavy ? 0.66 : 0.93);
      this.reach(left, gesture, 0.66 + 0.55 * carry, -0.72, -0.23 + (follow ? 0.84 : 1.48) * gather);
      return;
    }
    if (mage) {
      // Pull the casting hand in, then rejoin the native aimed forearm before release.
      this.reach(right, gather, heavy ? 0.29 : -0.15, follow ? 0.06 : -0.32, heavy ? 1.06 : 1.33);
      if (heavy) {
        this.reach(left, gesture, 0.58 + 0.6 * carry, -0.11, -0.21, right.hand);
        left.hand.rotateY(0.36 * gesture);
      } else if (follow) {
        this.reach(left, gesture, -0.36 + 0.64 * carry, 0.12, 0.94);
        left.hand.rotateX(-0.28 * gesture);
      }
    } else if (follow) {
      this.reach(right, gather, -0.33, -0.39, 0.88);
      this.reach(right, 0.48 * carry, 0.09, -0.12, 1.78);
      this.reach(left, gesture, 0.22 - gather * 0.55, -0.43, 0.82 + 0.52 * gather);
    } else if (heavy) {
      // Wind up behind the raised guard, then sweep across the body.
      this.reach(left, gather, -0.38, -0.15, 1.38);
      this.axis.copy(vertical).applyQuaternion(this.frame);
      this.turn(right.upper, this.rotation.setFromAxisAngle(this.axis, 0.45 * carry));
    }
  }
}
