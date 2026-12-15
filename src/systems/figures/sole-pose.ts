import * as THREE from 'three';
import { finishSteps } from '@/world/math/steps';

const fallPoint = new THREE.Vector3();

/** In a fall the support can be a shoulder, hood or back instead of a boot.
 * Measure only the visible skin, in the parent's units even during a dissolve. */
export function fallenLift(model: THREE.Object3D, floor: number, phase: number): number {
  model.updateWorldMatrix(true, false);
  model.updateMatrixWorld(true);
  const parent = model.parent;
  const scale = parent ? parent.matrixWorld.elements[5]! : 1;
  if (scale < 1e-5) return 0;
  const ground = (parent?.matrixWorld.elements[13] ?? 0) + floor * scale;
  let bottom = Infinity;
  model.traverseVisible(mesh => {
    if (!(mesh instanceof THREE.Mesh)) return;
    const count = mesh.geometry.getAttribute('position').count;
    for (let i = 0; i < count; i++) {
      mesh.getVertexPosition(i, fallPoint).applyMatrix4(mesh.matrixWorld);
      bottom = Math.min(bottom, fallPoint.y);
    }
  });
  if (!Number.isFinite(bottom)) return 0;
  const lift = (ground - bottom) / scale;
  // Keep airborne frames during the fall, then settle any remaining gap.
  return lift < 0 ? lift * THREE.MathUtils.smoothstep(phase, 0.75, 1) : lift;
}

export interface SolePose {
  readonly bounds: THREE.Box3;
  readonly meshes: readonly { mesh: THREE.Mesh; heights: Float64Array }[];
  /** The same boot indices survive a positive uniform scale and vertical translation. */
  readonly rescalable: boolean;
  readonly weightError: number;
}

/** Measure one pose once for both sizing and boot selection. Keep double precision at the
 * ankle threshold; scratch heights are released after SoleSupport keeps its boot indices. */
export function sampleSolePose(model: THREE.Object3D): SolePose {
  return finishSteps(sampleSolePoseSteps(model));
}

/** For a detached, stationary rig only. No pose may change between slices. */
export function* sampleSolePoseSteps(model: THREE.Object3D): Generator<void, SolePose> {
  model.updateWorldMatrix(true, false);
  model.updateMatrixWorld(true);
  const bounds = new THREE.Box3();
  const meshes: { mesh: THREE.Mesh; heights: Float64Array }[] = [];
  const members = new Set<THREE.Object3D>();
  model.traverse((object) => members.add(object));
  const point = new THREE.Vector3();
  let batch = 0;
  let weightError = 0,
    rescalable = true,
    otherGeometry = false;
  for (const object of members) {
    if (!(object instanceof THREE.Mesh)) {
      if ('geometry' in object) otherGeometry = true;
      continue;
    }
    const positions = object.geometry.getAttribute('position');
    const heights = new Float64Array(positions.count);
    const weights = object instanceof THREE.SkinnedMesh ? object.geometry.getAttribute('skinWeight') : null;
    if (
      object instanceof THREE.SkinnedMesh &&
      (object.bindMode !== THREE.AttachedBindMode || object.skeleton.bones.some((bone) => !members.has(bone)))
    )
      rescalable = false;
    if (object instanceof THREE.InstancedMesh) otherGeometry = true;
    for (let i = 0; i < positions.count; i++) {
      if (++batch === 512) {
        batch = 0;
        yield;
      }
      object.getVertexPosition(i, point).applyMatrix4(object.matrixWorld);
      heights[i] = point.y;
      bounds.expandByPoint(point);
      // Non-normalized weights can translate different vertices by different amounts.
      if (weights)
        weightError = Math.max(
          weightError,
          Math.abs(weights.getX(i) + weights.getY(i) + weights.getZ(i) + weights.getW(i) - 1),
        );
    }
    meshes.push({ mesh: object, heights });
  }
  // Match Three's bounds for uncommon non-mesh/instanced content; ordinary character
  // meshes have already supplied every point, including their current morph and skin pose.
  if (otherGeometry) bounds.setFromObject(model, true);
  return { bounds, meshes, rescalable: rescalable && !otherGeometry && weightError <= 1e-6, weightError };
}

/** Attached rigs follow the model's uniform fit. Float32 skin weights can sum to almost
 * one: under y' = scale*y + shift, their height error is at most |shift|*weightError.
 * Both a vertex and the ankle threshold can move by that amount. If any boot decision
 * is within this bound (plus rounding slack), use a fresh fitted measurement instead. */
export function canReuseSolePose(pose: SolePose, scale: number, shift: number): boolean {
  if (!pose.rescalable || !(scale > 0) || !Number.isFinite(scale + shift)) return false;
  const { min, max } = pose.bounds;
  const ankle = min.y + (max.y - min.y) * 0.15;
  const uncertainty =
    2 * ((Math.abs(shift) * pose.weightError) / scale + 1e-9 * Math.max(1, Math.abs(min.y), Math.abs(max.y)));
  for (const { heights } of pose.meshes)
    for (const y of heights) if (Math.abs(y - ankle) <= uncertainty) return false;
  return true;
}
