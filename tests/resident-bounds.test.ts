import { readFile } from 'node:fs/promises';
import * as THREE from 'three';
import { GLTFLoader } from 'three/examples/jsm/loaders/GLTFLoader.js';
import { beforeAll, expect, it } from 'vitest';
import { ResidentFigure } from '@/systems/figures/kaykit-villager';
import { RESIDENT_MODELS, isKayKit, residentMotions } from '@/systems/figures/resident-models';

async function load(key: string, folder = 'quaternius') {
  const bytes = await readFile(new URL(`../public/models/${folder}/${key}.glb`, import.meta.url));
  return new GLTFLoader().parseAsync(
    bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength),
    '',
  );
}
let shared: THREE.AnimationClip[];
beforeAll(async () => {
  shared = (await load('animated/BaseCharacter')).animations;
});

it.each(RESIDENT_MODELS)(
  '%s keeps animated vertices inside its culling bounds',
  async (key) => {
    const source = await load(key, isKayKit(key) ? 'kaykit' : 'quaternius');
    if (key.startsWith('animated/')) source.animations = shared;
    const actor = new ResidentFigure(source, 0, residentMotions(key));
    actor.root.position.set(170, 12, -90);
    actor.root.rotation.y = 1.2;
    const meshes: THREE.SkinnedMesh[] = [];
    actor.model.traverse((o) => {
      if (o instanceof THREE.SkinnedMesh) meshes.push(o);
    });
    const point = new THREE.Vector3();
    let outside = 0;
    try {
      for (const clip of source.animations) {
        actor.mixer.stopAllAction();
        actor.mixer.clipAction(clip).reset().play();
        for (let sample = 0; sample <= 8; sample++) {
          actor.mixer.setTime((clip.duration * sample) / 8);
          actor.root.updateMatrixWorld(true);
          for (const mesh of meshes) {
            expect(mesh.frustumCulled).toBe(true);
            const sphere = mesh.boundingSphere!;
            for (let i = 0; i < mesh.geometry.getAttribute('position').count; i++) {
              mesh.getVertexPosition(i, point);
              outside = Math.max(outside, point.distanceTo(sphere.center) - sphere.radius);
            }
          }
        }
      }
      expect(outside).toBeLessThanOrEqual(1e-5);
    } finally {
      actor.dispose();
    }
  },
  30000,
);
