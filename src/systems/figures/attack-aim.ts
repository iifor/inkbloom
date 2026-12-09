import { MathUtils, Matrix4, Mesh, Object3D, Quaternion, Vector3 } from 'three';
import { CONTACT_PHASE, DRAW_PHASE } from '@/content/attack-motion';

// Forward in the Ranger's Weapon.R socket, from the chord between the two
// bow tips toward the grip. The native bow is a rigid child of that socket.
const bowForward = new Vector3(0, 0.93, 0.36).normalize();
const elevation = (v: Vector3) => Math.atan2(v.y, Math.hypot(v.x, v.z));

// Rigid items ride the grip bone. Locate their working end once for each cloned
// rig, including GLBs whose vertices are quantized or split by material.
function weaponTip(item: Object3D): Object3D | undefined {
  const grip = item.parent;
  if (!grip) return;
  const point = new Vector3(), end = new Object3D();
  grip.updateWorldMatrix(true, true);
  const inverse = grip.matrixWorld.clone().invert(), toGrip = new Matrix4();
  let farthest = 0;
  item.traverse(mesh => {
    if (!(mesh instanceof Mesh)) return;
    toGrip.multiplyMatrices(inverse, mesh.matrixWorld);
    for (let i = 0; i < mesh.geometry.attributes.position.count; i++) {
      mesh.getVertexPosition(i, point);
      point.applyMatrix4(toGrip);
      if (point.lengthSq() > farthest) {
        farthest = point.lengthSq();
        end.position.copy(point);
      }
    }
  });
  if (!farthest) return;
  end.name = 'attack-tip';
  grip.add(end);
  return end;
}

/** Apply aim after the native clip and footwork have been sampled. Restore the
 * sampled transforms before the next mixer update, including on interruption. */
export class AttackAim {
  private readonly spine?: Object3D;
  private readonly elbow?: Object3D;
  private readonly shoulder?: Object3D;
  private readonly hand?: Object3D;
  private readonly stringHand?: Object3D;
  private readonly bow?: Object3D;
  private readonly tip?: Object3D;
  private readonly thrust: boolean;
  private readonly spinePose = new Quaternion();
  private readonly gripPose = new Quaternion();
  private readonly steeringGrip?: Object3D;
  private active = false;
  get releaseSocket(): Object3D | undefined { return this.bow ?? this.tip ?? this.hand; }
  private readonly origin = new Vector3();
  private readonly pivot = new Vector3();
  private readonly from = new Vector3();
  private readonly to = new Vector3();
  private readonly offset = new Vector3();
  private readonly axis = new Vector3();
  private readonly rotation = new Quaternion();
  private readonly parentRotation = new Quaternion();
  private readonly twist = new Quaternion();
  private readonly distant = new Vector3();

  /** Remote players transmit a direction rather than the owner's local hit point. */
  alongView(x: number, y: number, z: number, yaw: number, pitch: number) {
    const flat = 45 * Math.cos(pitch);
    return this.distant.set(x - flat * Math.sin(yaw), y + 1.5 + 45 * Math.sin(pitch), z - flat * Math.cos(yaw));
  }

  constructor(model: Object3D) {
    const bone = (...names: string[]) => names.map(name => model.getObjectByName(name)).find(Boolean);
    this.spine = bone('spine', 'Abdomen');
    this.elbow = bone('lowerarmr', 'LowerArmR', 'LowerArm_R');
    this.shoulder = bone('upperarmr', 'UpperArmR', 'UpperArm_R');
    this.hand = bone('handr', 'FistR', 'Fist_R');
    this.stringHand = bone('FistL');
    this.bow = model.getObjectByName('Ranger_Bow')?.parent ?? undefined;
    const item = bone('Rogue_Dagger', 'Warrior_Sword', 'Cleric_Staff', 'Wizard_Staff', '2H_Staff', '1H_Sword', '1H_Axe');
    this.thrust = item?.name === 'Rogue_Dagger';
    if (item) this.tip = weaponTip(item);
    this.steeringGrip = this.bow ?? (this.thrust ? this.tip?.parent ?? undefined : undefined);
  }

