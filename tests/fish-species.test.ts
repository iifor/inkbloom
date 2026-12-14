import * as THREE from 'three';
import { expect, it, vi } from 'vitest';
import { FISH_SPECIES } from '@/content/fish';
import { fishHabitat, fishSpeciesAt } from '@/world/wilderness/fish';
import { createWilderness, WATER_LEVEL } from '@/world/wilderness/generator';
import type { WildChunk } from '@/world/wilderness/chunk';
import { WildFish, shoalsInChunk } from '@/systems/wilderness/fish';
import { fishShape } from '@/systems/wilderness/fish-shape';
import { makeFishAtlas } from '@/systems/wilderness/fish-paint';

const world = {
  ...createWilderness(42),
  heightAt: () => WATER_LEVEL - 3,
  riverAt: () => ({ x: 10000, half: 12 }),
};
const chunk = { hasWater: true, n: 32, cell: 4, x0: 0, z0: 0 } as WildChunk;

it('moves the school away from a passing hull while the player stays on the distant bank', () => {
  const root = new THREE.Group(), fish = new WildFish(root, () => {});
  const single = { ...chunk, n: 5 };
  fish.add(single, world);
  const mesh = root.children[0] as THREE.InstancedMesh;
  const matrix = new THREE.Matrix4(), player = new THREE.Vector3(55, WATER_LEVEL, 8);
  const averageX = () => {
    let x = 0;
    for (let i = 0; i < mesh.count; i++) {
      mesh.getMatrixAt(i, matrix);
      x += matrix.elements[12]!;
    }
    return x / mesh.count;
  };
  for (let t = 0; t < 60; t++) fish.update(t / 60, player, 1 / 60);
  const before = averageX();
  const hull = new THREE.Vector3(4, WATER_LEVEL - 0.18, 8);
  for (let t = 60; t < 240; t++) fish.update(t / 60, player, 1 / 60, [hull]);
  expect(averageX()).toBeGreaterThan(before + 3);
  for (let t = 240; t < 840; t++) fish.update(t / 60, player, 1 / 60);
  expect(Math.abs(averageX() - 8)).toBeLessThan(2.5);
  fish.dispose();
});

it('keeps animated fins and tails inside a shallow channel while the school flees toward its bank', () => {
  const shoal = { ...world, heightAt: (x: number) => WATER_LEVEL + (x >= 4 && x <= 12 ? -1.01 : 0.5) };
  const root = new THREE.Group();
  const fish = new WildFish(root, () => {});
  fish.add(chunk, shoal);
  const transform = new THREE.Matrix4(), player = new THREE.Vector3(5, WATER_LEVEL, 8);
  expect(root.children.length).toBeGreaterThan(0);
  let closest = Infinity;
  for (let tick = 0; tick < 300; tick++) {
    fish.update(tick / 30, player, 1 / 30);
    if (tick % 5) continue;
    for (const mesh of root.children as THREE.InstancedMesh[]) {
      const local = mesh.geometry.boundingBox!.clone();
      local.expandByVector(new THREE.Vector3(0, 0.025, 0.161));
      for (let k = 0; k < mesh.count; k++) {
        mesh.getMatrixAt(k, transform);
        const bounds = local.clone().applyMatrix4(transform);
        closest = Math.min(closest, 12 - bounds.max.x, bounds.min.x - 4);
        expect(bounds.min.y).toBeGreaterThan(WATER_LEVEL - 1.01);
        expect(bounds.max.y).toBeLessThan(WATER_LEVEL);
      }
    }
  }
  expect(closest).toBeGreaterThan(0);
  expect(closest).toBeLessThan(1.5);
  fish.dispose();
});

it('keeps species stable across loads and gives shallows, channels and lakes different populations', () => {
  const shallow = { ...world, heightAt: () => WATER_LEVEL - 1.2 };
  const river = { ...world, riverAt: () => ({ x: 64, half: 12 }) };
  expect(fishHabitat(shallow, 64, 0)).toBe('shallows');
  expect(fishHabitat(river, 64, 0)).toBe('river');
  expect(fishHabitat(world, 64, 0)).toBe('lake');
  const count = (w: typeof world) => {
    const counts = new Map<string, number>();
    for (let z = 0; z < 1000; z += 4)
      for (let x = 56; x <= 72; x += 8) {
        const key = fishSpeciesAt(w, x, z).key;
        counts.set(key, (counts.get(key) ?? 0) + 1);
        expect(fishSpeciesAt({ ...w }, x, z).key).toBe(key);
      }
    return counts;
  };
  const sea = { ...world, planet: { shore: () => -50 } } as unknown as typeof world;
  expect(fishHabitat(sea, 64, 0)).toBe('sea');
  const a = count(shallow),
    b = count(river),
    c = count(world),
    d = count(sea);
  expect([...c.keys()].sort()).toEqual(
    FISH_SPECIES.filter((s) => s.weights.lake > 0)
      .map((s) => s.key)
      .sort(),
  );
  expect([...d.keys()].sort()).toEqual(
    FISH_SPECIES.filter((s) => s.weights.sea > 0)
      .map((s) => s.key)
      .sort(),
  );
  expect(a.get('trout')).toBeUndefined();
  expect(a.get('minnow')!).toBeGreaterThan(c.get('minnow')! * 2);
  expect(b.get('trout')!).toBeGreaterThan(c.get('trout')! * 2);
  expect(c.get('koi')!).toBeLessThan(c.get('carp')! / 2);
});

