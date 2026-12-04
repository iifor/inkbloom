import * as THREE from 'three';
import { sampleSolePose, type SolePose } from './sole-pose';

/** Cache only the boot vertices; checking the full skinned character each frame is expensive. */
export class SoleSupport {
  private readonly samples: {
    mesh: THREE.Mesh;
    vertices: { index: number; influences: { weight: number; matrix: THREE.Matrix4 }[] }[];
  }[] = [];
  private readonly palettes = new Map<THREE.Skeleton, Map<number, THREE.Matrix4>>();
  private readonly point = new THREE.Vector3();
  private readonly base = new THREE.Vector3();
  private readonly skinToWorld = new THREE.Matrix4();

  constructor(
    private readonly model: THREE.Object3D,
    pose: SolePose = sampleSolePose(model),
  ) {
    const { bounds } = pose;
    const ankle = bounds.min.y + (bounds.max.y - bounds.min.y) * 0.15;
    for (const { mesh, heights } of pose.meshes) {
      const positions = mesh.geometry.getAttribute('position');
      const skin = mesh.geometry.getAttribute('skinIndex');
      const weights = mesh.geometry.getAttribute('skinWeight');
      const indices: number[] = [];
      const seen = new Set<string>();
      for (let i = 0; i < positions.count; i++) {
        if (heights[i]! > ankle) continue;
        const key = [
          positions.getX(i),
          positions.getY(i),
          positions.getZ(i),
          ...(skin
            ? [
                skin.getX(i),
                skin.getY(i),
                skin.getZ(i),
                skin.getW(i),
                weights.getX(i),
                weights.getY(i),
                weights.getZ(i),
                weights.getW(i),
              ]
            : []),
        ].join(',');
        if (seen.has(key)) continue;
        seen.add(key);
        indices.push(i);
      }
      if (!indices.length) continue;
      let palette: Map<number, THREE.Matrix4> | undefined;
      if (mesh instanceof THREE.SkinnedMesh) {
        palette = this.palettes.get(mesh.skeleton);
        if (!palette) this.palettes.set(mesh.skeleton, (palette = new Map()));
      }
      const vertices = indices.map((index) => {
        const influences: { weight: number; matrix: THREE.Matrix4 }[] = [];
        if (palette) {
          for (let component = 0; component < 4; component++) {
            const weight = weights.getComponent(index, component);
            if (!weight) continue;
            const joint = skin.getComponent(index, component);
            let matrix = palette.get(joint);
            if (!matrix) palette.set(joint, (matrix = new THREE.Matrix4()));
            influences.push({ weight, matrix });
          }
        }
        return { index, influences };
      });
      this.samples.push({ mesh, vertices });
    }
  }

  /** Only settle a stationary grounded pose downward; moving poses retain their authored lift. */
  lift(floor: number, ground?: (x: number, z: number) => number, settle = false): number {
    this.model.updateWorldMatrix(true, false);
    // SkinnedMesh refreshes bindMatrixInverse in updateMatrixWorld, not updateWorldMatrix.
    this.model.updateMatrixWorld(true);
    // A boot's vertices usually share a few bones. Compute each bone offset once
    // per pose, rather than repeating the same matrix product for every vertex.
    for (const [skeleton, palette] of this.palettes)
      for (const [index, matrix] of palette)
        matrix.multiplyMatrices(skeleton.bones[index]!.matrixWorld, skeleton.boneInverses[index]!);
    let lift = -Infinity;
    for (const { mesh, vertices } of this.samples) {
      if (!mesh.visible) continue;
      const skinned = mesh instanceof THREE.SkinnedMesh;
      // The inverse bind and mesh-to-world transforms are identical for every boot
      // vertex. Compose them once, keeping the same world-space contact samples.
      if (skinned) this.skinToWorld.multiplyMatrices(mesh.matrixWorld, mesh.bindMatrixInverse);
      for (const { index, influences } of vertices) {
        if (skinned) {
          // Keep Three's morph-target calculation, then apply the same skinning
          // formula using the shared offsets. Do not mutate the renderer's palette.
          THREE.Mesh.prototype.getVertexPosition.call(mesh, index, this.point);
          this.base.copy(this.point).applyMatrix4(mesh.bindMatrix);
          const { x, y, z } = this.base;
          let px = 0,
            py = 0,
            pz = 0;
          for (const { weight, matrix } of influences) {
            const e = matrix.elements;
            // Bone transforms are affine. Skin the point directly without copying
            // scratch vectors and dividing by the same homogeneous 1 per influence.
            px += weight * (e[0]! * x + e[4]! * y + e[8]! * z + e[12]!);
            py += weight * (e[1]! * x + e[5]! * y + e[9]! * z + e[13]!);
            pz += weight * (e[2]! * x + e[6]! * y + e[10]! * z + e[14]!);
          }
          this.point.set(px, py, pz).applyMatrix4(this.skinToWorld);
        } else mesh.getVertexPosition(index, this.point).applyMatrix4(mesh.matrixWorld);
        const terrain = ground?.(this.point.x, this.point.z) ?? floor;
        // A cliff or tall object beyond stepping reach must not hoist the character onto it.
        const support = terrain <= floor + 0.55 ? Math.max(floor, terrain) : floor;
        lift = Math.max(lift, support - this.point.y);
      }
    }
    return Number.isFinite(lift) ? Math.max(settle ? -0.18 : 0, lift) : 0;
  }
}
