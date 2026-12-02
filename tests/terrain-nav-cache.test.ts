import * as THREE from 'three';
import { describe, expect, it, vi } from 'vitest';
import { TUNING } from '@/content/tuning';
import { terrainNav } from '@/world/nav/grids';
import { cachedTerrainNav } from '@/world/nav/terrain-cache';
import { findPath, findPathSteps } from '@/world/nav/path';
import { WATER_LEVEL, createWilderness } from '@/world/wilderness/generator';
import { generateWildChunk } from '@/world/wilderness/chunk';
import { WildMonsterCamps } from '@/systems/wilderness/wild-monster-camps';
import { headless } from './support/headless';

describe('unchanged terrain navigation', () => {
  it('shares height and obstacle reads across walkability and directed steps', () => {
    const height = vi.fn(() => WATER_LEVEL + 3);
    const blocked = vi.fn(() => false);
    const nav = cachedTerrainNav(height, blocked);
    for (let i = 0; i < 100; i++) {
      expect(nav.walkable(0, 0)).toBe(true);
      expect(nav.walkable(1, 0)).toBe(true);
      expect(nav.passable!(0, 0, 1, 0)).toBe(true);
      expect(nav.passable!(1, 0, 0, 0)).toBe(true);
    }
    expect(height).toHaveBeenCalledTimes(2);
    expect(blocked).toHaveBeenCalledTimes(2);
  });

  it('keeps blocked and height samples separate, including zero and water heights', () => {
    const height = vi.fn(() => WATER_LEVEL);
    const nav = cachedTerrainNav(height, (x) => x === 0);
    expect(nav.walkable(0, 0)).toBe(false);
    expect(height).not.toHaveBeenCalled();
    expect(nav.walkable(1, 0)).toBe(false);
    expect(nav.walkable(1, 0)).toBe(false);
    expect(height).toHaveBeenCalledTimes(1);
    expect(nav.passable!(0, 0, 1, 0)).toBe(true);
    expect(height).toHaveBeenCalledTimes(2);
  });

  it.each([8192, 2 ** 32, -(2 ** 32)])('does not alias cells whose hash collides at offset %s', (dx) => {
    const height = (x: number) => WATER_LEVEL + (x === 0 ? 2 : 20);
    const blocked = (x: number) => x !== 0;
    const nav = cachedTerrainNav(height, blocked),
      live = terrainNav(height, blocked);
    for (let i = 0; i < 10; i++) {
      expect(nav.walkable(0, -1)).toBe(true);
      expect(nav.walkable(dx, -1)).toBe(false);
      expect(nav.passable!(0, -1, dx, -1)).toBe(live.passable!(0, -1, dx, -1));
      expect(nav.passable!(dx, -1, 0, -1)).toBe(live.passable!(dx, -1, 0, -1));
    }
  });

  it('refreshes water, cliffs and obstacles together on invalidation', () => {
    let loaded = false;
    const height = (x: number) => WATER_LEVEL + (loaded ? (x === 1 ? 0 : 40) : 2);
    const blocked = (x: number) => loaded && x === -1;
    const nav = cachedTerrainNav(height, blocked),
      live = terrainNav(height, blocked);
    for (const state of [false, true, false, true]) {
      loaded = state;
      nav.invalidate();
      for (let x = -2; x <= 2; x++) {
        expect(nav.walkable(x, 0)).toBe(live.walkable(x, 0));
        expect(nav.passable!(x, 0, x + 1, 0)).toBe(live.passable!(x, 0, x + 1, 0));
        expect(nav.passable!(x + 1, 0, x, 0)).toBe(live.passable!(x + 1, 0, x, 0));
      }
    }
  });

  it('keeps routes identical while avoiding repeated terrain surveys', () => {
    const height = vi.fn((x: number, z: number) => WATER_LEVEL + 3 + ((x + z) % 3) * 0.25);
    const blocked = vi.fn(
      (x: number, z: number) => x < -20 || x > 20 || z < -20 || z > 20 || (x === 0 && z !== 15),
    );
    const nav = cachedTerrainNav(height, blocked),
      live = terrainNav(height, blocked);
    const c = nav.cell,
      from = { x: -10.5 * c, z: -10.5 * c },
      to = { x: 10.5 * c, z: -10.5 * c };
    const expected = findPath(live, from, to);
    expect(expected?.at(-1)).toEqual(to);
    const original = height.mock.calls.length + blocked.mock.calls.length;
    height.mockClear();
    blocked.mockClear();
    expect(findPath(nav, from, to)).toEqual(expected);
    expect(height.mock.calls.length + blocked.mock.calls.length).toBeLessThan(original / 5);
    const sampled = height.mock.calls.length + blocked.mock.calls.length;
    expect(findPath(nav, from, to)).toEqual(expected);
    // Fixed slots can evict colliding cells, but a repeated route still avoids most reads.
    expect(height.mock.calls.length + blocked.mock.calls.length - sampled).toBeLessThan(sampled / 2);
  });

  it('supports suspended searches sharing the cache across terrain invalidation', () => {
    let closed = false;
    const height = () => WATER_LEVEL + 2;
    const blocked = (x: number, z: number) =>
      x < 0 || x > 80 || z < 0 || z > 80 || (x === 40 && (closed || z !== 70));
    const nav = cachedTerrainNav(height, blocked),
      live = terrainNav(height, blocked);
    const from = { x: nav.cell * 2.5, z: nav.cell * 2.5 },
      to = { x: nav.cell * 70.5, z: nav.cell * 2.5 };
    const a = findPathSteps(nav, from, to, 6000),
      b = findPathSteps(live, from, to, 6000);
    expect(a.next().done).toBe(false);
    expect(b.next().done).toBe(false);
    closed = true;
    nav.invalidate();
    const finish = (g: typeof a) => {
      let r = g.next();
      while (!r.done) r = g.next();
      return r.value;
    };
    expect(finish(a)).toEqual(finish(b));
  });
});

