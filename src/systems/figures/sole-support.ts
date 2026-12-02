import * as THREE from 'three';

/** Cache only the boot vertices; checking the full skinned character each frame is expensive. */
export class SoleSupport {
  private readonly samples: {
    mesh: THREE.Mesh;
    vertices: { index: number; influences: { weight: number; matrix: THREE.Matrix4 }[] }[];
  }[] = [];
  private readonly palettes = new Map<THREE.Skeleton, Map<number, THREE.Matrix4>>();
  private readonly point = new THREE.Vector3();
  private readonly base = new THREE.Vector3();
  private readonly weighted = new THREE.Vector3();

  constructor(private readonly model: THREE.Object3D) {
    model.updateWorldMatrix(true, false);
    model.updateMatrixWorld(true);
    const bounds = new THREE.Box3().setFromObject(model, true);
    const ankle = bounds.min.y + (bounds.max.y - bounds.min.y) * 0.15;
    model.traverse((mesh) => {
      if (!(mesh instanceof THREE.Mesh)) return;
      const positions = mesh.geometry.getAttribute('position');
      const skin = mesh.geometry.getAttribute('skinIndex');
      const weights = mesh.geometry.getAttribute('skinWeight');
      const indices: number[] = [];
      const seen = new Set<string>();
      for (let i = 0; i < positions.count; i++) {
        mesh.getVertexPosition(i, this.point).applyMatrix4(mesh.matrixWorld);
        if (this.point.y > ankle) continue;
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
      if (!indices.length) return;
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
    });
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
      for (const { index, influences } of vertices) {
        if (mesh instanceof THREE.SkinnedMesh) {
          // Keep Three's morph-target calculation, then apply the same skinning
          // formula using the shared offsets. Do not mutate the renderer's palette.
          THREE.Mesh.prototype.getVertexPosition.call(mesh, index, this.point);
          this.base.copy(this.point).applyMatrix4(mesh.bindMatrix);
          this.point.set(0, 0, 0);
          for (const { weight, matrix } of influences)
            this.point.addScaledVector(this.weighted.copy(this.base).applyMatrix4(matrix), weight);
          this.point.applyMatrix4(mesh.bindMatrixInverse);
        } else mesh.getVertexPosition(index, this.point);
        this.point.applyMatrix4(mesh.matrixWorld);
        const terrain = ground?.(this.point.x, this.point.z) ?? floor;
        // A cliff or tall object beyond stepping reach must not hoist the character onto it.
        const support = terrain <= floor + 0.55 ? Math.max(floor, terrain) : floor;
        lift = Math.max(lift, support - this.point.y);
      }
    }
    return Number.isFinite(lift) ? Math.max(settle ? -0.18 : 0, lift) : 0;
  }
}
