import { FISH_SPECIES, type FishHabitat, type FishSpecies } from '@/content/fish';
import { TUNING } from '@/content/tuning';
import { coastalWarmth } from '../climate/temperature';
import { hashAt, unit } from '../math/hash';
import { type Wilderness, WATER_LEVEL, RIVER_X, RIVER_LANE } from './generator';
import { waterKindAt } from './ecology-rules';

/** Open sea first, then depth and meandering river channel; inland open water favours lake fish. */
export function fishHabitat(w: Wilderness, x: number, z: number): FishHabitat {
  if (waterKindAt(w, x, z) === 'sea') return 'sea';
  if (WATER_LEVEL - w.heightAt(x, z) < 1.6) return 'shallows';
  const lane = Math.round((x - TUNING.world.chunkSize / 2 - RIVER_X) / RIVER_LANE);
  const river = w.riverAt(lane, z);
  return Math.abs(x - river.x) < river.half ? 'river' : 'lake';
}

/** Koi are pond fish: away from a town they are the odd escapee, not a wild population. */
const KOI_TOWN_RANGE = 300;
const KOI_WILD = 0.15;

/** How likely each species is here: its habitat's weight, adjusted for the water's climate. */
function weightsAt(w: Wilderness, x: number, z: number, habitat: FishHabitat): number[] {
  if (habitat === 'sea') return FISH_SPECIES.map((s) => s.weights.sea);
  // Trout want cold, clear running water: few in a desert river or a warm tropical one.
  const dry = w.planet?.dryClimate(x, z) ?? 0;
  const warm = coastalWarmth(w.planet, x, z);
  const trout = (1 - 0.9 * dry) * (1 - 0.7 * warm);
  const koi = w.townAt(x, z, KOI_TOWN_RANGE) ? 1 : KOI_WILD;
  // An estuary mixes river fish with sea fish coming in on the tide.
  const estuary = waterKindAt(w, x, z) === 'brackish';
  return FISH_SPECIES.map((s) => {
    let weight = s.weights[habitat];
    if (s.key === 'trout') weight *= trout;
    if (s.key === 'koi') weight *= koi;
    return estuary ? 0.6 * weight + 0.4 * s.weights.sea : weight;
  });
}

export function fishSpeciesAt(w: Wilderness, x: number, z: number): FishSpecies {
  const weights = weightsAt(w, x, z, fishHabitat(w, x, z));
  let pick = unit(hashAt(w.seed, 'fish-species', x, z)) * weights.reduce((sum, v) => sum + v, 0);
  for (let i = 0; i < FISH_SPECIES.length; i++) {
    pick -= weights[i]!;
    if (pick < 0) return FISH_SPECIES[i]!;
  }
  return FISH_SPECIES[0]!;
}
