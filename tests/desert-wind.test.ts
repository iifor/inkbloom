import { DataUtils } from 'three';
import { describe, expect, it } from 'vitest';
import { SAND_GRID, SAND_SPAN, SAND_STEP, SandField, sandLift, type SandTerrain } from '@/engine/render/sand-field';
import { createWilderness, WATER_LEVEL } from '@/world/wilderness/generator';
import { CHARTS } from '@/world/planet/surface';

const cell = (field: SandField, x: number, z: number) => {
  const index = (v: number) => Math.round(v / SAND_STEP) & (SAND_GRID - 1);
  const i = 2 * (index(x) + index(z) * SAND_GRID);
  return { height: DataUtils.fromHalfFloat(field.cells[i]!), loose: DataUtils.fromHalfFloat(field.cells[i + 1]!) };
};

describe('wind over desert sand', () => {
  it('calms smoothly, loses lift on wet ground, and stops in rain or snow', () => {
    expect(sandLift(0, 0, 0, 0)).toBe(0);
    const light = sandLift(2, 0, 0, 0);
    expect(light).toBeGreaterThan(0);
    expect(light).toBeLessThan(sandLift(5, 0, 0, 0));
    expect(sandLift(32, 0, 0, 0)).toBe(1);
    expect(sandLift(2, 0.13, 0, 0)).toBeLessThan(light);
    expect(sandLift(7, 0.25, 0, 0)).toBe(0);
    expect(sandLift(7, 0, 0.27, 0)).toBe(0);
    expect(sandLift(7, 0, 0, 0.4)).toBe(0);
  });

  it('keeps real Zhequan sand out of river channels, oasis grass and other provinces', () => {
    const world = createWilderness(139079317, [], 8);
    const z = CHARTS[3].z;
    const river = world.riverAt(0, z);
    expect(river.half).toBeGreaterThan(0);
    const field = new SandField();
    try {
      field.update(world, river.x, z);
      expect(cell(field, river.x, z).height).toBeLessThan(WATER_LEVEL);
      expect(cell(field, river.x, z).loose).toBe(0);
      expect(cell(field, river.x + river.half + 3, z).loose).toBe(0);
      field.update(world, 846, z);
      expect(cell(field, 846, z).loose).toBe(1);
      field.update(world, 0, 0);
      expect(cell(field, 0, 0).loose).toBe(0);
    } finally { field.texture.dispose(); }
  });

  it('rejects beaches, shallow water and town footprints even in a dry region', () => {
    const field = new SandField();
    const world = createWilderness(4242, [], 7);
    const town = world.townAt(-1696, 1310940)!;
    const terrain: SandTerrain = {
      terrainHeightAt: (x) => x === 0 ? WATER_LEVEL + 0.15 : 10,
      townAt: (x) => x < 0 ? town : null,
      climate: (x) => ({ relief: 0, moisture: 0, water: 0, wildness: 1, aridity: 1, beachCover: x > 12 ? 1 : 0 }),
    };
    try {
      field.update(terrain, 0, 0);
      for (const x of [-12, 0, 16]) expect(cell(field, x, 0).loose).toBe(0);
      expect(cell(field, 8, 0).loose).toBe(1);
    } finally { field.texture.dispose(); }
  });

  it('reuses overlapping samples across origin shifts, and replaces them on world changes', () => {
    expect(512 % SAND_SPAN).toBe(0);
    const field = new SandField();
    let hits = 0;
    const terrain: SandTerrain = {
      terrainHeightAt: (x, z) => { hits++; return 18 + (x % 29) + (z % 11); },
      townAt: () => null,
      climate: () => ({ relief: 0, moisture: 0, water: 0, wildness: 1, aridity: 1 }),
    };
    const z = -1310720;
    try {
      field.update(terrain, -0.25, z);
      const saved = cell(field, 8, z);
      field.update(terrain, -0.15, z);
      expect(hits).toBe(SAND_GRID ** 2);
      field.update(terrain, 0.25, z);
      expect(hits).toBe(SAND_GRID ** 2 + SAND_GRID);
      expect(cell(field, 8, z)).toEqual(saved);
      expect(cell(field, 8 + 512, z - 512)).toEqual(saved);
      field.update({ ...terrain, terrainHeightAt: () => 42 }, 0.25, z);
      expect(cell(field, 8, z).height).toBe(42);
    } finally { field.texture.dispose(); }
  });
});
