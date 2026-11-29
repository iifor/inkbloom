import * as THREE from 'three';
import type { ActivitySite } from '@/world/city/resident-routine';
import { WATER_LEVEL } from '@/world/wilderness/generator';

const shaft = new THREE.CylinderGeometry(1, 1, 1, 7);
const blade = new THREE.BoxGeometry(1, 1, 1);
const float = new THREE.SphereGeometry(1, 8, 6);
const wood = new THREE.MeshStandardMaterial({ color: 0x81522e });
const iron = new THREE.MeshStandardMaterial({ color: 0x596268 });
const cork = new THREE.MeshStandardMaterial({ color: 0xb65038 });
const thread = new THREE.MeshBasicMaterial({ color: 0xbec7bf });
const up = new THREE.Vector3(0, 1, 0);

export class ResidentWork {
  readonly root = new THREE.Group();
  private handle = new THREE.Mesh(shaft, wood);
  private head = new THREE.Mesh(blade, iron);
  private line = new THREE.Mesh(shaft, thread);
  private bobber = new THREE.Mesh(float, cork);
  private grip = new THREE.Vector3();
  private tip = new THREE.Vector3();
  private delta = new THREE.Vector3();
  private hand?: THREE.Object3D;

  constructor(model: THREE.Object3D) {
    model.traverse(node => {
      if (!this.hand && /^(handslot[.]r|fist[_.]r|hand[_.]r|righthand)$/i.test(node.name)) this.hand = node;
    });
    this.root.add(this.handle, this.head, this.line, this.bobber);
  }

  update(task: NonNullable<ActivitySite['task']>, clock: number, actor: THREE.Group) {
    this.root.visible = true;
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
      this.head.scale.set(task === 'farm' ? 0.26 : 0.09, 0.27, task === 'farm' ? 0.06 : 0.24);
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
