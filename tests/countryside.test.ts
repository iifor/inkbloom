import { describe, expect, it, vi } from 'vitest';
import { Mesh, MeshStandardMaterial } from 'three';
import { readFileSync } from 'node:fs';
import { sharedGltfLoader } from '@/engine/render/gltf-loader';
import { color } from '@/content/palette';
import { countryTemplate } from '@/systems/wilderness/countryside';
import { countrysideSites } from '@/world/wilderness/countryside';
import { createWilderness, WATER_LEVEL } from '@/world/wilderness/generator';
import { generateWildChunk } from '@/world/wilderness/chunk';
import { habitatAnimals } from '@/world/wilderness/ambient-life';
import { farmActivities } from '@/world/city/resident-sites';
import { findPath } from '@/world/nav/path';

describe('countryside models', () => {
  const world = createWilderness(173);
  it.each(['windmill', 'watermill', 'market', 'Statue_Horse'] as const)(
    'preserves authored vertex gradients or the underlying stone in %s',
    async (name) => {
      const bytes = readFileSync(`public/models/countryside/${name}.glb`);
      const source = await sharedGltfLoader.parseAsync(
        bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength), '',
      );
      const load = vi.spyOn(sharedGltfLoader, 'loadAsync').mockResolvedValueOnce(source);
      try {
        const template = await countryTemplate(name);
        let gradedFaces = 0;
        const stoneParts: string[] = [];
        template.traverse((mesh) => {
          if (!(mesh instanceof Mesh)) return;
          const geo = mesh.geometry;
          if (name === 'Statue_Horse') {
            const material = (mesh.material as MeshStandardMaterial).name;
            stoneParts.push(material);
            expect(geo.hasAttribute('aPropAlbedo')).toBe(false);
            const expected = material === 'Statue' ? color('rock') : color('stone');
            expect(new Set(geo.getAttribute('aColor').array)).toEqual(new Set([expected]));
            return;
          }
          const albedo = geo.getAttribute('aPropAlbedo');
          expect(albedo).toBe(geo.getAttribute('color')); // White base factors preserve the source exactly.
          expect(geo.index).toBeNull();
          for (let i = 0; i < albedo.count; i += 3) {
            const varied = (['getX', 'getY', 'getZ'] as const).some(
              (read) => albedo[read](i) !== albedo[read](i + 1) || albedo[read](i) !== albedo[read](i + 2),
            );
            if (varied) gradedFaces++;
          }
        });
        if (name === 'Statue_Horse') expect(stoneParts.sort()).toEqual(['Marble', 'Statue']);
        else expect(gradedFaces).toBeGreaterThan(0);
      } finally {
        load.mockRestore();
      }
    },
  );
  it('connects both sides of a produce stall to the farm gate', () => {
    const chunk = generateWildChunk(world, -6, 5);
    const props = countrysideSites(world, chunk);
    const counter = props.find((p) => p.counter)!.counter!;
    const area = farmActivities(world, chunk, chunk.farmstead!, props);
    const gate = area.streets[0]!;
    const seller = area.sites.villager.find(
      (p) => p.x === counter.x && p.z === counter.z - counter.front * 1.4,
    )!;
    const buyer = area.streets.find((p) => p.x === counter.x && p.z === counter.z + counter.front * 1.4)!;
    for (const destination of [seller, buyer]) {
      expect(destination).toBeDefined();
      expect(findPath(area.grid, gate, destination)).not.toBeNull();
    }
  });
  it('keeps fields reproducible and livestock inside the farm enclosure', () => {
    const chunk = generateWildChunk(world, -1, -1);
    const field = countrysideSites(world, chunk);
    expect(countrysideSites(world, chunk)).toEqual(field);
    expect(field.some((s) => s.model.startsWith('Corn_'))).toBe(true);
    expect(field.some((s) => s.model === 'windmill')).toBe(true);
    const animal = habitatAnimals(world, chunk).find((s) => s.kind === 'donkey')!;
    const farm = chunk.farmstead!;
    expect(Math.abs(animal.x - farm.x)).toBeLessThan(farm.hw - 1);
    expect(Math.abs(animal.z - farm.z)).toBeLessThan(farm.hd - 1);
    expect(animal.feeder).toBeDefined();
    expect(Math.abs(animal.feeder!.x - farm.x)).toBeLessThan(farm.hw - 1);
    expect(animal.feeder!.z).toBe(animal.z);
  });
  it('places floating hulls over water and puts the waterwheel on the wet side of the bank', () => {
    const boat = countrysideSites(world, generateWildChunk(world, 1, 0)).find(
      (s) => s.model === 'sea_boat_sail_a',
    )!;
    expect(boat.y).toBeGreaterThan(world.heightAt(boat.x, boat.z));
    let mill: ReturnType<typeof countrysideSites>[number] | undefined;
    for (let cz = -6; cz <= 6 && !mill; cz++)
      for (let cx = -6; cx <= 6 && !mill; cx++)
        mill = countrysideSites(world, generateWildChunk(world, cx, cz)).find(
          (s) => s.model === 'watermill',
        );
    expect(mill).toBeDefined();
    const dx = Math.sin(mill!.yaw),
      dz = Math.cos(mill!.yaw);
    expect(world.heightAt(mill!.x - 1.5 * dx, mill!.z - 1.5 * dz)).toBeLessThan(WATER_LEVEL);
    expect(world.heightAt(mill!.x + 1.8 * dx, mill!.z + 1.8 * dz)).toBeGreaterThan(WATER_LEVEL);
  });
  it('ships the locomotion and feeding clips played by each animal', () => {
    for (const name of ['Fox', 'Cow', 'Horse', 'Donkey']) {
      const glb = readFileSync(`public/models/countryside/${name}.glb`);
      const data = JSON.parse(glb.toString('utf8', 20, 20 + glb.readUInt32LE(12)));
      const names = data.animations.map((a: { name: string }) => a.name.split('|').pop());
      expect(names).toEqual(expect.arrayContaining(['Idle', 'Walk', 'Gallop', 'Eating']));
    }
  });
});
