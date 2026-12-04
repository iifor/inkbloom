import * as THREE from 'three';
import { expect, it } from 'vitest';
import { SoleSupport } from '@/systems/figures/sole-support';

it.each([THREE.AttachedBindMode, THREE.DetachedBindMode])(
  'matches Three vertex skinning for moving, morphed boots in %s mode at distant coordinates',
  (bindMode) => {
    const model = new THREE.Group();
    const geometry = new THREE.BufferGeometry();
    geometry.setAttribute(
      'position',
      new THREE.Float32BufferAttribute(
        [-0.2, 0, -0.1, 0.2, 0, -0.1, -0.2, 0.02, 0.2, 0.2, 0.02, 0.2, 0, 2, 0],
        3,
      ),
    );
    geometry.setAttribute(
      'skinIndex',
      new THREE.Uint16BufferAttribute([0, 1, 0, 0, 0, 1, 0, 0, 0, 1, 0, 0, 0, 1, 0, 0, 0, 1, 0, 0], 4),
    );
    // Also exercise non-unit weights: their translation must not be normalized away.
    geometry.setAttribute(
      'skinWeight',
      new THREE.Float32BufferAttribute(
        [0.7, 0.3, 0, 0, 0.25, 0.75, 0, 0, 0.6, 0.39, 0, 0, 0.2, 0.8, 0, 0, 1, 0, 0, 0],
        4,
      ),
    );
    geometry.morphTargetsRelative = true;
    geometry.morphAttributes.position = [
      new THREE.Float32BufferAttribute([0, -0.03, 0, 0, 0.04, 0, 0.02, -0.01, 0, -0.01, 0.02, 0, 0, 0, 0], 3),
    ];
    const mesh = new THREE.SkinnedMesh(geometry, new THREE.MeshBasicMaterial());
    const a = new THREE.Bone(),
      b = new THREE.Bone();
    mesh.add(a, b);
    model.add(mesh);
    mesh.bind(new THREE.Skeleton([a, b]));
    mesh.bindMode = bindMode;
    const support = new SoleSupport(model);
    const point = new THREE.Vector3();
    model.position.set(1460970.1, 3, 6577.5);
    model.rotation.y = 0.7;
    model.scale.set(0.9, 1.1, 1.2);
    const ground = (x: number, z: number) =>
      3 + 0.12 * Math.sin((x - model.position.x) * 4) + (z - model.position.z > 0.1 ? 0.11 : 0);
    for (let frame = 0; frame < 90; frame++) {
      a.rotation.z = Math.sin(frame / 13) * 0.15;
      b.position.y = Math.sin(frame / 9) * 0.1;
      b.rotation.x = Math.cos(frame / 11) * 0.2;
      mesh.morphTargetInfluences![0] = (Math.sin(frame / 7) + 1) / 2;
      model.updateMatrixWorld(true);
      let expected = -Infinity;
      for (let i = 0; i < 4; i++) {
        mesh.getVertexPosition(i, point).applyMatrix4(mesh.matrixWorld);
        const terrain = ground(point.x, point.z);
        expected = Math.max(expected, (terrain <= 3.55 ? Math.max(3, terrain) : 3) - point.y);
      }
      expect(support.lift(3, ground)).toBeCloseTo(Math.max(0, expected), 7);
      expect(support.lift(3, ground, true)).toBeCloseTo(Math.max(-0.18, expected), 7);
    }
    geometry.dispose();
    mesh.material.dispose();
    mesh.skeleton.dispose();
  },
);
