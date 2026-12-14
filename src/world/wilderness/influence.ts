// Nearby settlements determine the blend between the two domains.
// The renderer evaluates the same falloff per vertex.
import { TUNING } from '@/content/tuning';
import { smoothstep } from '../math/noise';
import type { Entrance } from './generator';

export interface CityInfluence {
  /** Centre and half width. Influence falls off from the village wall. */
  readonly x: number;
  readonly z: number;
  readonly half: number;
  /** 0 = Xuanmo, 1 = Minglan. */
  readonly progress: number;
}

export function falloff(distance: number): number {
  return 1 - smoothstep(TUNING.influence.innerRadius, TUNING.influence.outerRadius, distance);
}

/** Minglan influence at a point. A cleansed well suppresses local Xuanmo influence. */
export function minglanInfluenceAt(
  x: number,
  z: number,
  cities: readonly CityInfluence[],
  wells: readonly { readonly x: number; readonly z: number; readonly r: number }[] = [],
): number {
  let xuanmo = 0;
  for (const c of cities) {
    const d = Math.hypot(Math.max(Math.abs(x - c.x) - c.half, 0), Math.max(Math.abs(z - c.z) - c.half, 0));
    xuanmo = Math.max(xuanmo, (1 - c.progress) * falloff(d));
  }
  for (const w of wells) xuanmo *= smoothstep(w.r * 0.55, w.r, Math.hypot(x - w.x, z - w.z));
  return 1 - xuanmo;
}

/** Influence of a town on its surroundings. */
export function influenceOf(e: Entrance, progress: number): CityInfluence {
  return { x: e.x, z: e.z, half: e.size / 2, progress };
}
