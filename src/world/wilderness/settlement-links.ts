import { TUNING } from '@/content/tuning';
import { cityCellOf, type Entrance, type Wilderness } from './generator';

export interface SettlementLink {
  readonly id: string;
  readonly a: Entrance;
  readonly b: Entrance;
}

export interface SettlementLinks {
  (a: Entrance): readonly SettlementLink[];
  prepare(a: Entrance): Generator<void, readonly SettlementLink[], void>;
}

/** A bounded relative-neighbourhood graph: nearby villages connect unless a third
 * village provides a shorter route on both sides. Includes diagonals and skips empty cells.
 * From terrain v10 a village with no neighbour in reach (sparse desert towns) joins its nearest
 * one within two cells instead of standing alone. Paths gather links from every town round a
 * query, so a link listed by one end only is still built. */
export function createSettlementLinks(w: Wilderness): SettlementLinks {
  const cache = new Map<string, readonly SettlementLink[]>();
  const chunkSize = TUNING.world.chunkSize;
  const reach = TUNING.structures.cityGrid * chunkSize * 1.8;
  const distance = (a: Entrance, b: Entrance) => Math.hypot(a.x - b.x, a.z - b.z);
  const buildFrom = (a: Entrance, candidates: readonly Entrance[]): readonly SettlementLink[] => {
    const nearby = candidates.filter((b) => b.cityId !== a.cityId && distance(a, b) <= reach);
    let joined = nearby.filter((b) => {
      const ab = distance(a, b);
      return !nearby.some((c) => c !== b && distance(a, c) < ab && distance(b, c) < ab);
    });
    if (!joined.length && w.terrainVersion >= 10) {
      const others = candidates.filter((b) => b.cityId !== a.cityId);
      if (others.length) joined = [others.reduce((m, b) => (distance(a, b) < distance(a, m) ? b : m))];
    }
    const links = joined
      .map((b) => {
        const [from, to] = a.cityId < b.cityId ? [a, b] : [b, a];
        return { id: `t:${from.cityId}:${to.cityId}`, a: from, b: to };
      })
      .sort((a, b) => a.id.localeCompare(b.id));
    cache.set(a.cityId, links);
    return links;
  };
  const fn = ((a: Entrance): readonly SettlementLink[] => {
    const known = cache.get(a.cityId);
    if (known) return known;
    return buildFrom(a, w.entrancesNear(a.x, a.z, 2));
  }) as SettlementLinks;
  fn.prepare = function* (a: Entrance): Generator<void, readonly SettlementLink[], void> {
    const known = cache.get(a.cityId);
    if (known) return known;
    const gx = cityCellOf(Math.floor(a.x / chunkSize));
    const gz = cityCellOf(Math.floor(a.z / chunkSize));
    const candidates: Entrance[] = [];
    for (let dx = -2; dx <= 2; dx++)
      for (let dz = -2; dz <= 2; dz++) {
        const e = w.entranceInCell(gx + dx, gz + dz);
        if (e) candidates.push(e);
        yield;
      }
    return buildFrom(a, candidates);
  };
  return fn;
}
