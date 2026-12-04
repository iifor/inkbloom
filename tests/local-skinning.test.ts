import { readFile } from 'node:fs/promises';
import * as THREE from 'three';
import { GLTFLoader } from 'three/examples/jsm/loaders/GLTFLoader.js';
import { expect, it } from 'vitest';
import { useLocalSkinning } from '@/engine/render/local-skinning';
import { makeInkMaterial } from '@/engine/render/ink-material';
import { CourierActor } from '@/systems/figures/quaternius-courier';
import { defaultLook, characterModelPath } from '@/content/characters';

it('preserves local bone offsets and restores CPU binding after drawing', () => {
  const root = new THREE.Group(),
    bone = new THREE.Bone();
  const a = new THREE.SkinnedMesh(),
    b = new THREE.SkinnedMesh();
  root.add(bone, a, b);
  root.updateMatrixWorld(true);
  const skin = new THREE.Skeleton([bone]);
  a.bind(skin);
  b.bind(skin);
  useLocalSkinning(root, root);
  skin.computeBoneTexture();
  root.position.set(1460970.1, 3, 6577.5);
  root.updateMatrixWorld(true);
  skin.update();
  bone.position.x = 0.001;
  root.updateMatrixWorld(true);
  skin.update();
  expect(skin.boneMatrices[12]).toBeCloseTo(0.001, 6);
  for (const mesh of [a, b]) {
    const before = mesh.bindMatrixInverse.clone();
    mesh.onBeforeRender(null!, null!, null!, mesh.geometry, mesh.material as THREE.Material, null!);
    expect(mesh.bindMatrixInverse.elements[12]).toBeCloseTo(0, 8);
    mesh.onAfterRender(null!, null!, null!, mesh.geometry, mesh.material as THREE.Material, null!);
    expect(mesh.bindMatrixInverse.equals(before)).toBe(true);
  }
  skin.dispose();
});

// Float-rounded matrix/vector operations along the GPU skinning/projection path.
function multiply(m: ArrayLike<number>, v: number[]): number[] {
  const f = Math.fround;
  return [0, 1, 2, 3].map((r) => {
    let result = 0;
    for (let c = 0; c < 4; c++) result = f(result + f(f(m[c * 4 + r]!) * v[c]!));
    return result;
  });
}

it('preserves sub-millimetre character motion at distant coordinates', async () => {
  const bytes = await readFile(new URL(`../public/${characterModelPath('casual')}`, import.meta.url));
  const source = (
    await new GLTFLoader().parseAsync(
      bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength),
      '',
    )
  ).scene;
  const material = makeInkMaterial({ cloth: true });
  const actors = [new CourierActor(source, material), new CourierActor(source, material)];
  const camera = new THREE.PerspectiveCamera();
  // Breathing is intentionally seeded by world x; retain the same phase.
  const offsets = [1460970.1 % (2 * Math.PI), 1460970.1];
  const sample = (actor: CourierActor, x: number, t: number) => {
    actor.pose(defaultLook('casual'), {
      x,
      y: 0,
      z: 6577.5,
      yaw: 0.3,
      pitch: 0,
      walk: t * 9,
      stride: 1.7,
      air: false,
      glide: false,
      hurt: 0,
      dying: -1,
      t,
    });
    actor.model.updateMatrixWorld(true);
    camera.position.set(x, 1, 6581);
    camera.updateMatrixWorld(true);
    const points: number[][] = [];
    actor.model.traverse((o) => {
      if (!(o instanceof THREE.SkinnedMesh)) return;
      o.skeleton.update();
      const { position, skinIndex, skinWeight } = o.geometry.attributes;
      o.onBeforeRender(null!, null!, camera, o.geometry, o.material, null!);
      const view = new THREE.Matrix4().multiplyMatrices(camera.matrixWorldInverse, o.matrixWorld);
      for (let i = 0; i < position!.count; i += 71) {
        const p = multiply(o.bindMatrix.elements, [
          position!.getX(i),
          position!.getY(i),
          position!.getZ(i),
          1,
        ]);
        const skinned = [0, 0, 0, 0];
        for (let j = 0; j < 4; j++) {
          const weight = skinWeight!.getComponent(i, j),
            index = skinIndex!.getComponent(i, j);
          if (!weight) continue;
          const q = multiply(o.skeleton.boneMatrices.subarray(index * 16, index * 16 + 16), p);
          for (let k = 0; k < 4; k++) skinned[k] = Math.fround(skinned[k]! + Math.fround(weight * q[k]!));
        }
        points.push(multiply(view.elements, multiply(o.bindMatrixInverse.elements, skinned)));
      }
      o.onAfterRender(null!, null!, camera, o.geometry, o.material, null!);
    });
    return points;
  };
  let worst = 0;
  try {
    for (let i = 0; i < 120; i++) {
      const [near, far] = actors.map((actor, j) => sample(actor, offsets[j]!, i / 60));
      for (let j = 0; j < near!.length; j++)
        worst = Math.max(worst, Math.hypot(...near![j]!.slice(0, 3).map((v, k) => v - far![j]![k]!)));
    }
    expect(worst).toBeLessThan(0.0001);
  } finally {
    actors.forEach((a) => a.dispose());
    material.dispose();
  }
});
