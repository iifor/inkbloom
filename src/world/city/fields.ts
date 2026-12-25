import { color } from '@/content/palette';
import { groundAt, ROAD_NONE, type CityLayout } from './layout';
import { outlineDistance } from './outline';
import { Rng } from '../math/rng';
import { WATER_LEVEL } from '../wilderness/water-level';

export interface VillageField { x: number; z: number; seed: number; rows: number; length: number }
export function fieldOffset(u: number, v: number, phase: number, length: number) {
  return { x: u + 0.52 * Math.sin(v * 0.36 + phase) + 0.17 * Math.sin(v * 0.93 + u * 0.27),
    z: v + 0.65 * Math.sin(u * 0.63 + phase) + v / length * Math.cos(u * 0.87) };
}

export const fieldPhase = (seed: number) => new Rng(seed).range(0, Math.PI * 2);

const cache = new WeakMap<CityLayout, VillageField[]>();

/** Prefer a broad field beyond the enclosure. Tight villages can use a shorter strip. */
export function villageFields(city: CityLayout): VillageField[] {
  const cached = cache.get(city);
  if (cached) return cached;
  const fields: VillageField[] = [];
  if (city.alpine) {
    cache.set(city, fields);
    return fields;
  }
  const rng = new Rng(city.seed ^ 0x6134b);
  for (let trial = 0; trial < 4600 && !fields.length; trial++) {
    const rows = trial < 3000 ? 9 : 7, length = trial < 3000 ? 17 : 12;
    const hw=Math.ceil(rows*0.6+1.5), hd=Math.ceil(length/2+1.8);
    const x = city.ox + rng.range(hw+1, city.size-hw-1), z = city.oz + rng.range(hd+1, city.size-hd-1);
    const distance = outlineDistance(city,x,z);
    if (distance < (trial < 2000 ? 23 : 12) || distance > 55) continue;
    if (city.trees.some(t => Math.abs(t.x-x)<hw+1 && Math.abs(t.z-z)<hd+1)) continue;
    if (city.arid) {
      // Desert villages only cultivate irrigated oasis soil near water, never dry sand dunes.
      const cx = Math.floor((x - city.ox) / city.cell);
      const cz = Math.floor((z - city.oz) / city.cell);
      const gIdx = cx >= 0 && cz >= 0 && cx < city.n && cz < city.n ? city.groundOf[cz * city.n + cx]! : -1;
      let irrigated = gIdx >= 0 && city.surfaces[gIdx]?.color === color('grass');
      for (let dz = -7; !irrigated && dz <= 7; dz++) {
        for (let dx = -7; !irrigated && dx <= 7; dx++) {
          const ix = cx + dx, iz = cz + dz;
          if (ix >= 0 && iz >= 0 && ix < city.n && iz < city.n && city.water[iz * city.n + ix]) {
            irrigated = true;
          }
        }
      }
      if (!irrigated) continue;
    }
    const y = groundAt(city,x,z);
    let clear = true;
    for (let dx=-hw; clear && dx<=hw; dx+=2) for (let dz=-hd; dz<=hd; dz+=2) {
      const px=x+dx, pz=z+dz, h=groundAt(city,px,pz);
      const i=Math.floor((pz-city.oz)/city.cell)*city.n+Math.floor((px-city.ox)/city.cell);
      if (outlineDistance(city,px,pz)<1 || city.roads[i]!==ROAD_NONE || city.water[i] ||
          city.buildingOf[i] || h<WATER_LEVEL+0.4 || Math.abs(h-y)>1.6) { clear=false; break; }
    }
    if (clear) fields.push({x,z,seed:rng.int(1,0x7fffffff),rows,length});
  }
  cache.set(city,fields);
  return fields;
}
