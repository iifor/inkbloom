import { TUNING } from '@/content/tuning';
import type { Entrance } from '../wilderness/generator';
import { CATHEDRAL_MAX_SCALE } from './cathedral';

/** Covers a house's far corners or a spreading tree when its scenery reaches the player.
 * The 32 m rise includes the great tree's conservative 28 m crown bound and 4 m of clearance.
 * Geometry tests keep both allowances honest when village content changes. */
const REACH = 32;
const RISE = 32;

/** A bounded local survey for a cold town whose layout is still in the worker. Sampling the
 * actual city grid catches nearby hills, rather than treating its average height as flat. */
export function cityApproachClearance(
  town: Pick<Entrance, 'ox' | 'oz' | 'size'>,
  heightAt: (x: number, z: number) => number,
  x: number,
  z: number,
): number {
  const cell = TUNING.city.cell;
  const cx = town.ox + Math.floor((x - town.ox) / cell) * cell;
  const cz = town.oz + Math.floor((z - town.oz) / cell) * cell;
  let top = 0;
  for (let dz = -REACH; dz <= REACH + cell; dz += cell)
    for (let dx = -REACH; dx <= REACH + cell; dx += cell)
      top = Math.max(
        top,
        heightAt(
          Math.max(town.ox, Math.min(town.ox + town.size, cx + dx)),
          Math.max(town.oz, Math.min(town.oz + town.size, cz + dz)),
        ),
      );
  // Before the layout arrives the square can be 20% off centre. Towers stand
  // within the 62 m search radius plus the width of the facade and grid rounding.
  const half = town.size / 2;
  const reach = town.size * 0.2 + 84;
  const nearSquare = Math.abs(cx - town.ox - half) <= reach && Math.abs(cz - town.oz - half) <= reach;
  if (nearSquare && town.size >= 3 * TUNING.world.chunkSize) {
    // Allow for the plinth, the 3.8 m terrain spread and 4 m above the finial.
    return top + Math.ceil(27.47 * CATHEDRAL_MAX_SCALE + 8.2);
  }
  return top + RISE;
}
