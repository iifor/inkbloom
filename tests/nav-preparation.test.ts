import { expect, it, vi } from 'vitest';
import { findPath, findPathSteps, type NavGrid, type NavPreparation } from '@/world/nav/path';
import { cachedTerrainNav } from '@/world/nav/terrain-cache';
import { PathQueue } from '@/world/nav/path-queue';
import { StepCache, finishSteps } from '@/world/math/steps';
import { WATER_LEVEL } from '@/world/wilderness/water-level';
import * as THREE from 'three';
import { createWilderness } from '@/world/wilderness/generator';
import { pathsOf } from '@/world/wilderness/paths';
import { WildMonsterCamps } from '@/systems/wilderness/wild-monster-camps';
import { generateWildChunk } from '@/world/wilderness/chunk';
import { headless } from './support/headless';
import { TUNING } from '@/content/tuning';

it('prepares every queried cell, including diagonal checks and straightened paths, without changing routes', () => {
  for (let seed = 0; seed < 12; seed++) {
    const seen = new Set<string>();
    const inside = (x: number, z: number) => x >= -10 && x <= 10 && z >= -10 && z <= 10;
    const open = (x: number, z: number) => inside(x, z) && (x !== 0 || z === seed % 9);
    const pass = (ax: number, az: number, bx: number, bz: number) => !(ax === 3 && bx === 4 && bz < seed - 5);
    const plain: NavGrid = { cell: 1, walkable: open, passable: pass };
    let preparationSteps = 0;
    const check = (x: number, z: number) => expect(seen.has(`${x},${z}`), `unprepared ${x},${z}`).toBe(true);
    const ready: NavGrid = {
      ...plain,
      prepare: (x0, z0, x1, z1) => {
        const missing: string[] = [];
        for (let x = x0; x <= x1; x++)
          for (let z = z0; z <= z1; z++) if (!seen.has(`${x},${z}`)) missing.push(`${x},${z}`);
        if (!missing.length) return;
        return (function* () {
          for (const key of missing) {
            preparationSteps++;
            yield;
            seen.add(key);
          }
        })();
      },
      walkable: (x, z) => {
        check(x, z);
        return open(x, z);
      },
      passable: (ax, az, bx, bz) => {
        check(ax, az);
        check(bx, bz);
        return pass(ax, az, bx, bz);
      },
    };
    const from = { x: -8.5, z: -7.5 },
      to = { x: 8.5, z: -6.5 };
    const search = findPathSteps(ready, from, to, 2500, 16);
    let result;
    do {
      const before = preparationSteps;
      result = search.next();
      expect(preparationSteps - before).toBeLessThanOrEqual(1);
    } while (!result.done);
    expect(preparationSteps).toBeGreaterThan(0);
    expect(result.value).toEqual(findPath(plain, from, to));
  }
});

it('caches prepared heights, reuses warm regions and reads current inputs after an invalidation while suspended', () => {
  let revision = 0;
  const height = vi.fn(() => WATER_LEVEL + 2 + revision);
  const prepare = vi.fn<NavPreparation>(function* () {
    yield;
    yield;
  });
  const nav = cachedTerrainNav(height, () => false, prepare);
  const pending = nav.prepare!(0, 0, 1, 1)!;
  expect(pending.next().done).toBe(false);
  expect(height).not.toHaveBeenCalled();
  revision = 1;
  nav.invalidate();
  finishSteps(pending);
  expect(height).toHaveBeenCalledTimes(4);
  expect(nav.prepare!(0, 0, 1, 1)).toBeUndefined();
  expect(nav.walkable(0, 0)).toBe(true);
  expect(nav.passable!(0, 0, 1, 1)).toBe(true);
  expect(height).toHaveBeenCalledTimes(4);
  expect(prepare).toHaveBeenCalledTimes(1);
  nav.invalidate();
  finishSteps(nav.prepare!(0, 0, 1, 1)!);
  expect(height).toHaveBeenCalledTimes(8);
  expect(prepare).toHaveBeenCalledTimes(2);
});

it('does not sample a region after its preparation is cancelled', () => {
  const closed = vi.fn(),
    height = vi.fn(() => WATER_LEVEL + 2);
  const nav = cachedTerrainNav(
    height,
    () => false,
    function* () {
      try {
        yield;
        yield;
      } finally {
        closed();
      }
    },
  );
  const pending = nav.prepare!(0, 0, 1, 1)!;
  pending.next();
  pending.return();
  expect(closed).toHaveBeenCalledOnce();
  expect(height).not.toHaveBeenCalled();
});

