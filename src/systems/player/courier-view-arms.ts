import * as THREE from 'three';
import { defaultLook, type Look } from '@/content/characters';
import { CourierActor } from '@/systems/figures/quaternius-courier';
import { reach } from '@/systems/figures/arm-ik';
import { modelBrush } from '@/systems/tools/viewmodels';
import type { WeaponKey } from '@/content/weapons';

type Grip = { at: readonly [number, number, number]; turn: readonly [number, number, number] };

const palmWidths = new WeakMap<THREE.Object3D, number>();
/** Measure the authored glove (including fingers) once per model template. */
function palmWidth(source: THREE.Object3D): number {
  const cached = palmWidths.get(source);
  if (cached !== undefined) return cached;
  source.updateWorldMatrix(true, true);
  const hand = new Set<THREE.Object3D>();
  source.getObjectByName('hand_r')?.traverse((node) => hand.add(node));
  const box = new THREE.Box3();
  const point = new THREE.Vector3();
  source.traverse((mesh) => {
    if (!(mesh instanceof THREE.SkinnedMesh)) return;
    const joints = mesh.geometry.getAttribute('skinIndex');
    const weights = mesh.geometry.getAttribute('skinWeight');
    const palm = mesh.skeleton.bones.map((bone) => hand.has(bone));
    for (let i = 0; i < joints.count; i++) {
      let weight = 0;
      for (let j = 0; j < 4; j++)
        if (palm[joints.getComponent(i, j)]) weight += weights.getComponent(i, j);
      if (weight > 0.5) box.expandByPoint(mesh.getVertexPosition(i, point).applyMatrix4(mesh.matrixWorld));
    }
  });
  const width = box.getSize(point).toArray().sort((a, b) => a - b)[1]!;
  palmWidths.set(source, width);
  return width;
}

/** Store bone offsets relative to the arm rig before uploading them as 32-bit floats. */
function useLocalSkinning(model: THREE.Object3D, root: THREE.Group): void {
  const inverseRoot = new THREE.Matrix4();
  const offset = new THREE.Matrix4();
  model.traverse((mesh) => {
    if (!(mesh instanceof THREE.SkinnedMesh) || !mesh.visible) return;
    const skin = mesh.skeleton;
    skin.update = () => {
      inverseRoot.copy(root.matrixWorld).invert();
      for (let i = 0; i < skin.bones.length; i++) {
        offset
          .multiplyMatrices(inverseRoot, skin.bones[i]!.matrixWorld)
          .multiply(skin.boneInverses[i]!)
          .toArray(skin.boneMatrices, i * 16);
      }
      if (skin.boneTexture) skin.boneTexture.needsUpdate = true;
    };
    // Convert the rig-local palette back into mesh space just for this draw.
    const worldBindInverse = new THREE.Matrix4();
    mesh.onBeforeRender = () => {
      worldBindInverse.copy(mesh.bindMatrixInverse);
      mesh.bindMatrixInverse.multiply(root.matrixWorld);
    };
    mesh.onAfterRender = () => {
      mesh.bindMatrixInverse.copy(worldBindInverse);
    };
  });
}
/** Palm contact points in the actual first-person weapon geometry, clear of receivers/guards. */
const WEAPON_GRIPS: Record<WeaponKey, readonly [Grip, Grip]> = {
  katana: [
    { at: [0.005, 0.012, 0.09], turn: [-1.3, 0, Math.PI] },
    { at: [-0.005, 0.012, 0.22], turn: [-1.3, 0, Math.PI] },
  ],
  rifle: [
    { at: [0.005, -0.105, 0.08], turn: [1.6, 0, 0] },
    { at: [-0.015, -0.095, -0.17], turn: [0, 1.05, Math.PI / 2] },
  ],
  sniper: [
    { at: [0.005, -0.105, 0.09], turn: [1.6, 0, 0] },
    { at: [-0.015, -0.095, -0.17], turn: [0, 1.05, Math.PI / 2] },
  ],
  launcher: [
    { at: [0.005, -0.14, -0.01], turn: [1.9, 0, 0] },
    { at: [-0.015, -0.14, -0.2], turn: [0, 1.05, Math.PI / 2] },
  ],
  staff: [
    { at: [0, -0.285, 0.12], turn: [-2.2, 0, Math.PI] },
    { at: [0, -0.285, 0.32], turn: [-2.2, 0, Math.PI] },
  ],
};

