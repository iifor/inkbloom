import { TUNING } from '@/content/tuning';
import { hashAt, unit } from '../math/hash';

export function peacefulChanceForSeed(seed: number): number {
  const [min, max] = TUNING.city.peacefulChanceRange;
  return min + (max - min) * unit(hashAt(seed, 'peaceful-village-chance'));
}

/** Independent of layout generation and visit order; old saves override this default. */
export function startsPeaceful(seed: number, cityId: string, chance = peacefulChanceForSeed(seed)): boolean {
  const match = /^c(-?\d+)_(-?\d+)$/.exec(cityId);
  if (!match) return false;
  const cx = Number(match[1]);
  const cz = Number(match[2]);
  const [firstX, firstZ] = TUNING.structures.firstCityChunk;
  return (
    (cx === firstX && cz === firstZ) ||
    unit(hashAt(seed, 'peaceful-village', cx, cz)) < chance
  );
}