it('releases shared preparation only after the last queued path is cancelled', () => {
  const cache = new StepCache<string, void>(),
    queue = new PathQueue(),
    closed = vi.fn();
  let started = 0;
  function* work() {
    started++;
    try {
      for (let i = 0; i < 1000; i++) yield;
    } finally {
      closed();
    }
  }
  const g: NavGrid = { cell: 1, walkable: () => true, prepare: () => cache.prepare('road', work) };
  const owner = {},
    a = queue.add(owner, findPathSteps(g, { x: 0, z: 0 }, { x: 20, z: 0 }));
  const b = queue.add(owner, findPathSteps(g, { x: 0, z: 0 }, { x: 30, z: 0 }));
  const now = vi.spyOn(performance, 'now').mockReturnValue(0);
  try {
    queue.update();
    expect(started).toBe(1);
    queue.cancel(a);
    expect(closed).not.toHaveBeenCalled();
    queue.remove(owner);
    expect(b.cancelled).toBe(true);
    expect(closed).toHaveBeenCalledOnce();
    queue.clear();
    expect(closed).toHaveBeenCalledOnce();
    const resumed = cache.prepare('road', work);
    resumed.next();
    expect(started).toBe(2);
    resumed.return();
  } finally {
    now.mockRestore();
    queue.clear();
  }
});

it('prepares real unloaded wilderness ground before sampling its interpolated corners', () => {
  const h = headless(),
    w = createWilderness(4242, [], 6),
    paths = pathsOf(w);
  Object.assign(h.ctx, { wilderness: w, cities: { progress: () => 1 } });
  const material = new THREE.MeshBasicMaterial();
  const camps = new WildMonsterCamps(h.ctx, h.physics, new THREE.Group(), material);
  const original = paths.groundAt;
  const read = vi.spyOn(w, 'heightAt');
  const road = vi.spyOn(paths, 'groundAt').mockImplementation((x, z, natural) => {
    expect(paths.groundReady(x, z, x, z)).toBe(true);
    return original(x, z, natural);
  });
  try {
    const nav = camps.group.nav!,
      ix = -1061,
      iz = -1568;
    const work = nav.prepare!(ix, iz, ix + 1, iz + 1)!;
    expect(work.next().done).toBe(false);
    expect(read).not.toHaveBeenCalled();
    finishSteps(work);
    expect(read).toHaveBeenCalledTimes(4);
    expect(nav.prepare!(ix, iz, ix + 1, iz + 1)).toBeUndefined();
    nav.walkable(ix, iz);
    nav.passable!(ix, iz, ix + 1, iz + 1);
    expect(read).toHaveBeenCalledTimes(4);
  } finally {
    read.mockRestore();
    road.mockRestore();
    camps.dispose();
    material.dispose();
  }
});

it('uses loaded chunk heights without scheduling procedural road preparation', () => {
  const h = headless(),
    w = createWilderness(4242, [], 6),
    paths = pathsOf(w);
  Object.assign(h.ctx, { wilderness: w, cities: { progress: () => 1 } });
  const chunk = generateWildChunk(w, -2, -3),
    material = new THREE.MeshBasicMaterial();
  const camps = new WildMonsterCamps(h.ctx, h.physics, new THREE.Group(), material),
    unload = camps.add(chunk);
  const prepare = vi.spyOn(paths, 'prepareGround'),
    height = vi.spyOn(w, 'heightAt');
  try {
    const nav = camps.group.nav!,
      ix = chunk.cx * (TUNING.world.chunkSize / chunk.cell) + 2,
      iz = chunk.cz * (TUNING.world.chunkSize / chunk.cell) + 2;
    expect(nav.prepare!(ix, iz, ix + 1, iz + 1)).toBeUndefined();
    expect(prepare).not.toHaveBeenCalled();
    expect(height).not.toHaveBeenCalled();
  } finally {
    prepare.mockRestore();
    height.mockRestore();
    unload();
    camps.dispose();
    material.dispose();
  }
});

it('avoids preparing roads for flat or water samples and preserves sampled heights', () => {
  const w = createWilderness(4242, [], 6), control = createWilderness(4242, [], 6);
  const prepare = vi.spyOn(pathsOf(w), 'prepareGround');
  const x = -4378.568999999437, z = -6000;
  try {
    const work = w.prepareHeights(x, z, x, z);
    if (work) finishSteps(work);
    expect(prepare).not.toHaveBeenCalled();
    expect(w.heightAt(x, z)).toBe(control.heightAt(x, z));
  } finally { prepare.mockRestore(); }
});