/** Original character vertices and weights, cropped at the shoulders for the camera. */
export class CourierViewArms {
  readonly root = new THREE.Group();
  readonly actor: CourierActor;
  private readonly brush: THREE.Mesh;
  private brushAccent = defaultLook('courier').accent;
  private readonly target = new THREE.Vector3();
  private readonly contact = new THREE.Vector3();
  private readonly foreQ = new THREE.Quaternion();
  private readonly handQ = new THREE.Quaternion();
  private readonly turn = new THREE.Euler();
  private readonly wristTargets = [new THREE.Vector3(), new THREE.Vector3()];
  private readonly handTurns = [new THREE.Quaternion(), new THREE.Quaternion()];
  private readonly correction = new THREE.Vector3();
  private readonly twist = new THREE.Quaternion();
  private readonly pole = new THREE.Vector3();
  private grip = 0;
  private readonly compact: boolean;
  private readonly shoulderSetback: number;
  private readonly handClearance: number;

  constructor(source: THREE.Object3D, material: THREE.ShaderMaterial) {
    this.actor = new CourierActor(source, material);
    this.handClearance = THREE.MathUtils.clamp((palmWidth(source) - 0.115) * 1.5, 0, 0.24);
    this.compact = !!(
      source.getObjectByName('KayKitPlayerRig') || source.getObjectByName('QuaterniusResidentPlayer')
    );
    const { model, rig } = this.actor;
    // Long astronaut arms need the camera-space shoulders farther behind the tool.
    this.shoulderSetback = this.compact ? Math.max(0, rig.armLengths![0] - 0.25) : 0;
    // Retain the skeleton and the author's topology. Only the triangle index is cropped;
    // shared source geometry and the full third-person character remain untouched.
    // Follow each arm through its whole skeleton, including authored metacarpals.
    this.actor.retainTriangles(['upperarm_l', 'upperarm_r'], (weight) => weight > 0.65, true);
    rig.hips.position.set(0, 0, 0);
    rig.torso.position.set(0, 0, 0);
    rig.armL.position.set(-0.34, -0.36, 0);
    rig.armR.position.set(0.34, -0.36, 0);
    this.brush = new THREE.Mesh(modelBrush(this.brushAccent), material);
    this.brush.scale.setScalar(0.68);
    this.brush.frustumCulled = false;
    rig.props.brush.node.add(this.brush);
    this.root.name = 'courier-model-arms';
    this.root.add(rig.root, model);
    useLocalSkinning(model, this.root);
  }

  /** Solve the wrist separately from the long palm so the fingers stay on their grip. */
  private wrist(side: 'L' | 'R', target: THREE.Vector3, orientation: THREE.Quaternion): void {
    const r = this.actor.rig;
    const sign = side === 'R' ? 1 : -1;
    const arm = r[`arm${side}`],
      fore = r[`fore${side}`],
      palm = r[`palm${side}`];
    this.pole
      .set(0, -1, 0)
      .applyQuaternion(orientation)
      .multiplyScalar(-r.armLengths![1])
      .add(target)
      .sub(arm.position);
    reach(arm, fore, sign, this.target.copy(target), r.armLengths, this.pole);
    this.foreQ.copy(arm.quaternion).multiply(fore.quaternion).invert();
    palm.quaternion.copy(this.foreQ).multiply(orientation);
    // Pronation belongs to the forearm; leaving all of it in the wrist visibly corkscrews
    // the hand even though its grip position is correct. Swing/twist decomposition about Y.
    this.twist.set(0, palm.quaternion.y, 0, palm.quaternion.w).normalize();
    fore.quaternion.multiply(this.twist);
    this.foreQ.copy(arm.quaternion).multiply(fore.quaternion).invert();
    palm.quaternion.copy(this.foreQ).multiply(orientation);
    palm.position.copy(r.gripOffset!);
    palm.position.x *= sign;
    palm.position.applyQuaternion(palm.quaternion);
    palm.position.y -= r.armLengths![1];
  }

