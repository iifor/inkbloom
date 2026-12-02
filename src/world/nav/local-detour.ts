import { findPathSteps, type Waypoint } from './path';

/** A small, body-sized grid for obstacles that are missing from the scene's coarse map. */
export function* localDetourSteps(
  origin: Waypoint, goal: Waypoint, floor: (x: number, z: number) => number | null, stepHeight: number,
): Generator<void, Waypoint[]> {
  const cell = 0.5, radius = 20, count = 81;
  const ox = origin.x - radius - cell / 2, oz = origin.z - radius - cell / 2;
  const heights = new Map<number, number | null>();
  const sample = (ix: number, iz: number) => {
    const key = iz * count + ix;
    if (!heights.has(key)) heights.set(key, floor(ox + (ix + 0.5) * cell, oz + (iz + 0.5) * cell));
    return heights.get(key) ?? null;
  };
  const dx = goal.x - origin.x, dz = goal.z - origin.z, distance = Math.hypot(dx, dz);
  const target = distance <= 18 ? goal : { x: origin.x + dx * 18 / distance, z: origin.z + dz * 18 / distance };
  return (yield* findPathSteps({
    cell, ox, oz,
    walkable: (x, z) => x >= 0 && z >= 0 && x < count && z < count && sample(x, z) != null,
    passable: (ax, az, bx, bz) => {
      const from = sample(ax, az), to = sample(bx, bz);
      return to !== null && (from === null || Math.abs(from - to) <= stepHeight);
    },
  }, origin, target, 3000, 16)) ?? [];
}
