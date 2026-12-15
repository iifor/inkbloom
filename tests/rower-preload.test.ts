import { readFile } from 'node:fs/promises';
import * as THREE from 'three';
import { expect, it, vi } from 'vitest';
import { characterModelPath, defaultLook } from '@/content/characters';
import { sharedGltfLoader } from '@/engine/render/gltf-loader';
import { makeInkMaterial } from '@/engine/render/ink-material';
import { CourierFigures, loadCourier } from '@/systems/figures/quaternius-courier';

it('reuses an invisible rower, keeps the entire seated pose in bounds and never replaces active crew', async () => {
  const look = defaultLook('boatman');
  const bytes = await readFile(new URL(`../public/${characterModelPath(look.character)}`, import.meta.url));
  const template = await sharedGltfLoader.parseAsync(Uint8Array.from(bytes).buffer, '');
  const load = vi.spyOn(sharedGltfLoader, 'loadAsync').mockResolvedValue(template);
  const parent = new THREE.Group();
  const material = makeInkMaterial();
  const crew = new CourierFigures(parent, material, false, 'rower');
  try {
    await loadCourier(look.character);
    crew.prepareRower(look);
    crew.prepareRower(look);
    expect(parent.children).toHaveLength(0);
    crew.prepareRower(look);
    crew.prepareRower(look);
    expect(parent.children).toHaveLength(1);
    const first = parent.children[0]!;
    expect(first.visible).toBe(false);
    const meshes: THREE.SkinnedMesh[] = [];
    first.traverse(o => { if (o instanceof THREE.SkinnedMesh) meshes.push(o); });
    expect(meshes.length).toBeGreaterThan(0);
    const vertex = new THREE.Vector3();
    for (let i = 0; i < 8; i++) {
      crew.begin();
      const phase = Math.PI * i / 4;
      crew.draw(look, {
        x: 20389, y: 0.5, z: 1323537, yaw: 1.3, t: i / 30,
        pitch: 0, walk: 0, stride: 0, air: false, glide: false, hurt: 0, dying: -1,
        rest: { sitting: 1, lying: 0, groundPitch: 0, groundRoll: 0.05 },
        rowing: { left: phase, right: -phase },
      });
      crew.end();
      crew.prepareRower(look);
      parent.updateMatrixWorld(true);
      expect(first.visible).toBe(true);
      expect(parent.children).toHaveLength(i < 2 ? 1 : 2);
      if (i >= 2) expect(parent.children[1]!.visible).toBe(false);
      for (const mesh of meshes) {
        const sphere = mesh.boundingSphere!;
        let farthest = 0;
        for (let k = 0; k < mesh.geometry.getAttribute('position').count; k++) {
          mesh.getVertexPosition(k, vertex);
          farthest = Math.max(farthest, vertex.distanceTo(sphere.center));
        }
        expect(farthest).toBeLessThanOrEqual(sphere.radius);
      }
    }
  } finally {
    load.mockRestore();
    crew.dispose();
    material.dispose();
  }
  expect(parent.children).toHaveLength(0);
});
