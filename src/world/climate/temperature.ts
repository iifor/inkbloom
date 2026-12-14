import { TUNING } from '@/content/tuning';
import { lerp, smoothstep } from '../math/noise';
import type { PlanetGeography } from '../planet/geography';

// Game elevations are compressed. On a tropical coast a 90 m ridge is
// still a warm foothill, even on the coldest night of the short game year.
export const WARM_COAST = {
  mean: 26, swing: 2, lapse: 0.10,
  inlandStart: 3000, inlandEnd: 6000,
} as const;
const INNER_LATITUDE = Math.sin(12 * Math.PI / 180);
const OUTER_LATITUDE = Math.sin(26 * Math.PI / 180);

/** Latitude on the sphere, independent of the map face and hemisphere. */
export function tropicalLatitude(planet: PlanetGeography, x: number, z: number): number {
  return 1 - smoothstep(INNER_LATITUDE, OUTER_LATITUDE, Math.abs(planet.direction(x, z).y));
}

/** The broad shoreline grid is also available in the terrain shader. */
export function coastalWarmth(planet: PlanetGeography | undefined, x: number, z: number): number {
  if (!planet) return 0;
  const shore = planet.macroShore(x, z);
  if (shore >= WARM_COAST.inlandEnd) return 0;
  return marineInfluence(shore, tropicalLatitude(planet, x, z));
}

export function marineInfluence(shore: number, latitudeFactor: number): number {
  return latitudeFactor * (1 - smoothstep(WARM_COAST.inlandStart, WARM_COAST.inlandEnd, shore));
}

export function lapseAt(warmth: number): number {
  return lerp(TUNING.season.lapse, WARM_COAST.lapse, warmth);
}

/** Mean at a given height, before the diurnal cycle and local weather. */
export function meanTemperature(yearPhase: number, height = 0, warmth = 0): number {
  const S = TUNING.season;
  const base = lerp(S.meanTemp, WARM_COAST.mean, warmth);
  const swing = lerp(S.tempSwing, WARM_COAST.swing, warmth);
  return base + swing * Math.sin(2 * Math.PI * (yearPhase - 0.125)) - lapseAt(warmth) * height;
}

export const ALPINE_LINE = TUNING.season.meanTemp / TUNING.season.lapse;
export const ALPINE_FADE = 6;

/** Permanent snow starts near the local annual freezing level. */
export function alpineLine(warmth: number): number {
  return lerp(TUNING.season.meanTemp, WARM_COAST.mean, warmth) / lapseAt(warmth);
}

export function alpinePack(height: number, dry = 0, warmth = 0): number {
  const line = alpineLine(warmth);
  return smoothstep(line - ALPINE_FADE, line, height) * (1 - dry);
}

/** Mirror groundSnow in ink-material.ts, before local hot-spring melt. */
export function surfaceSnow(height: number, seaTemp: number, dry: number, fresh: number, warmth = 0): number {
  const settled = snowCover(seaTemp - lapseAt(warmth) * height, dry);
  return Math.max(alpinePack(height, dry, warmth), settled, fresh);
}

/** Sparse snowfall on the dry plateau raises its persistent snowline, in game metres. */
export const DRY_SNOWLINE_RISE = 68;
export const DRY_SNOW_LOSS = 0.60;
/** How much of the ground lies under settled snow at a daily mean temperature, 0..1. */
export function snowCover(temp: number, dryClimate = 0): number {
  const effective = temp + TUNING.season.lapse * DRY_SNOWLINE_RISE * dryClimate;
  return smoothstep(1, -3, effective) * (1 - DRY_SNOW_LOSS * dryClimate);
}
