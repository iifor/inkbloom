// Wilderness ruins, one chance per `ruinGrid`×`ruinGrid` chunks (like Minecraft structures).
import { RUINS } from '@/content/templates';
import { TUNING } from '@/content/tuning';
import { hashAt, unit } from '../math/hash';
import { type Wilderness, WATER_LEVEL } from './generator';
import { rareException, treelineAt } from './ecology-rules';

export interface Ruin {
  /** `r<gx>_<gz>` */
  readonly id: string;
  readonly template: number;
  readonly x: number;
  readonly y: number;
  readonly z: number;
  readonly seed: number;
}

const S = TUNING.structures;
const ATTEMPTS = 12;

export function ruinCellOf(chunk: number): number {
  return Math.floor(chunk / S.ruinGrid);
}

export function ruinInCell(w: Wilderness, gx: number, gz: number): Ruin | null {
  const h0 = hashAt(w.seed, 'ruin', gx, gz);
  if (unit(h0) >= S.ruinChance) return null;
  const size = TUNING.world.chunkSize;
  const span = S.ruinGrid * size;
  for (let a = 0; a < ATTEMPTS; a++) {
    const h = hashAt(w.seed, 'ruin-spot', gx, gz, a);
    const x = gx * span + 24 + unit(h) * (span - 48);
    const z = gz * span + 24 + unit(h >>> 9) * (span - 48);
    // Survey foundations before roads: a path must not change which ruin site was chosen.
    const y = w.terrainHeightAt(x, z);
    if (y <= WATER_LEVEL + 0.75) continue;
    if (Math.hypot(x, z) < 80) continue;
    if (w.townAt(x, z, S.townClearance + 20)) continue;
    // Keep ruins off steep cliffs and high glacier peaks (<=0.8% alpine shrine exception).
    let maxSlope = 0;
    for (const [dx, dz] of [
      [6, 0],
      [-6, 0],
      [0, 6],
      [0, -6],
    ] as const) {
      maxSlope = Math.max(maxSlope, Math.abs(w.terrainHeightAt(x + dx, z + dz) - y));
    }
    if (maxSlope > 3.2) continue;
    if (y > treelineAt(w, x, z) + 4 && !rareException(w.seed, 'alpine-ruin', x, z, 0.008)) continue;
    return {
      id: `r${gx}_${gz}`,
      template: w.terrainVersion >= 9 ? fittingTemplate(w, x, y, z, h0) : h0 % RUINS.length,
      x,
      y,
      z,
      seed: h,
    };
  }
  return null;
}

const RUIN_INDEX = Object.fromEntries(RUINS.map((r, i) => [r.shape, i])) as Record<(typeof RUINS)[number]['shape'], number>;

/** A ruin that belongs where it stands: the old bridge by water, the hill shrine on a rise,
 * the waystation within reach of a town; stone circles and stele groves go anywhere. */
function fittingTemplate(w: Wilderness, x: number, y: number, z: number, h0: number): number {
  const fits = [RUIN_INDEX.circle, RUIN_INDEX.steles];
  let water = false, around = 0;
  for (let k = 0; k < 8; k++) {
    const a = (k / 8) * Math.PI * 2;
    for (const r of [12, 24, 36]) water ||= w.terrainHeightAt(x + Math.cos(a) * r, z + Math.sin(a) * r) <= WATER_LEVEL;
    around += w.terrainHeightAt(x + Math.cos(a) * 24, z + Math.sin(a) * 24) / 8;
  }
  if (water) fits.push(RUIN_INDEX.bridge);
  if (y - around > 0.6) fits.push(RUIN_INDEX.shrine);
  if (w.entrancesNear(x, z, 1).some((t) => Math.hypot(t.x - x, t.z - z) < 340)) fits.push(RUIN_INDEX.waystation);
  // Where something specific fits, it is the likelier find.
  const special = fits.slice(2);
  return special.length && unit(hashAt(h0, 'fit')) < 0.6 ? special[h0 % special.length]! : fits[h0 % fits.length]!;
}

/** Ruins whose centre lies in this chunk. */
export function ruinsInChunk(w: Wilderness, cx: number, cz: number): Ruin[] {
  const r = ruinInCell(w, ruinCellOf(cx), ruinCellOf(cz));
  const size = TUNING.world.chunkSize;
  return r && Math.floor(r.x / size) === cx && Math.floor(r.z / size) === cz ? [r] : [];
}

export function ruinById(w: Wilderness, id: string): Ruin | null {
  const m = /^r(-?\d+)_(-?\d+)$/.exec(id);
  if (!m) return null;
  const r = ruinInCell(w, Number(m[1]), Number(m[2]));
  return r?.id === id ? r : null;
}
