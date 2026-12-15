import { readFile } from 'node:fs/promises';
import * as THREE from 'three';
import { afterEach, beforeAll, expect, it, vi } from 'vitest';
import { sharedGltfLoader, type GLTF } from '@/engine/render/gltf-loader';
import * as villagers from '@/systems/figures/kaykit-villager';
import { ResidentPreload } from '@/systems/wilderness/resident-preload';

let source: GLTF;
const walker = { id: 'road:12', model: 'rogue-hooded', phase: 2.37, seed: 12345 } as const;

beforeAll(async () => {
  const bytes = await readFile(new URL('../public/models/kaykit/rogue-hooded.glb', import.meta.url));
  source = await sharedGltfLoader.parseAsync(Uint8Array.from(bytes).buffer, '');
});

afterEach(() => { vi.restoreAllMocks(); });

it('resumes a partly prepared traveller on immediate arrival, with the same pose, dyes and footing', async () => {
  vi.spyOn(villagers, 'loadVillager').mockResolvedValue(source);
  const queue = new ResidentPreload();
  queue.plan([walker]);
  queue.advance(Infinity);
  await Promise.resolve();
  let clock = 0;
  const now = vi.spyOn(performance, 'now').mockImplementation(() => ++clock);
  const create = vi.spyOn(villagers.KayKitVillager, 'prepare');
  queue.advance(0);
  expect(create).not.toHaveBeenCalled();
  queue.advance(3);
  expect(create).toHaveBeenCalledOnce();
  expect(queue['jobs'][0]!.ready).toBeUndefined();
  now.mockRestore();
  queue.plan([{ ...walker }]);
  const actor = queue.take(walker)!;
  expect(queue['jobs']).toHaveLength(0);
  expect(actor.root.parent).toBeNull();
  const reference = new villagers.KayKitVillager(source, walker.phase, undefined, walker.seed);
  try {
    const meshes = (model: THREE.Object3D) => {
      const result: THREE.Mesh[] = [];
      model.traverse(part => { if (part instanceof THREE.Mesh) result.push(part); });
      return result;
    };
    const original = meshes(reference.model);
    for (const [i, mesh] of meshes(actor.model).entries()) {
      expect(mesh.geometry).not.toBe(original[i]!.geometry);
      for (const key of ['aColor', 'aPane', 'aCharacterMaterial', 'aCharacterTint']) {
        const attr = mesh.geometry.getAttribute(key);
        const expected = original[i]!.geometry.getAttribute(key);
        if (!expected) expect(attr).toBeUndefined();
        else expect(Buffer.from(attr.array.buffer).equals(Buffer.from(expected.array.buffer))).toBe(true);
      }
    }
    for (const figure of [actor, reference]) {
      figure.root.position.set(20390, 3, 1323547);
      figure.update(1 / 60, false, 'walk');
      figure.root.updateMatrixWorld(true);
    }
    const pose = (model: THREE.Object3D) => {
      const matrices: number[][] = [];
      model.traverse(o => matrices.push(o.matrixWorld.toArray()));
      return matrices;
    };
    expect(pose(actor.model)).toEqual(pose(reference.model));
  } finally {
    actor.dispose();
    reference.dispose();
    queue.dispose();
  }
});

it('bounds speculative rigs, discards stale identities and releases only unclaimed figures', async () => {
  vi.spyOn(villagers, 'loadVillager').mockResolvedValue(source);
  const queue = new ResidentPreload();
  const candidates = Array.from({ length: 8 }, (_, i) => ({ ...walker, id: String(i) }));
  queue.plan(candidates);
  queue.advance(Infinity);
  await Promise.resolve();
  queue.advance(Infinity);
  expect(queue['jobs']).toHaveLength(4);
  const claimed = queue.take(candidates[0]!)!;
  const unused = queue['jobs'][0]!.ready!;
  const release = vi.spyOn(unused, 'dispose');
  const keep = vi.spyOn(claimed, 'dispose');
  queue.plan([{ ...candidates[1]!, seed: 42 }]);
  expect(release).toHaveBeenCalledOnce();
  expect(queue['jobs'][0]!.ready).toBeUndefined();
  queue.dispose();
  expect(keep).not.toHaveBeenCalled();
  claimed.dispose();
});
