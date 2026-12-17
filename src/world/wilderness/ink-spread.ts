// An ink well that still seeps keeps the land round it dangerous: defeated monsters come back,
// and the villages nearby are attacked more often. Cleansing the wells ends both.
// Client and server work this out the same way, from the seed and the shared save.
import { TUNING } from '@/content/tuning';
import type { WorldState } from '../state';
import type { Wilderness } from './generator';
import { inkWellById, wellSeeping } from './ink-wells';
import { chunkMinglanInfluence } from './wild-monsters';

type Progress = (city: string) => number;
type Wells = Pick<WorldState, 'cleansed' | 'heldWells'>;

/** Distances to the seeping wells within `chunks` chunks of (x, z), nearest first. */
export function seepingWellsNear(w: Wilderness, state: Wells, x: number, z: number, chunks: number, progressOf: Progress): number[] {
  const size = TUNING.world.chunkSize;
  const cx = Math.floor(x / size), cz = Math.floor(z / size);
  const out: number[] = [];
  for (let dx = -chunks; dx <= chunks; dx++)
    for (let dz = -chunks; dz <= chunks; dz++) {
      const well = inkWellById(w, `w${cx + dx}_${cz + dz}`);
      if (!well || state.cleansed.has(well.id) || state.heldWells.has(well.id) ||
          !wellSeeping(chunkMinglanInfluence(w, well.cx, well.cz, progressOf))) continue;
      out.push(Math.hypot(well.x - x, well.z - z));
    }
  return out.sort((a, b) => a - b);
}

/** Seconds before a defeated wild monster comes back; null while no seeping well is near. */
export function wildReturnDelay(w: Wilderness, state: Wells, id: string, progressOf: Progress): number | null {
  const m = /^(-?\d+),(-?\d+):/.exec(id);
  if (!m) return null;
  const size = TUNING.world.chunkSize, rule = TUNING.combat.wildReturn;
  const nearest = seepingWellsNear(w, state, (Number(m[1]) + 0.5) * size, (Number(m[2]) + 0.5) * size, rule.chunks, progressOf)[0];
  return nearest === undefined ? null : rule.base + rule.perMetre * nearest;
}
