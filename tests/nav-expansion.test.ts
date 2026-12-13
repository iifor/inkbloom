import { expect, it } from 'vitest';
import { findPath, findPathSteps } from '@/world/nav/path';

it('visits each reachable static cell only once even when a cheaper heap entry arrives late', () => {
  const grid = {
    cell: 1,
    staticSide: 64,
    walkable: (x: number, z: number) => x >= 0 && z >= 0 && x < 64 && z < 64 && x !== 60,
  };
  for (const z of [3, 41]) {
    const search = findPathSteps(grid, { x: 1.5, z: 15.5 }, { x: 63.5, z }, 4500, 1);
    let steps = 0;
    while (!search.next().done) steps++;
    expect(steps).toBe(60 * 64);
  }
});

it('does not expand settled cells again when stale heap entries remain', () => {
  const edges = new Map<string, number>();
  const result = findPath(
    {
      cell: 1,
      walkable: (x, z) => x >= 0 && z >= 0 && x < 28 && z < 28 && x !== 24 && z !== 24,
      passable: (ax, az, bx, bz) => {
        const edge = `${ax},${az}:${bx},${bz}`;
        edges.set(edge, (edges.get(edge) ?? 0) + 1);
        return true;
      },
    },
    { x: 1.5, z: 1.5 },
    { x: 26.5, z: 26.5 },
    4500,
  );
  expect(result).toBeNull();
  // An outgoing cardinal edge is tested once directly, then by its two adjacent diagonals.
  expect(Math.max(...edges.values())).toBeLessThanOrEqual(3);
});

it('yields during a long search and keeps interleaved searches independent', () => {
  let probes = 0;
  const grid = {
    cell: 1,
    walkable: (x: number, z: number) => {
      probes++;
      return x >= 0 && z >= 0 && x < 80 && z < 80 && (x !== 40 || z === 70);
    },
  };
  const from = { x: 1.5, z: 1.5 },
    to = { x: 60.5, z: 1.5 };
  const pending = findPathSteps(grid, from, to, 6000);
  expect(pending.next().done).toBe(false);
  expect(probes).toBeLessThan(1600);
  const other = findPath(grid, { x: 2.5, z: 2.5 }, { x: 8.5, z: 2.5 });
  expect(other?.at(-1)).toEqual({ x: 8.5, z: 2.5 });
  let result = pending.next();
  while (!result.done) result = pending.next();
  expect(result.value).toEqual(findPath(grid, from, to, 6000));
  expect(result.value?.at(-1)).toEqual(to);
});
