import { readFile } from 'node:fs/promises';
import * as THREE from 'three';
import { GLTFLoader } from 'three/examples/jsm/loaders/GLTFLoader.js';
import { clone } from 'three/examples/jsm/utils/SkeletonUtils.js';
import { expect, it, vi } from 'vitest';
import { shareResidentSkeletons } from '@/systems/figures/resident-skeletons';
import { VILLAGER_MODELS } from '@/systems/figures/kaykit-villager';

it('keeps different bones and inverse bind poses independent and releases only redundant palettes', () => {
  const root = new THREE.Group(),
    bone = new THREE.Bone(),
    otherBone = new THREE.Bone();
  const skeletons = [
    new THREE.Skeleton([bone]),
    new THREE.Skeleton([bone]),
    new THREE.Skeleton([otherBone]),
    new THREE.Skeleton([bone], [new THREE.Matrix4().makeTranslation(1, 0, 0)]),
  ];
  const meshes = skeletons.map((skeleton) => {
    const m = new THREE.SkinnedMesh();
    m.skeleton = skeleton;
    root.add(m);
    return m;
  });
  const releases = skeletons.map((skeleton) => vi.spyOn(skeleton, 'dispose'));
  shareResidentSkeletons(root);
  expect(meshes[1]!.skeleton).toBe(meshes[0]!.skeleton);
  expect(meshes[2]!.skeleton).not.toBe(meshes[0]!.skeleton);
  expect(meshes[3]!.skeleton).not.toBe(meshes[0]!.skeleton);
  expect(releases.map((spy) => spy.mock.calls.length)).toEqual([0, 1, 0, 0]);
  shareResidentSkeletons(root);
  expect(releases.map((spy) => spy.mock.calls.length)).toEqual([0, 1, 0, 0]);
});

it.each(VILLAGER_MODELS)(
  '%s shares one palette across all parts without changing any animated bone matrix',
  async (key) => {
    const bytes = await readFile(new URL(`../public/models/kaykit/${key}.glb`, import.meta.url));
    const source = await new GLTFLoader().parseAsync(
      bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength),
      '',
    );
    const control = clone(source.scene),
      model = clone(source.scene);
    const meshes = (root: THREE.Object3D) => {
      const result: THREE.SkinnedMesh[] = [];
      root.traverse((o) => {
        if (o instanceof THREE.SkinnedMesh) result.push(o);
      });
      return result;
    };
    const expected = meshes(control),
      actual = meshes(model);
    expect(new Set(actual.map((m) => m.skeleton)).size).toBeGreaterThan(1);
    shareResidentSkeletons(model);
    expect(new Set(actual.map((m) => m.skeleton)).size).toBe(1);
    expect(actual[0]!.skeleton.bones[0]).not.toBe(expected[0]!.skeleton.bones[0]);
    const a = new THREE.AnimationMixer(control),
      b = new THREE.AnimationMixer(model);
    for (const clip of source.animations) {
      a.stopAllAction();
      b.stopAllAction();
      a.clipAction(clip).reset().play();
      b.clipAction(clip).reset().play();
      for (const phase of [0, 0.25, 0.5, 0.75]) {
        a.setTime(phase * clip.duration);
        b.setTime(phase * clip.duration);
        for (const root of [control, model]) {
          root.position.set(15, 3, -12);
          root.rotation.set(0.1, 0.8, 0);
          root.scale.setScalar(0.7);
          root.updateMatrixWorld(true);
        }
        for (let i = 0; i < actual.length; i++) {
          expected[i]!.skeleton.update();
          actual[i]!.skeleton.update();
          expect(actual[i]!.skeleton.boneMatrices, clip.name).toEqual(expected[i]!.skeleton.boneMatrices);
          expect(actual[i]!.bindMatrix.elements).toEqual(expected[i]!.bindMatrix.elements);
          expect(actual[i]!.bindMatrixInverse.elements).toEqual(expected[i]!.bindMatrixInverse.elements);
        }
      }
    }
  },
);
