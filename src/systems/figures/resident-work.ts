import * as THREE from 'three';
import type { ActivitySite } from '@/world/city/resident-routine';
import { WATER_LEVEL } from '@/world/wilderness/generator';
import { FLOAT_EYE, HOE_LENGTH, ROD_EYE, ROD_LENGTH, workGeometry } from './work-geometry';
import { makeInkMaterial } from '@/engine/render/ink-material';

// Work props go through the same G-buffer as the village. Standard/basic RGB materials
// both encode the wrong channels here and introduce new programs on the first working NPC.
const material = makeInkMaterial();
const up = new THREE.Vector3(0, 1, 0);

export class ResidentWork {
  readonly root = new THREE.Group();
  private handle = new THREE.Mesh(workGeometry.farm.handle, material);
  private head = new THREE.Mesh(workGeometry.farm.head, material);
  private line = new THREE.Mesh(workGeometry.fish.line, material);
  private bobber = new THREE.Mesh(workGeometry.fish.bobber, material);
  private readonly basis = new THREE.Matrix4();
  private grip = new THREE.Vector3();
  private tip = new THREE.Vector3();
  private delta = new THREE.Vector3();
  private hand?: THREE.Object3D;

  private readonly arms: { hand: THREE.Object3D; joints: THREE.Object3D[]; front: boolean }[] = [];
  private readonly base = new Map<THREE.Object3D, THREE.Quaternion>();
  private posed = false;
  private torso?: THREE.Object3D;
  private readonly target = new THREE.Vector3();
  private readonly pivot = new THREE.Vector3();
  private readonly from = new THREE.Vector3();
  private readonly towards = new THREE.Vector3();
  private readonly rotation = new THREE.Quaternion();
  private readonly inverse = new THREE.Quaternion();
  private readonly parent = new THREE.Quaternion();

  constructor(model: THREE.Object3D) {
    const bones = new Map<string, THREE.Object3D>();
    model.traverse(node => bones.set(node.name.toLowerCase().replace(/[_.]/g, ''), node));
    this.torso = bones.get('abdomen') ?? bones.get('spine');
    if (this.torso) this.base.set(this.torso, new THREE.Quaternion());
    for (const side of ['r', 'l']) {
      const hand = bones.get('handslot' + side) ?? bones.get('fist' + side) ?? bones.get('hand' + side);
      if (side === 'r') this.hand = hand ?? bones.get('righthand');
      const elbow = bones.get('lowerarm' + side), shoulder = bones.get('upperarm' + side);
      if (!hand || !elbow || !shoulder) continue;
      this.arms.push({ hand, joints: [elbow, shoulder], front: side === 'l' });
      for (const joint of [elbow, shoulder]) this.base.set(joint, new THREE.Quaternion());
    }
    this.root.add(this.handle, this.head, this.line, this.bobber);
  }

  resetPose() {
    if (!this.posed) return;
    for (const [joint, rotation] of this.base) joint.quaternion.copy(rotation);
    this.posed = false;
  }

  private rotateWorld(joint: THREE.Object3D) {
    joint.parent!.getWorldQuaternion(this.parent);
    this.rotation.premultiply(this.inverse.copy(this.parent).invert()).multiply(this.parent);
    joint.quaternion.premultiply(this.rotation);
  }

  private hoe(clock: number, actor: THREE.Group, ground?: (x: number, z: number) => number) {
    const phase = (clock % 2.65) / 2.65;
    const ease = THREE.MathUtils.smoothstep;
    const lift = ease(phase, 0, 0.40) * (1 - ease(phase, 0.44, 0.61));
    const pull = ease(phase, 0.62, 0.84) * (1 - ease(phase, 0.84, 1));
    // Anchor the rear binding in front of the ribs. A fixed tip would carry the
    // hand through the torso as the shaft passes through horizontal.
    const height = this.shoulderHeight(actor) - 0.112 + 0.064 * lift;
    const rise = 0.20 + 1.09 * lift;
    const pitch = Math.asin(THREE.MathUtils.clamp((rise - height) / 1.18, -0.95, 0.95));
    const yaw = 1.10;
    this.delta.set(Math.sin(yaw) * Math.cos(pitch), Math.sin(pitch), Math.cos(yaw) * Math.cos(pitch));
    this.tip.set(-0.23, height, 0.215 - 0.065 * pull).addScaledVector(this.delta, 1.18);
    actor.localToWorld(this.target.copy(this.tip));
    const floor = ground?.(this.target.x, this.target.z);
    if (Number.isFinite(floor)) this.tip.y += (floor! - actor.getWorldPosition(this.pivot).y) * (1 - lift);
    this.handle.position.copy(this.tip).addScaledVector(this.delta, -HOE_LENGTH / 2);
    this.handle.quaternion.setFromUnitVectors(up, this.delta);
    this.handle.scale.set(1, HOE_LENGTH, 1);
    this.head.rotation.set(0.22 - lift * 1.15, yaw, 0, 'YXZ');
    this.head.scale.set(1, 0.20, 1);
    this.head.position.set(0, -0.09, 0).applyQuaternion(this.head.quaternion).add(this.tip);

    if (this.torso) {
      this.from.set(1, 0, 0).transformDirection(actor.matrixWorld);
      this.rotation.setFromAxisAngle(this.from, 0.32 + 0.08 * (1 - lift));
      this.rotateWorld(this.torso);
    }
    this.hold(actor, this.tip, -1.18, -0.76);
  }

