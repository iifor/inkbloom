import { terrainNav } from './grids';

const CAPACITY = 8192;

/** Cache the unchanged terrain shared by neighbouring searches. Direct-mapped slots keep
 * memory bounded during long flights and allocate nothing on hits. Coordinate tags are
 * full numbers: hashing far-away/negative cells can collide, but cannot alias their data.
 * The owner must invalidate after changing any height or obstacle input. */
export function cachedTerrainNav(
  height: (ix: number, iz: number) => number,
  blocked: (ix: number, iz: number) => boolean,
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
  return {
    ...terrainNav(
      (x, z) => {
        const i = slot(x, z);
        if (!(flags[i]! & 1)) {
          heights[i] = height(x, z);
          flags[i]! |= 1;
        }
        return heights[i]!;
      },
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
