import { readFile } from 'node:fs/promises';
import { Box2, Mesh, MeshBasicMaterial, Vector2, Vector3 } from 'three';
import { expect, it } from 'vitest';
import { WILD_MODELS } from '@/content/wild-models';
import { sharedGltfLoader } from '@/engine/render/gltf-loader';
import { InkAnimal } from '@/systems/combat/ink-animal';

it.each(WILD_MODELS.map(({ key }) => key))('checks first-person framing through native clips for %s', async key => {
  const file = await readFile(new URL('../public/models/wild/' + key + '.glb', import.meta.url));
  const asset = await sharedGltfLoader.parseAsync(file.buffer.slice(file.byteOffset, file.byteOffset + file.byteLength), '');
  const material = new MeshBasicMaterial();
  const animal = new InkAnimal(key, asset, material);
  try {
    const { frame, height, forward } = animal.firstPersonAnchor();
    expect([height, forward, ...frame.toArray()].every(Number.isFinite)).toBe(true);
    const surfaces: { mesh: Mesh; indices: number[] }[] = [];
    animal.root.traverse(mesh => {
      if (!(mesh instanceof Mesh)) return;
      const mask = mesh.geometry.getAttribute('aFirstPersonWeight');
      const indices = Array.from({ length: mask.count }, (_, i) => i).filter(i => mask.getX(i) >= 0.65);
      if (indices.length) surfaces.push({ mesh, indices });
    });
    const count = surfaces.reduce((n, s) => n + s.indices.length, 0);
    const pos = new Vector3(), projected = new Vector2();
    if (key.startsWith('cube/')) expect(count).toBeGreaterThan(0);
    for (const clip of asset.animations) {
      for (let i = 0; i < 32; i++) {
        animal.pose({ x: 0, y: 0, z: 0, yaw: 0, t: i * clip.duration / 32, walk: 0, stride: 0, air: false,
          attack: -1, hurt: 0, dying: -1, colors: [], nativeOnly: true, localEyes: true, clipName: clip.name }, 1);
        animal.root.updateMatrixWorld(true);
        const inverse = animal.root.matrixWorld.clone().invert();
        const bounds = new Box2();
        for (const { mesh, indices } of surfaces) {
          for (const index of indices) {
            mesh.getVertexPosition(index, pos).applyMatrix4(mesh.matrixWorld).applyMatrix4(inverse);
            const x = (pos.x - frame.x) * frame.w, y = (pos.y - frame.y) * frame.w, z = (pos.z - frame.z) * frame.w;
            // Match the camera-relative projection in the INK_FIRST_PERSON shader.
            const depth = Math.min(1.6, Math.max(0.55, 1 - (-0.64 * z - 0.77 * y) * 0.38));
            bounds.expandByPoint(projected.set(-x / (16 / 9) / depth, (-0.64 * y + 0.77 * z) / depth - 0.84));
          }
        }
        if (!count) continue;
        expect([...bounds.min.toArray(), ...bounds.max.toArray()].every(Number.isFinite)).toBe(true);
        if (clip.name === 'Death') continue;
        const label = key + ' ' + clip.name + ' sample ' + i;
        expect(bounds.max.y, label).toBeGreaterThan(-1);
        expect(bounds.max.y, label).toBeLessThan(0);
        expect(bounds.max.x, label).toBeGreaterThan(-1);
        expect(bounds.min.x, label).toBeLessThan(1);
        if (clip.name === 'Idle' || clip.name === 'Flying') {
          expect(bounds.min.y, label).toBeLessThan(-1);
          expect(bounds.max.y, label).toBeGreaterThan(-0.8);
        }
      }
    }
  } finally {
    animal.dispose();
    material.dispose();
  }
});
