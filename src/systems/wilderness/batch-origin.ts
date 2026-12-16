import type { Mesh } from 'three';

/** Terrain and plant batches only move when placed or recycled. Keep world
 * updates enabled so parent transforms and shadow passes still see the move. */
export function setBatchOrigin(mesh: Mesh, x: number, z: number): void {
  mesh.position.set(x, 0, z);
  mesh.matrixAutoUpdate = false;
  mesh.updateMatrix();
}
