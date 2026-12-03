import { terrainNav } from './grids';
import type { NavPreparation } from './path';

const CAPACITY = 8192;

/** Cache the unchanged terrain shared by neighbouring searches. Direct-mapped slots keep
 * memory bounded during long flights and allocate nothing on hits. Coordinate tags are
 * full numbers: hashing far-away/negative cells can collide, but cannot alias their data.
 * The owner must invalidate after changing any height or obstacle input. */
export function cachedTerrainNav(
  height: (ix: number, iz: number) => number,
  blocked: (ix: number, iz: number) => boolean,
  prepare?: NavPreparation,
) {
  const xs = new Float64Array(CAPACITY);
  const zs = new Float64Array(CAPACITY);
  const heights = new Float64Array(CAPACITY);
  // 1: height known, 2: obstacle known, 4: blocked.
  const flags = new Uint8Array(CAPACITY);
  const slot = (x: number, z: number): number => {
    const i = (Math.imul(x, 73856093) ^ Math.imul(z, 19349663)) & (CAPACITY - 1);
    if (xs[i] !== x || zs[i] !== z) {
      xs[i] = x;
      zs[i] = z;
      flags[i] = 0;
    }
    return i;
  };
  const sampleHeight = (x: number, z: number): number => {
    const i = slot(x, z);
    if (!(flags[i]! & 1)) {
      heights[i] = height(x, z);
      flags[i]! |= 1;
    }
    return heights[i]!;
  };
  const sampleRegion = (x0: number, z0: number, x1: number, z1: number): void => {
    for (let x = x0; x <= x1; x++)
      for (let z = z0; z <= z1; z++) sampleHeight(x, z);
  };
  function* prepareRegion(work: Generator<void, void>, x0: number, z0: number, x1: number, z1: number): Generator<void, void> {
    yield* work;
    // Cache the final heights before returning to the search; later queries need no
    // road generation even if another search or streamer evicts the road buckets.
    sampleRegion(x0, z0, x1, z1);
  }
  const prepareNav: NavPreparation = (x0, z0, x1, z1) => {
    for (let x = x0; x <= x1; x++)
      for (let z = z0; z <= z1; z++)
        if (!(flags[slot(x, z)]! & 1)) {
          const work = prepare!(x0, z0, x1, z1);
          if (work) return prepareRegion(work, x0, z0, x1, z1);
          sampleRegion(x0, z0, x1, z1);
          return;
        }
  };
  return {
    prepare: prepare ? prepareNav : undefined,
    ...terrainNav(
      sampleHeight,
      (x, z) => {
        const i = slot(x, z);
        if (!(flags[i]! & 2)) flags[i]! |= 2 | (blocked(x, z) ? 4 : 0);
        return !!(flags[i]! & 4);
      },
    ),
    invalidate: (): void => {
      flags.fill(0);
    },
  };
}