  /** Both grips follow the same weapon transform, including recoil and the forward cut. */
  holdWeapon(look: Look, weapon: THREE.Object3D, key: WeaponKey): void {
    this.brush.visible = false;
    const r = this.actor.rig;
    const grips = WEAPON_GRIPS[key];
    // Match the character's one-handed sword/staff stance. Long firearms use a support hand.
    const count = key === 'rifle' || key === 'sniper' || key === 'launcher' ? 2 : 1;
    const setback = this.shoulderSetback;
    // A two-handed tool has to span the gloves as well as both contact points.
    const toolScale = this.compact ? Math.min(1, 0.68 + (count === 2 ? setback * 1.4 : 0)) : 1;
    weapon.scale.setScalar(toolScale);
    const shoulderX = (this.compact ? 0.2 : 0.26) + setback * 0.65;
    r.armL.position.set(-shoulderX, -0.36 - setback * 0.3, -0.04 + setback * 1.3);
    r.armR.position.set(shoulderX, r.armL.position.y, r.armL.position.z);
    for (let i = 0; i < count; i++) {
      const sign = i === 0 ? 1 : -1;
      const grip = grips[i]!;
      const q = this.handTurns[i]!.setFromEuler(this.turn.set(...grip.turn)).premultiply(weapon.quaternion);
      this.contact.copy(r.gripOffset!);
      this.contact.x *= sign;
      this.contact.applyQuaternion(q);
      this.wristTargets[i]!.set(...grip.at)
        .multiply(weapon.scale)
        .applyQuaternion(weapon.quaternion)
        .sub(this.contact);
    }
    // Move the entire weapon into the intersection of both arms' reach, rather than
    // stretching an arm or leaving a floating hand during the extreme cut/reload poses.
    const reachLength = r.armLengths![0] + r.armLengths![1] - 0.012;
    for (let pass = 0; pass < 12; pass++)
      for (let i = 0; i < count; i++) {
        const arm = i === 0 ? r.armR : r.armL;
        this.correction.copy(weapon.position).add(this.wristTargets[i]!).sub(arm.position);
        const distance = this.correction.length();
        if (distance > reachLength)
          weapon.position.addScaledVector(this.correction, (reachLength - distance) / distance);
      }
    for (let i = 0; i < count; i++) {
      this.wristTargets[i]!.add(weapon.position);
      this.wrist(i === 0 ? 'R' : 'L', this.wristTargets[i]!, this.handTurns[i]!);
    }
    if (count === 1) {
      this.contact.set(-0.3, -0.45, -0.29);
      this.handQ.setFromEuler(this.turn.set(1.4, 0, -0.1));
      this.wrist('L', this.contact, this.handQ);
    }
    this.actor.applyRig(
      look,
      key === 'katana' || key === 'staff' ? 1 : 0.9,
      count === 1 ? 0.2 : key === 'katana' || key === 'staff' ? 1 : 0.65,
    );
  }

