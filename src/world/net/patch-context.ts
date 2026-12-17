// What applyPatch needs to know about the world, worked out from the seed alone: town layouts,
// ruins, ink wells and wilderness monsters. The client uses the layouts it has already
// made; the world server makes them on demand, so it can judge a patch in a town nobody has
// sent it the layout of.
import { TUNING } from '@/content/tuning';
import { type CityLayout, townLayout } from '../city/layout';
import type { PatchContext } from '../patch';
import type { Entrance, Wilderness } from '../wilderness/generator';
import { ruinById } from '../wilderness/ruins';
import { inkWellById, wellGuards, wellSeeping } from '../wilderness/ink-wells';
import { chunkMinglanInfluence, wildMonsterById, occupiedMonsterById } from '../wilderness/wild-monsters';
import { travelAltar } from '../city/travel-altar';
import { seepingWellsNear, wildReturnDelay } from '../wilderness/ink-spread';
import { COUNTERATTACK } from '../counterattack';

/** A town's entrance from its id ("c<cx>_<cz>", the chunk its tower stands in). */
export function entranceById(wilderness: Wilderness, id: string): Entrance | null {
  const m = /^c(-?\d+)_(-?\d+)$/.exec(id);
  if (!m) return null;
  const size = TUNING.world.chunkSize;
  return (
    wilderness
      .entrancesNear((Number(m[1]) + 0.5) * size, (Number(m[2]) + 0.5) * size, 0)
      .find((x) => x.cityId === id) ?? null
  );
}

export function worldPatchContext(
  wilderness: Wilderness,
  layoutOf: (id: string) => CityLayout | null,
  progressOf: (id: string) => number,
  occupied: (id: string) => boolean = () => false,
): PatchContext {
  return {
    canOccupyWild: (x, z, radius) => wilderness.townAt(x, z, radius + 4) === null,
    wildReturnDelay: (id, state) => wildReturnDelay(wilderness, state, id, progressOf),
    villageThreat: (city, state) => {
      const e = entranceById(wilderness, city);
      return e ? seepingWellsNear(wilderness, state, e.x, e.z, COUNTERATTACK.threatChunks, progressOf).length : 0;
    },
    springNear: (site, state) => {
      const size = TUNING.world.chunkSize;
      const cx = Math.floor(site.x / size), cz = Math.floor(site.z / size);
      let nearest: { x: number; y: number; z: number } | undefined;
      let distance = Infinity;
      for (let dx = -2; dx <= 2; dx++) for (let dz = -2; dz <= 2; dz++) {
        const well = inkWellById(wilderness, 'w' + (cx + dx) + '_' + (cz + dz));
        if (!well || state.cleansed.has(well.id) || state.heldWells.has(well.id) ||
          !wellSeeping(chunkMinglanInfluence(wilderness, well.cx, well.cz, progressOf))) continue;
        const d = Math.hypot(site.x - well.x, site.z - well.z);
        if (d < distance) { nearest = well; distance = d; }
      }
      if (nearest) return { x: nearest.x, y: nearest.y, z: nearest.z, scene: { kind: 'wild' } };
      for (const radius of [24, 64, 120, 200]) for (let i = 0; i < 12; i++) {
        const x = site.x + radius * Math.cos(i * Math.PI / 6);
        const z = site.z + radius * Math.sin(i * Math.PI / 6);
        const y = wilderness.heightAt(x, z);
        if (y > 1 && !wilderness.townAt(x, z)) return { x, y, z, scene: { kind: 'wild' } };
      }
      return site;
    },
    villageNear: (x, z) => wilderness.entrancesNear(x, z, 1)
      .sort((a, b) => Math.hypot(a.x - x, a.z - z) - Math.hypot(b.x - x, b.z - z))[0]?.cityId
      ?? wilderness.entrancesNear(0, 0, 0)[0]!.cityId,
    cityOf: layoutOf,
    altarOf: (id) => {
      const layout = layoutOf(id);
      return layout ? travelAltar(layout) : null;
    },
    ruinOf: (id) => ruinById(wilderness, id),
    wildMonsterOf: (id) => {
      const m = /^(-?\d+),(-?\d+):/.exec(id);
      if (!m) return null;
      const minglan = chunkMinglanInfluence(wilderness, Number(m[1]), Number(m[2]), progressOf);
      return (
        wildMonsterById(wilderness, id, minglan) ?? (occupied(id) ? occupiedMonsterById(wilderness, id) : null)
      );
    },
    inkWellOf: (id) => {
      const well = inkWellById(wilderness, id);
      if (!well) return null;
      const minglan = chunkMinglanInfluence(wilderness, well.cx, well.cz, progressOf);
      return { well, seeping: wellSeeping(minglan), guards: wellGuards(wilderness, well, minglan) };
    },
  };
}

/** Layouts made on demand, the most recently used kept (the server's way: it has no
 * prefetching worker). Bounded, so asking about ever more towns cannot use up memory. */
export function layoutCache(wilderness: Wilderness, keep = 24): (id: string) => CityLayout | null {
  const cache = new Map<string, CityLayout | null>();
  return (id) => {
    let l = cache.get(id);
    if (l === undefined) {
      const e = entranceById(wilderness, id);
      l = e ? townLayout(e, wilderness) : null;
    } else cache.delete(id);
    // most recently used last; drop the least recently used past the limit
    cache.set(id, l);
    while (cache.size > keep) cache.delete(cache.keys().next().value!);
    return l;
  };
}
