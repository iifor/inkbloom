import * as THREE from 'three';

/** Cache only the boot vertices; checking the full skinned character each frame is expensive. */
export class SoleSupport {
  private readonly samples: { mesh: THREE.Mesh; indices: number[] }[] = [];
  private readonly point = new THREE.Vector3();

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
      if (indices.length) this.samples.push({ mesh, indices });
    });
  }

  /** Only settle a stationary grounded pose downward; moving poses retain their authored lift. */
  lift(floor: number, ground?: (x: number, z: number) => number, settle = false): number {
    this.model.updateWorldMatrix(true, false);
    // SkinnedMesh refreshes bindMatrixInverse in updateMatrixWorld, not updateWorldMatrix.
    this.model.updateMatrixWorld(true);
    let lift = -Infinity;
    for (const { mesh, indices } of this.samples) {
      if (!mesh.visible) continue;
      for (const i of indices) {
        mesh.getVertexPosition(i, this.point).applyMatrix4(mesh.matrixWorld);
        const terrain = ground?.(this.point.x, this.point.z) ?? floor;
        // A cliff or tall object beyond stepping reach must not hoist the character onto it.
        const support = terrain <= floor + 0.55 ? Math.max(floor, terrain) : floor;
        lift = Math.max(lift, support - this.point.y);
      }
    }
    return Number.isFinite(lift) ? Math.max(settle ? -0.18 : 0, lift) : 0;
  }
}
