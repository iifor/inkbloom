import { expect, it, vi } from 'vitest';
import * as THREE from 'three';
import { BOULDER } from '@/systems/wilderness/stone-shape';
import { TUNING } from '@/content/tuning';
import { PhysicsWorld } from '@/engine/physics/world';
import { GeometryBuilder } from '@/engine/render/geometry-builder';
import { buildFarmstead } from '@/systems/wilderness/build-farmstead';
import { generateWildChunk } from '@/world/wilderness/chunk';
import { farmsteadInChunk } from '@/world/wilderness/farmsteads';
import { createWilderness, townDistance, WATER_LEVEL } from '@/world/wilderness/generator';
import { pathsOf } from '@/world/wilderness/paths';

it.each([1, -1] as const)('fits sleeping places and a clear central aisle in the smallest cottage facing %s', front => {
  for (const residents of [1, 2, 3]) {
    const physics = new PhysicsWorld(4);
    const b = { x: 0, z: 0, hw: 2.8, hd: 2.45, foot: -0.18, base: 0.12, height: 3, barn: false, residents };
    const g = new GeometryBuilder();
    buildFarmstead(g, { heightAt: () => 0 },
      { x: 0, z: 0, hw: 9, hd: 10, front, buildings: [b], stoneWall: false, seed: 17 },
      (min, max, data) => physics.addBox('farm', min, max, data));
    const down = { x: 0, y: -1, z: 0 };
    const surface = (x: number, z: number) =>
      physics.raycast({ x, y: 1.5, z: z * front }, down, 2)!.point.y;
    for (const [slot, x, z] of [[0, -1.94, -1.13], [1, 1.94, -1.13], [2, -1.94, 1.04]] as const)
      expect(surface(x, z)).toBeCloseTo(b.base + (slot < residents ? 0.54 : 0.025));
    for (const x of [-0.6, 0, 0.6])
      for (const z of [-0.9, 0, 0.9, 1.9]) expect(surface(x, z)).toBeCloseTo(b.base + 0.025);
  }
});

it.each([1, -1] as const)('connects the gate to each doorstep over sloping ground facing %s', front => {
  const heightAt = (x: number, z: number) => 2 + x * 0.04 + z * 0.03;
  const buildings = [[-6, -4.5, 4, 3], [6, -4, 3.4, 2.8], [7.5, 6, 2.8, 2.45]].map(
    ([x, offset, hw, hd], i) => {
      const z = offset! * front;
      const y = heightAt(x!, z);
      return { x: x!, z, hw: hw!, hd: hd!, base: y + 0.45, foot: y - 0.45, height: 3, barn: i === 1, residents: 1 };
    });
  const g = new GeometryBuilder();
  const stones: THREE.Vector3[] = [];
  const append = g.meshSmooth.bind(g);
  vi.spyOn(g, 'meshSmooth').mockImplementation((shape, matrix, ...args) => {
    if (shape === BOULDER) stones.push(new THREE.Vector3().setFromMatrixPosition(matrix));
    return append(shape, matrix, ...args);
  });
  buildFarmstead(g, { heightAt }, { x: 0, z: 0, hw: 14, hd: 13, front, buildings, stoneWall: false, seed: 42 }, () => {});
  expect(stones[0]!.z * front).toBeGreaterThan(13);
  const reached = new Set([stones[0]!]);
  for (const stone of reached)
    for (const next of stones) if (stone.distanceTo(next) <= 1.1) reached.add(next);
  expect(reached.size).toBe(stones.length);
  for (const stone of stones) {
    expect(stone.y).toBeCloseTo(heightAt(stone.x, stone.z));
    expect(buildings.some(b => Math.abs(b.x - stone.x) < b.hw && Math.abs(b.z - stone.z) < b.hd)).toBe(false);
  }
  for (const b of buildings) expect(stones.some(s =>
    Math.abs(s.x - b.x) < 0.15 && (s.z - b.z) * front > b.hd && (s.z - b.z) * front < b.hd + 3.3)).toBe(true);
});

