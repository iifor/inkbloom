import * as THREE from 'three';
import { reach } from './arm-ik';
import type { Rig } from './player-rig';

/** Phases for the two oars. Opposed strokes let a rower turn in place. */
export interface RowingStroke {
  left: number;
  right: number;
}

export function oarPin(out: THREE.Vector3, side: number) {
  return out.set(side * 0.97, 0.40, -0.25);
}

export function oarGrip(out: THREE.Vector3, side: number, phase: number) {
  // The inboard handle moves around a fixed pin. Lifting it dips the blade.
  const sweep = 0.14 * Math.sin(phase);
  const tilt = 0.23 - 0.22 * Math.cos(phase);
  oarPin(out, side);
  out.x -= side * 0.75 * Math.cos(sweep) * Math.cos(tilt);
  out.y += 0.75 * Math.sin(tilt);
  out.z += 0.75 * Math.sin(sweep) * Math.cos(tilt);
  return out;
}

const target = new THREE.Vector3();
const wrist = new THREE.Vector3();
const offset = new THREE.Vector3();
const armRotation = new THREE.Quaternion();
export function rowHands(r: Rig, stroke: RowingStroke) {
  r.torso.rotation.x = -r.hips.rotation.x + 0.08 * (Math.sin(stroke.left) + Math.sin(stroke.right));
  r.head.rotation.x = -0.06;
  r.root.updateMatrixWorld(true);
  for (const side of ['L', 'R'] as const) {
    const sign = side === 'L' ? -1 : 1;
    oarGrip(target, sign, side === 'L' ? stroke.left : stroke.right);
    r.torso.worldToLocal(r.root.localToWorld(target));
    const arm = r[`arm${side}`],
      fore = r[`fore${side}`];
    if (r.gripOffset && r.armLengths) {
      const [upper, lower] = r.armLengths;
      // Reach to the centre of the closed hand, including its offset from the wrist.
      armRotation.copy(arm.quaternion).multiply(fore.quaternion);
      for (let i = 0; i < 3; i++) {
        offset.set(sign * r.gripOffset.x, 0, r.gripOffset.z).applyQuaternion(armRotation);
        wrist.copy(target).sub(offset);
        reach(arm, fore, sign, wrist, [upper, lower - r.gripOffset.y]);
        armRotation.copy(arm.quaternion).multiply(fore.quaternion);
      }
      const palm = r[`palm${side}`];
      palm.position.set(sign * r.gripOffset.x, r.gripOffset.y - lower, r.gripOffset.z);
      palm.quaternion.identity();
    } else {
      reach(arm, fore, sign, target, r.armLengths);
    }
  }
}
