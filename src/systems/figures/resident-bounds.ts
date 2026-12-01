import * as THREE from 'three';

/** Generous actor-space envelope for the resident rigs, including jumps and weapon swings.
 * A fixed envelope avoids skinning every vertex merely to decide whether to draw it.
 * Each render camera tests it independently, so offscreen villagers still cast shadows. */
export function residentBounds(root: THREE.Object3D, model: THREE.Object3D): void {
  root.updateWorldMatrix(true, true);
  const actorToMesh = new THREE.Matrix4();
  const envelope = new THREE.Sphere(new THREE.Vector3(0, 0.8, 0), 4);
  model.traverse((object) => {
    if (!(object instanceof THREE.Mesh)) return;
    if (object instanceof THREE.SkinnedMesh) {
      actorToMesh.copy(object.matrixWorld).invert().multiply(root.matrixWorld);
      object.boundingSphere = envelope.clone().applyMatrix4(actorToMesh);
    }
    object.frustumCulled = true;
  });
}
