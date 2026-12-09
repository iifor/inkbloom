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
const palmDirection = new THREE.Vector3();
const down = new THREE.Vector3(0, -1, 0);
const palmCorrection = new THREE.Quaternion();
export function rowHands(r: Rig, stroke: RowingStroke) {
  r.torso.rotation.x = -r.hips.rotation.x + 0.08 * (Math.sin(stroke.left) + Math.sin(stroke.right));
  r.head.rotation.x = -0.06;
  r.root.updateMatrixWorld(true);
  if (r.gripOffset && r.armLengths) {
    const [upper, lower] = r.armLengths;
    const length = upper + Math.hypot(r.gripOffset.x, lower - r.gripOffset.y, r.gripOffset.z) - 0.001;
    let lean = 0;
    for (const side of ['L', 'R'] as const) {
      const shoulder = r[`arm${side}`].position;
      oarGrip(target, side === 'L' ? -1 : 1, side === 'L' ? stroke.left : stroke.right);
      r.torso.worldToLocal(r.root.localToWorld(target));
      const excess = shoulder.distanceToSquared(target) - length * length;
      if (excess <= 0) continue;
      // Pitch about the chest until the shoulder is within arm's reach of the handle.
      const sweep = Math.atan2(target.z, target.y) - Math.atan2(shoulder.z, shoulder.y);
      const radius = Math.hypot(shoulder.y, shoulder.z) * Math.hypot(target.y, target.z);
      if (radius < 1e-6) continue;
      const arc = Math.acos(THREE.MathUtils.clamp(Math.cos(sweep) + excess / (2 * radius), -1, 1));
      const pitch = Math.sign(sweep) * Math.max(0, Math.abs(sweep) - arc);
      if (Math.abs(pitch) > Math.abs(lean)) lean = pitch;
    }
    r.torso.rotation.x += THREE.MathUtils.clamp(lean, -0.55, 0.55);
  }
  for (const side of ['L', 'R'] as const) {
    const sign = side === 'L' ? -1 : 1;
    oarGrip(target, sign, side === 'L' ? stroke.left : stroke.right);
    r.torso.worldToLocal(r.root.localToWorld(target));
    const arm = r[`arm${side}`],
      fore = r[`fore${side}`];
    if (r.gripOffset && r.armLengths) {
      const [upper, lower] = r.armLengths;
      const palm = r[`palm${side}`];
      palm.position.set(sign * r.gripOffset.x, r.gripOffset.y - lower, r.gripOffset.z);
      palm.quaternion.identity();
      // The grip can sit off the forearm axis. Solve to the actual palm, then
      // rotate its authored offset onto the direction used by the two-bone solver.
      reach(arm, fore, sign, target, [upper, palm.position.length()]);
      palmCorrection.setFromUnitVectors(palmDirection.copy(palm.position).normalize(), down);
      fore.quaternion.multiply(palmCorrection);
    } else {
      reach(arm, fore, sign, target, r.armLengths);
    }
  }
}