it('invalidates real wilderness navigation when chunks load and unload', () => {
  const h = headless(),
    w = createWilderness(h.ctx.state.seed);
  Object.assign(h.ctx, { wilderness: w, cities: { progress: () => 1 } });
  const material = new THREE.MeshBasicMaterial();
  const camps = new WildMonsterCamps(h.ctx, h.physics, new THREE.Group(), material);
  const generated = generateWildChunk(w, -2, -3);
  const chunk = { ...generated, trees: [...generated.trees] };
  const n = TUNING.world.chunkSize / chunk.cell,
    ix = chunk.cx * n + 2,
    iz = chunk.cz * n + 2;
  const heightSpy = vi.spyOn(w, 'heightAt').mockReturnValue(WATER_LEVEL + 2);
  const townSpy = vi.spyOn(w, 'townAt').mockReturnValue(null);
  // A water cell and a tree test both sources of streamed navigation changes.
  chunk.heights.fill(WATER_LEVEL + 2);
  chunk.heights[2 * n + 2] = WATER_LEVEL;
  chunk.trees.push({ ...chunk.trees[0]!, x: (ix + 1.5) * chunk.cell, z: (iz + 0.5) * chunk.cell });
  let unload: (() => void) | undefined;
  try {
    const nav = camps.group.nav!;
    expect(nav.walkable(ix, iz)).toBe(true);
    expect(nav.walkable(ix + 1, iz)).toBe(true);
    unload = camps.add(chunk);
    expect(camps.group.nav).toBe(nav);
    expect(nav.walkable(ix, iz)).toBe(false);
    expect(nav.walkable(ix + 1, iz)).toBe(false);
    unload();
    unload = undefined;
    expect(nav.walkable(ix, iz)).toBe(true);
    expect(nav.walkable(ix + 1, iz)).toBe(true);
  } finally {
    unload?.();
    camps.dispose();
    material.dispose();
    heightSpy.mockRestore();
    townSpy.mockRestore();
  }
});
