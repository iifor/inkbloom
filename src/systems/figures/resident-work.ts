import * as THREE from 'three';
import type { ActivitySite } from '@/world/city/resident-routine';
import { WATER_LEVEL } from '@/world/wilderness/generator';
import { color, type ColorKey } from '@/content/palette';
import { makeInkMaterial } from '@/engine/render/ink-material';

function painted(shape: THREE.BufferGeometry, pigment: ColorKey): THREE.BufferGeometry {
  const count = shape.getAttribute('position').count;
  shape.setAttribute(
    'aColor',
    new THREE.Float32BufferAttribute(new Float32Array(count).fill(color(pigment)), 1),
  );
  shape.setAttribute(
    'aSurface',
    new THREE.Float32BufferAttribute(new Float32Array(count).fill(-2), 1),
  );
  shape.setAttribute('aPane', new THREE.Float32BufferAttribute(new Float32Array(count * 2), 2));
  return shape;
}

// Work props go through the same G-buffer as the village. Standard/basic RGB materials
// both encode the wrong channels here and introduce new programs on the first working NPC.
const material = makeInkMaterial();
const shaft = painted(new THREE.CylinderGeometry(1, 1, 1, 7), 'brown');
const blade = painted(new THREE.BoxGeometry(1, 1, 1), 'charcoal');
const float = painted(new THREE.SphereGeometry(1, 8, 6), 'clayTile');
const thread = painted(new THREE.CylinderGeometry(1, 1, 1, 7), 'cream');
const up = new THREE.Vector3(0, 1, 0);

export class ResidentWork {
  readonly root = new THREE.Group();
  private handle = new THREE.Mesh(shaft, material);
  private head = new THREE.Mesh(blade, material);
  private line = new THREE.Mesh(thread, material);
  private bobber = new THREE.Mesh(float, material);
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
      const elbow = bones.get('lowerarm' + side), shoulder = bones.get('upperarm' + side);
      if (!hand || !elbow || !shoulder) continue;
      this.arms.push({ hand, joints: [elbow, shoulder], front: side === 'l' });
      for (const joint of [elbow, shoulder]) this.base.set(joint, new THREE.Quaternion());
    }
    model.traverse(node => {
      if (!this.hand && /^(handslot[.]r|fist[_.]r|hand[_.]r|righthand)$/i.test(node.name)) this.hand = node;
    });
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
    this.resetPose();
    for (const [joint, rotation] of this.base) rotation.copy(joint.quaternion);
    this.posed = true;
    const phase = (clock % 2.65) / 2.65;
    const ease = THREE.MathUtils.smoothstep;
    const lift = ease(phase, 0, 0.40) * (1 - ease(phase, 0.44, 0.61));
    const pull = ease(phase, 0.62, 0.84) * (1 - ease(phase, 0.84, 1));
    const reach = 0.91 - 0.16 * pull;
    this.target.set(0.39, 0, reach);
    actor.localToWorld(this.target);
    const height = ground?.(this.target.x, this.target.z);
    const floor = Number.isFinite(height) ? height! - actor.getWorldPosition(this.pivot).y : 0;
    const pitch = -0.70 + 1.12 * lift;
    this.delta.set(0.42 * Math.cos(pitch), Math.sin(pitch), Math.sqrt(1 - 0.42 ** 2) * Math.cos(pitch));
    this.tip.set(0.39, floor + 0.20 + 1.09 * lift, reach);
    this.handle.position.copy(this.tip).addScaledVector(this.delta, -0.67);
    this.handle.quaternion.setFromUnitVectors(up, this.delta);
    this.handle.scale.set(0.026, 1.34, 0.026);
    this.head.visible = true;
    this.head.rotation.x = 0.22 - lift * 1.15;
    this.head.scale.set(0.235, 0.20, 0.047);
    this.head.position.set(0, -0.09, 0).applyQuaternion(this.head.quaternion).add(this.tip);
    this.line.visible = this.bobber.visible = false;

    if (this.torso) {
      this.from.set(1, 0, 0).transformDirection(actor.matrixWorld);
      this.rotation.setFromAxisAngle(this.from, 0.13 + 0.30 * (1 - lift));
      this.rotateWorld(this.torso);
    }
    for (const arm of this.arms) {
      this.target.copy(this.tip).addScaledVector(this.delta, arm.front ? -0.76 : -1.18);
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

  update(task: NonNullable<ActivitySite['task']>, clock: number, actor: THREE.Group, ground?: (x: number, z: number) => number) {
    this.root.visible = true;
    if (task === 'farm') return this.hoe(clock, actor, ground);
    this.resetPose();
    const fishing = task === 'fish';
    if (this.hand) actor.worldToLocal(this.hand.getWorldPosition(this.grip));
    else this.grip.set(-0.31, 0.92, 0.18);
    const swing = Math.sin(clock * (fishing ? 0.85 : 3.8));
    const pitch = fishing ? 0.32 + 0.12 * swing : 0.1 + 0.95 * swing;
    const length = fishing ? 2.2 : 1.18;
    this.delta.set(0, Math.sin(pitch), Math.cos(pitch));
    this.tip.copy(this.grip).addScaledVector(this.delta, length);
    this.handle.position.copy(this.grip).lerp(this.tip, 0.5);
    this.handle.scale.set(fishing ? 0.016 : 0.028, length, fishing ? 0.016 : 0.028);
    this.handle.quaternion.setFromUnitVectors(up, this.delta);
    this.head.visible = !fishing;
    this.line.visible = this.bobber.visible = fishing;
    if (!fishing) {
      this.head.position.copy(this.tip);
      this.head.rotation.x = -pitch;
      this.head.scale.set(0.09, 0.27, 0.24);
      return;
    }
    this.bobber.position.set(0, WATER_LEVEL - actor.position.y + 0.035 * Math.sin(clock * 2), 2.8);
    this.bobber.scale.set(0.045, 0.075, 0.045);
    this.delta.subVectors(this.bobber.position, this.tip);
    this.line.position.copy(this.tip).addScaledVector(this.delta, 0.5);
    this.line.scale.set(0.005, this.delta.length(), 0.005);
    this.line.quaternion.setFromUnitVectors(up, this.delta.normalize());
  }
}