  /** Preserve the swimming rhythm but fit it to the original character's arm lengths. */
  swim(look: Look, hands: readonly { side: number; hand: THREE.Object3D; grip: THREE.Vector3 }[]): void {
    this.brush.visible = false;
    const r = this.actor.rig;
    for (const { side, hand } of hands) {
      const arm = side === 1 ? r.armR : r.armL;
      arm.position.set(side * 0.22, -0.24, -0.04);
      this.contact.set(
        side * (0.11 + Math.abs(hand.position.x) * 0.72),
        hand.position.y,
        hand.position.z * 0.7,
      );
      // The imported palm runs down -Y with its palm normal inward. Convert to fingers
      // forward, palm down, then follow the catch/pull/recovery orientation.
      this.handQ
        .setFromEuler(this.turn.set(0, (side * Math.PI) / 2, (side * Math.PI) / 2))
        .premultiply(hand.quaternion);
      this.wrist(side === 1 ? 'R' : 'L', this.contact, this.handQ);
    }
    this.actor.applyRig(
      look,
      hands.find((h) => h.side === 1)!.grip.x * 0.65,
      hands.find((h) => h.side === -1)!.grip.x * 0.65,
    );
  }

  update(
    dt: number,
    look: Look,
    left: THREE.Object3D,
    right: THREE.Object3D,
    brush: boolean,
    open: boolean,
    paintColor = look.accent,
  ): void {
    this.grip = THREE.MathUtils.damp(this.grip, brush && !open ? 1 : 0, 18, dt);
    const r = this.actor.rig;
    const [upper, lower] = r.armLengths!;
    // Block palms and the platformer's boxing gloves need more space in front of the lens.
    const wideHands = look.character.startsWith('cube/') || look.character === 'platformer/Character';
    const depth = Math.max(wideHands ? 0.14 : 0, this.handClearance);
    this.brush.scale.setScalar(wideHands ? 0.85 : 0.68);
    for (const side of ['L', 'R'] as const) {
      const sign = side === 'R' ? 1 : -1;
      const anchor = side === 'R' ? right : left;
      const arm = r[`arm${side}`],
        fore = r[`fore${side}`],
        palm = r[`palm${side}`];
      // Grip targets use the existing gait and painting motion; the elbow and wrist now
      // articulate on the real model instead of rotating a single merged hand shape.
      arm.position.set(sign * (0.34 + this.shoulderSetback * 0.4), -0.36, this.shoulderSetback - depth);
      const desired = anchor.position;
      this.foreQ.copy(arm.quaternion).multiply(fore.quaternion);
      for (let i = 0; i < 4; i++) {
        this.contact.set(r.gripOffset!.x * sign, 0, r.gripOffset!.z).applyQuaternion(this.foreQ);
        this.target.set(desired.x * 0.88, desired.y - 0.07, desired.z - depth).sub(this.contact);
        reach(arm, fore, sign, this.target, [upper, lower - r.gripOffset!.y]);
        this.foreQ.copy(arm.quaternion).multiply(fore.quaternion);
      }
      palm.quaternion.identity();
      palm.position.set(r.gripOffset!.x * sign, -lower + r.gripOffset!.y, r.gripOffset!.z);
      if (side === 'R') {
        const prop = r.props.brush.node;
        prop.position.set(0, -upper, 0).applyQuaternion(arm.quaternion).add(arm.position);
        prop.position.add(this.contact.copy(palm.position).applyQuaternion(this.foreQ));
        prop.quaternion.copy(this.foreQ);
      }
    }
    this.brush.visible = brush && !open;
    if (this.brush.visible && this.brushAccent !== paintColor) {
      this.brush.geometry.dispose();
      this.brushAccent = paintColor;
      this.brush.geometry = modelBrush(this.brushAccent);
    }
    this.actor.applyRig(look, open ? 0.04 : THREE.MathUtils.lerp(0.2, 1, this.grip), open ? 0.04 : 0.2);
  }

  brushTip(out: THREE.Vector3): THREE.Vector3 {
    return this.brush.localToWorld(out.set(0, 0, -0.505));
  }

  dispose(): void {
    this.root.removeFromParent();
    this.brush.geometry.dispose();
    this.actor.dispose();
  }
}
