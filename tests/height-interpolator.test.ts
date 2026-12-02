import { describe, expect, it, vi } from 'vitest';
import { TUNING } from '@/content/tuning';
import { heightInterpolator } from '@/world/wilderness/height-interpolator';
import { createWilderness } from '@/world/wilderness/generator';
import { TERRAIN_VERSION } from '@/world/wilderness/terrain-version';

const reference = (cell: number, sample: (x: number, z: number) => number, x: number, z: number) => {
  const gx = x / cell,
    gz = z / cell,
    ix = Math.floor(gx),
    iz = Math.floor(gz);
  const u = gx - ix,
    v = gz - iz;
  if (u === 0 && v === 0) return sample(ix, iz);
  const east = sample(ix + 1, iz),
    south = sample(ix, iz + 1);
  return u + v <= 1
    ? (1 - u - v) * sample(ix, iz) + u * east + v * south
    : (u + v - 1) * sample(ix + 1, iz + 1) + (1 - v) * east + (1 - u) * south;
};

describe('immutable terrain cell interpolation', () => {
  it('reads only one corner for a grid point, including cached zero and negative heights', () => {
    const sample = vi.fn((x: number) => x);
    const height = heightInterpolator(4, sample);
    expect(height(0, 0)).toBe(0);
    expect(height(0, 0)).toBe(0);
    expect(sample.mock.calls).toEqual([[0, 0]]);
    expect(height(-4, 0)).toBe(-1);
    expect(height(-4, 0)).toBe(-1);
    expect(sample.mock.calls).toEqual([
      [0, 0],
      [-1, 0],
    ]);
  });

  it('reuses the three needed corners and only reads the fourth when crossing the diagonal', () => {
    const sample = vi.fn((x: number, z: number) => x * x + z);
    const height = heightInterpolator(4, sample);
    for (let i = 0; i < 100; i++) height(0.5 + i / 200, 0.5);
    expect(sample.mock.calls).toEqual([
      [1, 0],
      [0, 1],
      [0, 0],
    ]);
    for (let i = 0; i < 100; i++) height(3, 3 - i / 200);
    expect(sample.mock.calls).toEqual([
      [1, 0],
      [0, 1],
      [0, 0],
      [1, 1],
    ]);
    height(0, 0);
    height(1, 1);
    expect(sample).toHaveBeenCalledTimes(4);
  });

  it.each([1, 4, 0.25])('matches the uncached triangles exactly at cell size %s', (cell) => {
    const sample = (x: number, z: number) => Math.fround(Math.sin(x * 0.17) * 300 + Math.cos(z * 0.31) * 70);
    const height = heightInterpolator(cell, sample);
    const fractions = [0, 1e-9, 0.125, 0.499999999, 0.5, 0.500000001, 0.875, 1 - 1e-9, 1];
    for (const x of [0, -1, 31, 32, -32, -33, 999999, -999999])
      for (const z of [0, -1, 31, -32])
        for (const u of fractions)
          for (const v of fractions) {
            const px = (x + u) * cell,
              pz = (z + v) * cell;
            expect(height(px, pz)).toBe(reference(cell, sample, px, pz));
          }
  });

  it('refreshes its bounded cell when travelling away and returning', () => {
    const sample = vi.fn((x: number, z: number) => x - z);
    const height = heightInterpolator(4, sample);
    const first = height(-0.5, -0.5);
    for (let i = 0; i < 20000; i++) expect(height(4 * i, -8 * i)).toBe(3 * i);
    const calls = sample.mock.calls.length;
    expect(height(-0.5, -0.5)).toBe(first);
    expect(sample.mock.calls.length - calls).toBe(3);
  });

  it('keeps independent surfaces and worlds separate, including nested terrain sampling', () => {
    const terrain = heightInterpolator(4, (x, z) => x + z);
    const road = heightInterpolator(4, (x, z) => terrain(x * 4, z * 4) + 0.1);
    const otherWorld = heightInterpolator(4, (x, z) => -x - z);
    for (let i = 0; i < 50; i++) {
      const x = i * 0.1,
        z = i * 0.02;
      expect(road(x, z)).toBe(reference(4, (ix, iz) => terrain(ix * 4, iz * 4) + 0.1, x, z));
      expect(otherWorld(x, z)).toBe(reference(4, (ix, iz) => -ix - iz, x, z));
    }
  });
});

it.each([1, 2, TERRAIN_VERSION] as const)(
  'preserves real terrain and road triangle heights in terrain version %s',
  (version) => {
    const world = createWilderness(4242, [], version),
      corners = createWilderness(4242, [], version);
    const cell = TUNING.world.cellSize;
    for (const kind of ['terrainHeightAt', 'heightAt'] as const) {
      const sample = (x: number, z: number) => corners[kind](x * cell, z * cell);
      for (const [x, z] of [
        [64, 64],
        [-5355, -5280],
        [-4242, -6210],
        [128, -128],
        [-6000, -6000],
      ])
        for (const [dx, dz] of [
          [0, 0],
          [0.2, 0.3],
          [0.7, 0.9],
          [-0.2, -0.9],
          [3.99, 4.01],
        ])
          expect(world[kind](x! + dx!, z! + dz!)).toBe(reference(cell, sample, x! + dx!, z! + dz!));
    }
  },
);
