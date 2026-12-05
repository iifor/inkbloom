// Fixed Grand Teleport Hub Cities (大城跨洲传送阵): one major hub city per continent.
// Only large cities (chunks >= 4) house a Grand Teleport Gate capable of jumping between
// continents; specific smaller villages become reachable across continents once visited.
import { settlementSize } from '../city/settlement';
import { CONTINENTS } from './geography';
import { CHARTS } from './surface';
import type { Entrance, Wilderness } from '../wilderness/generator';

export interface ContinentGate {
  /** City id of this continent's fixed Grand Hub City. */
  readonly id: string;
  readonly entrance: Entrance;
  readonly face: number;
  readonly continent: string;
  readonly name: string;
  readonly x: number;
  readonly z: number;
}

/** Only large towns/cities (chunks >= 4) possess an inter-continent Grand Teleport Gate. */
export function isGrandHubCity(chunks: number): boolean {
  return settlementSize(chunks) === 'town';
}

const cache = new WeakMap<Wilderness, readonly ContinentGate[]>();

/** Fixed Grand Hub Cities for all continents in this planet world (empty in non-planet worlds). */
export function continentGatesOf(w: Wilderness): readonly ContinentGate[] {
  const cached = cache.get(w);
  if (cached) return cached;
  const planet = w.planet;
  if (!planet) {
    cache.set(w, []);
    return [];
  }
  const gates: ContinentGate[] = [];
  for (let face = 0; face < CONTINENTS.length; face++) {
    const region = CONTINENTS[face]!;
    const chart = CHARTS[face]!;
    const [lx, lz] = region.lobes[0]!;
    // Starting continent searches near spawn first; other continents search around their main lobe.
    const cx = face === 0 ? 0 : chart.x + lx * planet.radius;
    const cz = face === 0 ? 0 : chart.z + lz * planet.radius;
    let best: Entrance | null = null;
    let bestScore = Infinity;
    for (const radius of [4, 8, 14]) {
      const candidates = w
        .entrancesNear(cx, cz, radius)
        .filter((e) => planet.region(e.x, e.z)?.name === region.name);
      const large = candidates.filter((e) => isGrandHubCity(e.chunks));
      const pool = large.length ? large : candidates;
      for (const e of pool) {
        const dist = Math.hypot(e.x - cx, e.z - cz);
        // Prefer the largest, closest hub city on this continent.
        const score = dist - e.chunks * 120;
        if (score < bestScore) {
          bestScore = score;
          best = e;
        }
      }
      if (large.length) break;
    }
    if (best) {
      gates.push({
        id: best.cityId,
        entrance: best,
        face,
        continent: region.name,
        name: `${region.name}主城 · 大传送阵`,
        x: best.x,
        z: best.z,
      });
    }
  }
  cache.set(w, gates);
  return gates;
}

export function continentGateById(w: Wilderness, id: string): ContinentGate | null {
  return continentGatesOf(w).find((g) => g.id === id) ?? null;
}
