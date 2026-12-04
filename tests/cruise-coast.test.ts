import { afterEach, expect, it, vi } from 'vitest';
import { CruiseCoastSurvey, CRUISE_SAMPLES } from '@/engine/render/cruise-coast';
import { WATER_LEVEL } from '@/world/wilderness/water-level';

afterEach(() => vi.restoreAllMocks());
const shore = (x: number, z: number) => Math.sin(x / 10000) * 5000 + Math.cos(z / 12000) * 3000;
const height = (x: number, z: number) => 20 + Math.cos((x + z) / 10000) * 30;
function expected(x: number, z: number, coast = shore, ground = height) {
  const data = new Uint8Array(CRUISE_SAMPLES ** 2 * 2);
  for (let row = 0; row < CRUISE_SAMPLES; row++)
    for (let col = 0; col < CRUISE_SAMPLES; col++) {
      const wx = x + (col - 32) * 2048,
        wz = z + (row - 32) * 2048;
      const c = coast(wx, wz),
        h = c > 0 ? ground(wx, wz) : WATER_LEVEL - 32;
      data[(row * CRUISE_SAMPLES + col) * 2] = Math.round(255 * Math.min(1, Math.max(0, 0.5 + c / 16384)));
      data[(row * CRUISE_SAMPLES + col) * 2 + 1] = Math.round(
        255 * Math.min(1, Math.max(0, (h - WATER_LEVEL + 32) / 128)),
      );
    }
  return data;
}

it('bounds cold sampling, publishes identical complete data, and reuses overlapping coverage', () => {
  let now = 0,
    calls = 0;
  vi.spyOn(performance, 'now').mockImplementation(() => (now += 0.01));
  const planet = {
    coast: (x: number, z: number) => {
      calls++;
      return shore(x, z);
    },
  };
  const grid = new CruiseCoastSurvey();
  expect(grid.update(planet, 1460970.1, 6577.5, height, 0.2)).toBeUndefined();
  let result: ReturnType<typeof grid.update>;
  for (let i = 0; i < 1000 && !result; i++) {
    calls = 0;
    result = grid.update(planet, 1460970.1, 6577.5, height, 0.2);
    expect(calls).toBeLessThanOrEqual(20);
  }
  expect(result).toBeDefined();
  expect(result!.data).toEqual(expected(result!.x, result!.z));
  const previous = result!,
    saved = previous.data.slice();
  expect(grid.update(planet, previous.x, previous.z, height)).toBeUndefined();
  calls = 0;
  result = undefined;
  for (let i = 0; i < 1000 && !result; i++)
    result = grid.update(planet, previous.x - 2048, previous.z, height, 0.2);
  expect(result!.data).toEqual(expected(previous.x - 2048, previous.z));
  expect(calls).toBe(CRUISE_SAMPLES);
  expect(previous.data).toEqual(saved);
});

it('abandons obsolete partial work after teleport or changing worlds', () => {
  let now = 0;
  vi.spyOn(performance, 'now').mockImplementation(() => (now += 0.01));
  const grid = new CruiseCoastSurvey(),
    original = { coast: shore },
    other = { coast: () => -3000 };
  expect(grid.update(original, 0, 0, height, 0.2)).toBeUndefined();
  expect(grid.update(original, 400000, -900000, height, 0.2)).toBeUndefined();
  const ready = grid.update(other, -2048, 2048, height, 100);
  expect(ready!.x).toBe(-2048);
  expect(ready!.z).toBe(2048);
  expect(ready!.data).toEqual(expected(-2048, 2048, other.coast));
});
