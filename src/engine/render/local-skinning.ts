import * as THREE from 'three';

/** Keep GPU bone offsets small without changing CPU world-space picking and grounding. */
export function useLocalSkinning(model: THREE.Object3D, root: THREE.Object3D): void {
  const inverseRoot = new THREE.Matrix4();
  const offset = new THREE.Matrix4();
  model.traverse((mesh) => {
    if (!(mesh instanceof THREE.SkinnedMesh)) return;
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
    const worldBindInverse = new THREE.Matrix4();
    mesh.onBeforeRender = () => {
      worldBindInverse.copy(mesh.bindMatrixInverse);
      mesh.bindMatrixInverse.multiply(root.matrixWorld);
    };
    mesh.onAfterRender = () => mesh.bindMatrixInverse.copy(worldBindInverse);
  });
}