it('has distinct body proportions and painted skins within the existing geometry budget', () => {
  const silhouettes = [];
  for (const species of FISH_SPECIES) {
    const shape = fishShape(species);
    shape.computeBoundingBox();
    const size = shape.boundingBox!.getSize(new THREE.Vector3());
    silhouettes.push([size.x * species.length, size.y, size.z].map((n) => n.toFixed(2)).join(','));
    expect(shape.getAttribute('position').count).toBeLessThan(300);
    expect([...shape.getAttribute('normal').array].every(Number.isFinite)).toBe(true);
    shape.dispose();
  }
  expect(new Set(silhouettes).size).toBe(FISH_SPECIES.length);
  const atlas = makeFishAtlas(),
    data = atlas.image.data as Uint8Array;
  const colours = FISH_SPECIES.map((_, i) => {
    const at = (128 * atlas.image.width + i * 256 + 128) * 4;
    return [...data.subarray(at, at + 3)].join(',');
  });
  expect(new Set(colours).size).toBe(FISH_SPECIES.length);
  expect(atlas.generateMipmaps).toBe(true);
  atlas.dispose();
});

it('batches by species, preserves total population and bed clearance, and releases streamed fish', () => {
  const root = new THREE.Group(),
    fish = new WildFish(root, () => {}),
    shoals = shoalsInChunk(chunk, world);
  const release = fish.add(chunk, world);
  const meshes = root.children as THREE.InstancedMesh[];
  expect(meshes.length).toBe(new Set(shoals.map((s) => s.species.key)).size);
  expect(meshes.reduce((sum, m) => sum + m.count, 0)).toBe(shoals.length * 4);
  expect(new Set(meshes.map((m) => m.material)).size).toBe(1);
  const matrix = new THREE.Matrix4(),
    pos = new THREE.Vector3();
  for (let i = 0; i < 180; i++) {
    fish.update(i / 60, new THREE.Vector3(50, WATER_LEVEL, 50), 1 / 60);
    if (i % 30) continue;
    for (const mesh of meshes) {
      mesh.geometry.computeBoundingBox();
      const stroke = mesh.geometry.boundingBox!.clone();
      stroke.min.z -= 0.17;
      stroke.max.z += 0.17;
      stroke.min.y -= 0.026;
      stroke.max.y += 0.026;
      for (let k = 0; k < mesh.count; k++) {
        mesh.getMatrixAt(k, matrix);
        pos.setFromMatrixPosition(matrix);
        expect(pos.y).toBeLessThan(WATER_LEVEL - 0.2);
        expect(pos.y).toBeGreaterThan(world.heightAt() + 0.28);
        expect(mesh.boundingBox!.containsBox(stroke.clone().applyMatrix4(matrix))).toBe(true);
      }
    }
  }
  const keys = meshes.map((m) => m.userData.species);
  const released = meshes.map((m) => vi.spyOn(m, 'dispose'));
  release();
  release();
  expect(root.children).toHaveLength(0);
  for (const dispose of released) expect(dispose).toHaveBeenCalledTimes(1);
  fish.add(chunk, world);
  expect(root.children.map((m) => m.userData.species)).toEqual(keys);
  fish.dispose();
  expect(root.children).toHaveLength(0);
});

it('keeps fins in their own atlas region and separates species silhouettes even at unit proportions', () => {
  const bodies = new Set<string>(), forks = new Set<string>();
  for (const [slot, species] of FISH_SPECIES.entries()) {
    const geometry = fishShape(
      { ...species, width: 1, height: 1, tail: 1, dorsal: 1 }, slot, FISH_SPECIES.length,
    );
    const positions = geometry.getAttribute('position');
    const uv = geometry.getAttribute('uv');
    const body: number[] = [], fork: number[] = [];
    for (let i = 0; i < positions.count; i++) {
      const u = uv.getX(i) * FISH_SPECIES.length - slot;
      expect(u).toBeGreaterThanOrEqual(4 / 256);
      expect(u).toBeLessThanOrEqual(1 - 4 / 256);
      const v = uv.getY(i);
      if (v < 0.77) body.push(positions.getY(i), positions.getZ(i));
      else if (positions.getX(i) < -0.49) fork.push(positions.getX(i), positions.getY(i));
    }
    expect(fork.length).toBeGreaterThan(0);
    bodies.add(body.join(','));
    forks.add(fork.join(','));
    const index = geometry.getIndex()!;
    const point = (k: number) => new THREE.Vector3().fromBufferAttribute(positions, index.getX(k));
    for (let k = 0; k < index.count; k += 3) {
      const a = point(k);
      expect(point(k+1).sub(a).cross(point(k+2).sub(a)).lengthSq()).toBeGreaterThan(1e-16);
    }
    geometry.dispose();
  }
  expect(bodies.size).toBe(FISH_SPECIES.length);
  expect(forks.size).toBe(FISH_SPECIES.length);
});