  reset(): void {
    if (!this.active) return;
    this.spine!.quaternion.copy(this.spinePose);
    if (this.steeringGrip) this.steeringGrip.quaternion.copy(this.gripPose);
    this.active = false;
  }

  private rotate(node: Object3D, source: Vector3, desired: Vector3, weight: number): void {
    // Turn about the vertical first, then elevate in the resulting sight plane.
    // This preserves roll rather than rolling a sideways draw toward the target.
    const yaw = Math.atan2(desired.x, desired.z);
    const delta = yaw - Math.atan2(source.x, source.z);
    this.rotation.setFromAxisAngle(this.axis.set(0, 1, 0), weight * Math.atan2(Math.sin(delta), Math.cos(delta)));
    this.axis.set(Math.cos(yaw), 0, -Math.sin(yaw));
    this.rotation.premultiply(this.twist.setFromAxisAngle(this.axis, weight * (elevation(source) - elevation(desired))));
    node.parent!.getWorldQuaternion(this.parentRotation);
    this.rotation.multiply(this.parentRotation).premultiply(this.parentRotation.invert());
    node.quaternion.premultiply(this.rotation);
  }

  apply(target: Vector3, ranged: boolean, phase: number, drawing = false): void {
    if (!this.spine || !this.elbow || !this.hand || !this.shoulder) return;
    const release = 1 - MathUtils.smoothstep(phase, CONTACT_PHASE + 0.10, 1);
    const weight = drawing ? MathUtils.smoothstep(phase, 0, 0.6)
      : release * MathUtils.smoothstep(phase, 0, DRAW_PHASE);
    if (!weight) return;
    this.spinePose.copy(this.spine.quaternion);
    if (this.steeringGrip) this.gripPose.copy(this.steeringGrip.quaternion);
    this.active = true;
    const bow = ranged && this.stringHand ? this.bow : undefined;
    const tip = ranged ? this.releaseSocket! : this.hand;
    tip.getWorldPosition(this.origin);
    const base = bow ? this.stringHand! : ranged ? this.elbow : this.shoulder;
    const endpoint = ranged && !bow ? this.hand : tip;
    endpoint.getWorldPosition(this.from).sub(base.getWorldPosition(this.offset)).normalize();
    // Preserve the downward/upward arc of cuts. Centre their horizontal reach
    // on the contact beat; the anticipation and follow-through remain authored.
    if (!ranged) this.from.setY(0).normalize();
    this.spine.getWorldPosition(this.pivot);
    this.offset.subVectors(this.origin, this.pivot);
    this.to.subVectors(target, this.pivot);
    const along = this.offset.dot(this.from);
    const distance = Math.sqrt(Math.max(0, this.to.lengthSq() - this.offset.lengthSq() + along * along)) - along;
    this.from.multiplyScalar(Math.max(0, distance)).add(this.offset);
    if (this.from.lengthSq() < 1e-8 || this.to.lengthSq() < 1e-8) return;
    this.rotate(this.spine, this.from, this.to, weight);
    if (bow) {
      bow.getWorldQuaternion(this.rotation);
      this.from.copy(bowForward).applyQuaternion(this.rotation);
      this.to.subVectors(target, bow.getWorldPosition(this.origin));
      this.rotate(bow, this.from, this.to, weight);
    } else if (this.thrust && this.tip && this.steeringGrip) {
      // Point the dagger at contact without turning the torso through the full
      // angle between the native blade and the forearm.
      this.steeringGrip.getWorldPosition(this.origin);
      this.tip.getWorldPosition(this.from).sub(this.origin);
      this.to.subVectors(target, this.origin);
      this.rotate(this.steeringGrip, this.from, this.to, weight);
    }
  }
}