it('streams an isolated farmstead with a clear yard, a solid fence and an open gate', () => {
  const w = createWilderness(4242);
  const old = createWilderness(w.seed, [], 3);
  const size = TUNING.world.chunkSize;
  let chunk;
  for (let cz = -3; cz <= 3 && !chunk; cz++)
    for (let cx = -3; cx <= 3 && !chunk; cx++) {
      if (!farmsteadInChunk(w, cx, cz, [])) continue;
      const candidate = generateWildChunk(w, cx, cz);
      if (candidate.farmstead) chunk = candidate;
    }
  expect(chunk).toBeDefined();
  const { cx, cz, x0, z0, trees, farmstead } = chunk!;
  const yard = farmstead!;
  expect(generateWildChunk(old, cx, cz).farmstead).toBeNull();
  expect(generateWildChunk(createWilderness(w.seed), cx, cz).farmstead).toEqual(yard);
  expect(yard.x - yard.hw).toBeGreaterThan(x0);
  expect(yard.x + yard.hw).toBeLessThan(x0 + size);
  expect(yard.z - yard.hd).toBeGreaterThan(z0);
  expect(yard.z + yard.hd).toBeLessThan(z0 + size);
  expect(yard.buildings.length).toBeGreaterThanOrEqual(1);
  expect(yard.buildings.length).toBeLessThanOrEqual(3);
  expect(trees.some((t) => Math.abs(t.x - yard.x) <= yard.hw && Math.abs(t.z - yard.z) <= yard.hd)).toBe(
    false,
  );
  for (let x = yard.x - yard.hw; x <= yard.x + yard.hw; x += 2)
    for (let z = yard.z - yard.hd; z <= yard.z + yard.hd; z += 2) {
      expect(w.heightAt(x, z)).toBeGreaterThan(WATER_LEVEL);
      expect(pathsOf(w).edgeDistance(x, z)).toBeGreaterThan(0);
    }

  const physics = new PhysicsWorld(8);
  const mesh = new GeometryBuilder();
  buildFarmstead(mesh, w, yard, (min, max, data) => physics.addBox('farmstead', min, max, data));
  const entry = yard.z + yard.front * yard.hd;
  const towards = { x: 0, y: 0, z: -yard.front };
  const from = (x: number) => ({ x, y: w.heightAt(x, entry) + 0.5, z: entry + yard.front });
  expect(physics.raycast(from(yard.x), towards, 2)).toBeNull();
  expect(physics.raycast(from(yard.x + 3), towards, 2)).not.toBeNull();
  expect(mesh.build().getAttribute('position').count).toBeGreaterThan(0);
  physics.removeGroup('farmstead');
  expect(physics.boxCount).toBe(0);
});

it('lays a continuous approach from a generated farm gate onto a nearby trail', () => {
  const w = createWilderness(173);
    const chunk = generateWildChunk(w, 3, -12), yard = chunk.farmstead;
    if (!yard || yard.approachZ === undefined) throw new Error('Missing road approach');
    const gate = yard.z + yard.front * yard.hd;
    expect(pathsOf(w).edgeDistance(yard.x, yard.approachZ)).toBeLessThan(0);
    const stones: THREE.Vector3[] = [], g = new GeometryBuilder();
    const append = g.meshSmooth.bind(g);
    vi.spyOn(g, 'meshSmooth').mockImplementation((shape, matrix, ...args) => {
      if (shape === BOULDER) stones.push(new THREE.Vector3().setFromMatrixPosition(matrix));
      return append(shape, matrix, ...args);
    });
    buildFarmstead(g, w, yard, () => {});
    for (let d = 0.45; d <= Math.abs(yard.approachZ - gate); d += 0.35) {
      const z = gate + yard.front * d;
      expect(stones.some(p => Math.hypot(p.x - yard.x, p.z - z) < 0.5)).toBe(true);
      expect(chunk.trees.some(t => Math.hypot(t.x - yard.x, t.z - z) < 2)).toBe(false);
    }
});

it('places more occupied homes around an infected village than at the same peaceful site', () => {
  const w = createWilderness(4242);
  const town = w.entranceInCell(0, 0)!;
  const homes = (peaceful: boolean) => {
    const residents: number[] = [];
    const size = TUNING.world.chunkSize;
    for (
      let cx = Math.floor((town.ox - 180) / size);
      cx <= Math.floor((town.ox + town.size + 180) / size);
      cx++
    )
      for (
        let cz = Math.floor((town.oz - 180) / size);
        cz <= Math.floor((town.oz + town.size + 180) / size);
        cz++
      ) {
        const farm = farmsteadInChunk(w, cx, cz, [], () => peaceful);
        if (!farm || townDistance(town, farm.x, farm.z) > 180) continue;
        for (const building of farm.buildings) {
          if (building.barn) expect(building.residents).toBe(0);
          else residents.push(building.residents);
        }
      }
    return residents;
  };
  const ordinary = homes(true),
    infected = homes(false);
  expect(ordinary.length).toBeGreaterThan(0);
  expect(infected.length).toBeGreaterThan(ordinary.length);
  expect(ordinary.every((n) => n === 1 || n === 2)).toBe(true);
  expect(infected.every((n) => n === 2 || n === 3)).toBe(true);
});
