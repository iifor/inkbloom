// Unified ecological and settlement placement rules for the open world.
// Keeps 99%+ of structures, plants, landmarks, fish and wildlife grounded in world common sense
// (climate, snowline, marine vs. freshwater, human proximity) while allowing deterministic <=1%
// rare exceptions (desert oases, lone alpine pines, forgotten valley ruins/mills).
import { TUNING } from '@/content/tuning';
import { DRY_SNOWLINE_RISE } from '../climate/temperature';
import { hashAt, unit } from '../math/hash';
import { smoothstep } from '../math/noise';
import { townDistance, type Wilderness } from './generator';

export type WaterKind = 'fresh' | 'brackish' | 'sea';

/** Deterministic rare-exception roll (default 0.8% <= 1%). */
export function rareException(
  seed: number,
  tag: string,
  x: number,
  z: number,
  chance = 0.008,
): boolean {
  return unit(hashAt(seed, `rare:${tag}`, Math.floor(x / 16), Math.floor(z / 16))) < chance;
}

/** Desert dryness in 0..1 (0 = lush/temperate, >=0.45 = arid desert). */
export function aridityAt(w: Wilderness, x: number, z: number): number {
  return w.climate(x, z).aridity ?? 0;
}

/** True in arid desert terrain. */
export function isDesert(w: Wilderness, x: number, z: number, threshold = 0.45): boolean {
  return aridityAt(w, x, z) >= threshold;
}

/** Persistent snow-peak treeline elevation (metres), matching the temperature/snowline model. */
export function treelineAt(w: Wilderness, x: number, z: number): number {
  const dry = w.planet?.dryClimate(x, z) ?? 0;
  return TUNING.season.meanTemp / TUNING.season.lapse + 6 + DRY_SNOWLINE_RISE * dry;
}

/**
 * Vegetation density multiplier (0..1) from altitude treeline:
 * 1.0 below treeline-12m, tapering smoothly to 0 on snowy mountain summits.
 */
export function treelineFactor(w: Wilderness, x: number, z: number, y: number): number {
  const line = treelineAt(w, x, z);
  return 1 - smoothstep(line - 12, line + 2, y);
}

/** Whether water at (x, z) is open ocean, brackish estuary, or inland freshwater. */
export function waterKindAt(w: Wilderness, x: number, z: number): WaterKind {
  if (!w.planet) return 'fresh';
  const shore = w.planet.shore(x, z);
  if (shore < -6) return 'sea';
  if (shore <= 12) return 'brackish';
  return 'fresh';
}

/** True when (x, z) lies near human settlement, roads, or a farmstead. */
export function hasHumanPresence(
  w: Wilderness,
  x: number,
  z: number,
  opts: { readonly hasFarm?: boolean; readonly pathDist?: number; readonly townRange?: number; readonly roadRange?: number } = {},
): boolean {
  if (opts.hasFarm) return true;
  const roadRange = opts.roadRange ?? 85;
  if (opts.pathDist !== undefined && opts.pathDist <= roadRange) return true;
  const townRange = opts.townRange ?? 420;
  for (const e of w.entrancesNear(x, z, 1)) {
    if (townDistance(e, x, z) <= townRange) return true;
  }
  return false;
}
