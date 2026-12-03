import { expect, it } from 'vitest';
import { TUNING } from '@/content/tuning';
import { chartAt } from '@/world/planet/surface';
import { createWilderness, WATER_LEVEL } from '@/world/wilderness/generator';
import { choosePlayerSpawn } from '@/world/wilderness/player-spawn';
import { SPAWN_CENTER } from '@/world/wilderness/spawn-circle';

const clear = () => true;

it('spreads players on the same planet across all four continents, on walkable dry terrain', () => {
  const world = createWilderness(4242);
  const faces = new Set<number>();
  const positions = new Set<string>();
  const half = TUNING.world.cellSize / 2;
  for (let player = 1; player <= 24; player++) {
    const p = choosePlayerSpawn(world, player, clear);
    faces.add(chartAt(p.x, p.z));
    positions.add(`${p.x},${p.z}`);
    expect(world.planet!.valid(p.x, p.z)).toBe(true);
    expect(world.townAt(p.x, p.z)).toBeNull();
    expect(p.y).toBe(world.heightAt(p.x, p.z));
    for (const dx of [-half, half])
      for (const dz of [-half, half]) expect(world.heightAt(p.x + dx, p.z + dz)).toBeGreaterThan(WATER_LEVEL);
    if (player === 1) expect(choosePlayerSpawn(world, player, clear)).toEqual(p);
  }
  expect([...faces].sort()).toEqual([0, 1, 2, 3]);
  expect(positions.size).toBe(24);
}, 15_000);

it('finds dry ground on legacy worlds and retries when scenery blocks the first landing', () => {
  const world = createWilderness(8494, [], 1);
  const first = choosePlayerSpawn(world, 21, clear);
  const next = choosePlayerSpawn(world, 21, (x, _y, z) => x !== first.x || z !== first.z);
  expect(next).not.toEqual(first);
  expect(next.y).toBe(world.heightAt(next.x, next.z));
  expect(next.y).toBeGreaterThan(WATER_LEVEL);
});

it('checks the fallback too and never returns a submerged or cliff-edge landing', () => {
  const land = createWilderness(9, [], 1);
  const nearClearing = (x: number, z: number) => Math.hypot(x - SPAWN_CENTER, z - SPAWN_CENTER) < 16;
  const world = {
    ...land,
    townAt: () => null,
    terrainHeightAt: () => 3,
    heightAt: (x: number, z: number) => nearClearing(x, z) ? 3 : WATER_LEVEL - 2,
  };
  const fallback = choosePlayerSpawn(world, 8, clear);
  expect(nearClearing(fallback.x, fallback.z)).toBe(true);
  expect(fallback.y).toBe(3);
  for (const heightAt of [() => WATER_LEVEL, (x: number) => 5 + Math.abs(x % 8)]) {
    expect(() => choosePlayerSpawn({ ...world, heightAt }, 8, clear)).toThrow('陆地');
  }
});
