import * as THREE from 'three';
import { expect, it } from 'vitest';
import { SoleSupport } from '@/systems/figures/sole-support';

it.each([THREE.AttachedBindMode, THREE.DetachedBindMode])(
  'matches native skinning for moving, morphing soles with %s binding',
  (bindMode) => {
    const geometry = new THREE.BufferGeometry();
    geometry.setAttribute(
      'position',
      new THREE.Float32BufferAttribute([-0.2, 0, -0.1, 0.2, 0, 0.1, 0, 2, 0], 3),
    );
    geometry.setAttribute(
      'skinIndex',
      new THREE.Uint16BufferAttribute([0, 1, 0, 0, 0, 1, 0, 0, 0, 1, 0, 0], 4),
    );
    geometry.setAttribute(
      'skinWeight',
      new THREE.Float32BufferAttribute([0.6, 0.4, 0, 0, 0.3, 0.7, 0, 0, 1, 0, 0, 0], 4),
    );
    geometry.morphTargetsRelative = true;
    geometry.morphAttributes.position = [
      new THREE.Float32BufferAttribute([0, -0.12, 0, 0, 0.15, 0, 0, 0, 0], 3),
    ];
    const mesh = new THREE.SkinnedMesh(geometry, new THREE.MeshBasicMaterial());
    const root = new THREE.Group(),
      bone = new THREE.Bone(),
      foot = new THREE.Bone();
    bone.add(foot);
    mesh.add(bone);
    root.add(mesh);
    mesh.bind(new THREE.Skeleton([bone, foot]));
    mesh.bindMode = bindMode;
    const support = new SoleSupport(root),
      point = new THREE.Vector3();
    for (let i = 0; i < 60; i++) {
      root.position.set(i * 0.05, 2, -0.3);
      root.rotation.y = i * 0.03;
      foot.rotation.z = Math.sin(i * 0.1) * 0.3;
      foot.position.y = Math.cos(i * 0.2) * 0.05;
      mesh.morphTargetInfluences![0] = (i % 10) / 10;
      const floor = 2 + Math.sin(i * 0.3) * 0.1;
      const ground = (x: number, z: number) => floor + 0.2 * Math.sin(x + z);
      const actual = support.lift(floor, ground);
      let expected = 0;
      for (const index of [0, 1]) {
        mesh.getVertexPosition(index, point).applyMatrix4(mesh.matrixWorld);
        expected = Math.max(expected, Math.max(floor, ground(point.x, point.z)) - point.y);
      }
      expect(actual).toBeCloseTo(expected, 10);
    }
    mesh.visible = false;
    expect(support.lift(10)).toBe(0);
    geometry.dispose();
    mesh.material.dispose();
    mesh.skeleton.dispose();
  },
);
