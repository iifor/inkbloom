// Temperature through the year and up the hills. For now only the daily mean (no weather, no
// day/night swing): it sets where snow lies. The renderer does the snow line in GLSL from the
// same numbers (ground-level temperature and `TUNING.season.lapse`).
import { TUNING } from '@/content/tuning';
import { smoothstep } from '../math/noise';

/** Daily mean temperature, °C, `height` metres up, at `yearPhase` (see `calendarAt`). */
export function meanTemperature(yearPhase: number, height = 0): number {
  const S = TUNING.season;
  return S.meanTemp + S.tempSwing * Math.sin(2 * Math.PI * (yearPhase - 0.125)) - S.lapse * height;
}

/** The named snow ranges begin six metres below the tree line. Keep
 * their permanent pack distinct from seasonal snowfall on the plains. */
export const ALPINE_LINE = TUNING.season.meanTemp / TUNING.season.lapse;
export const ALPINE_FADE = 6;
export function alpinePack(height: number, dry = 0): number {
  return smoothstep(ALPINE_LINE - ALPINE_FADE, ALPINE_LINE, height) * (1 - dry);
}

/** Mirror groundSnow in ink-material.ts, before local hot-spring melt. */
export function surfaceSnow(height: number, seaTemp: number, dry: number, fresh: number): number {
  return Math.max(alpinePack(height, dry), snowCover(seaTemp - TUNING.season.lapse * height, dry), fresh);
}

/** Sparse snowfall on the dry plateau raises its persistent snowline, in game metres. */
export const DRY_SNOWLINE_RISE = 68;
export const DRY_SNOW_LOSS = 0.60;
/** How much of the ground lies under settled snow at a daily mean temperature, 0..1. */
export function snowCover(temp: number, dryClimate = 0): number {
  const effective = temp + TUNING.season.lapse * DRY_SNOWLINE_RISE * dryClimate;
  return smoothstep(1, -3, effective) * (1 - DRY_SNOW_LOSS * dryClimate);
}