  private hold(actor: THREE.Group, point: THREE.Vector3, back: number, front?: number) {
    for (const arm of this.arms) {
      const offset = arm.front ? front : back;
      if (offset === undefined) continue;
      this.target.copy(point).addScaledVector(this.delta, offset);
      actor.localToWorld(this.target);
      for (let pass = 0; pass < 7; pass++) for (const joint of arm.joints) {
        joint.getWorldPosition(this.pivot);
        arm.hand.getWorldPosition(this.from).sub(this.pivot).normalize();
        this.towards.subVectors(this.target, this.pivot).normalize();
        this.rotation.setFromUnitVectors(this.from, this.towards);
        this.rotateWorld(joint);
      }
    }
  }

  private shoulderHeight(actor: THREE.Group) {
    const shoulder = this.arms[0]?.joints[1];
    return shoulder ? actor.worldToLocal(shoulder.getWorldPosition(this.pivot)).y : 1.073;
  }

  private fish(clock: number, actor: THREE.Group) {
    const tide = Math.sin(clock * 0.85);
    const pitch = 0.30 + 0.072 * tide;
    // Measure the rear hand below the shoulder so shorter villagers can reach the fore grip.
    const height = this.shoulderHeight(actor) - 0.138;
    this.grip.set(-0.085, height + 0.018 * tide, 0.20);
    if (!this.arms.length && this.hand) actor.worldToLocal(this.hand.getWorldPosition(this.grip));
    this.handle.position.copy(this.grip);
    this.handle.rotation.set(Math.PI / 2 - pitch, 0.53, 0, 'YXZ');
    this.handle.scale.setScalar(1);
    this.delta.copy(up).applyQuaternion(this.handle.quaternion);
    this.hold(actor, this.grip, 0, 0.22);
    this.tip.set(0, ROD_LENGTH, ROD_EYE).applyQuaternion(this.handle.quaternion).add(this.grip);

    // Measure in the actor's local frame, including a parent translation at the riverbank.
    const level = WATER_LEVEL - actor.getWorldPosition(this.pivot).y;
    this.bobber.position.set(1.13 + 0.026 * Math.sin(clock * 1.25), level + 0.015 * Math.sin(clock * 2), 2.84);
    this.delta.copy(this.bobber.position).addScaledVector(up, FLOAT_EYE).sub(this.tip);
    this.line.position.copy(this.tip);
    this.line.scale.set(1, this.delta.length(), 1);
    this.delta.normalize();
    // The line's bowed middle hangs below the chord between the two eyes.
    this.from.crossVectors(this.delta, up).normalize();
    this.towards.crossVectors(this.from, this.delta);
    this.line.quaternion.setFromRotationMatrix(this.basis.makeBasis(this.from, this.delta, this.towards));
  }

  update(task: NonNullable<ActivitySite['task']>, clock: number, actor: THREE.Group, ground?: (x: number, z: number) => number) {
    this.root.visible = true;
    this.resetPose();
    this.handle.geometry = workGeometry[task].handle;
    this.head.visible = task !== 'fish';
    this.line.visible = this.bobber.visible = task === 'fish';
    if (task !== 'fish') this.head.geometry = workGeometry[task].head;
    for (const [joint, rotation] of this.base) rotation.copy(joint.quaternion);
    this.posed = true;
    if (task === 'farm') return this.hoe(clock, actor, ground);
    if (task === 'fish') return this.fish(clock, actor);

    const swing = Math.sin(clock * 3.8);
    const pitch = 0.15 + 0.81 * swing;
    this.grip.set(-0.28, this.shoulderHeight(actor) - 0.09 + 0.09 * swing, 0.265 - 0.045 * swing);
    this.hold(actor, this.grip, 0);
    // Use the solved hand even if a short arm cannot reach the exact target.
    if (this.hand) actor.worldToLocal(this.hand.getWorldPosition(this.grip));
    const length = 1.18;
    this.delta.set(0, Math.sin(pitch), Math.cos(pitch));
    this.handle.position.copy(this.grip).addScaledVector(this.delta, length / 2 - 0.15);
    this.handle.scale.set(1, length, 1);
    this.handle.quaternion.setFromUnitVectors(up, this.delta);
    this.head.position.copy(this.grip).addScaledVector(this.delta, length - 0.15);
    this.head.quaternion.copy(this.handle.quaternion);
    this.head.scale.setScalar(1);
  }
}
