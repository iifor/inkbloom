import { TUNING } from '@/content/tuning';
import { hashAt, unit } from '../math/hash';
import { createNoise2D, smoothstep } from '../math/noise';
import { WATER_LEVEL } from './water-level';

export interface SettlementClimate {
  readonly aridity?: (x: number, z: number) => number;
  readonly treeline?: (x: number, z: number) => number;
  /** Metres to the nearest fresh water (terrain v10+). Desert towns then stand by the water. */
  readonly water?: (x: number, z: number) => number;
  /** Regional arid province factor 0..1 (terrain v11+). */
  readonly dryClimate?: (x: number, z: number) => number;
  /** Flowing river section near (x, z), if any (terrain v11+), for straddling or riverbank siting. */
  readonly nearestRiver?: (x: number, z: number) => { readonly x: number; readonly half: number } | null;
  /** Enable v11 strict siting: desert water hard-binding, swamp avoidance, tighter slope limits. */
  readonly strictSiting?: boolean;
}

/** Cells remain a spatial index, not a row of mandatory settlement sites. */
export function createSettlementSiting(
  seed: number,
  ground: (x: number, z: number) => number,
  climate?: SettlementClimate,
) {
  const density = createNoise2D(hashAt(seed, 'settlement-density'));
  const span = TUNING.structures.cityGrid * TUNING.world.chunkSize;
  const middle = TUNING.world.chunkSize / 2;
  const grid = TUNING.world.cellSize;
  return (gx: number, gz: number, size: number): { ox: number; oz: number } | null => {
    const cx = gx * span + middle,
      cz = gz * span + middle;
    // Broad inhabited regions alternate with quieter countryside, without removing spawn.
    const chance = 0.58 + 0.36 * smoothstep(-0.45, 0.45, density(cx / 2400, cz / 2400));
    if (unit(hashAt(seed, 'settlement-presence', gx, gz)) > chance) return null;
    // Leave two skirts between adjacent footprints, including after terrain-grid snapping.
    const travel = (span - size) / 2 - TUNING.structures.townSkirt - grid;
    const minOx = cx - size / 2 - travel;
    const maxOx = cx - size / 2 + travel;
    const minOz = cz - size / 2 - travel;
    const maxOz = cz - size / 2 + travel;
    const snap = (v: number) => Math.round(v / grid) * grid;
    const candidates: { ox: number; oz: number }[] = [];
    const strict = !!climate?.strictSiting;
    if (strict && climate?.nearestRiver) {
      // Explicitly probe sites straddling both banks and hugging raised east/west terraces of any river in this cell.
      for (const dz of [0, -0.45 * travel, 0.45 * travel]) {
        const mz = cz + dz;
        const river = climate.nearestRiver(cx, mz);
        if (!river || river.half <= 0) continue;
        const oz = snap(mz - size / 2);
        if (oz < minOz || oz > maxOz) continue;
        const offsets = [
          0, // straddle both banks of the river
          river.half + size * 0.36, // east raised bank
          -(river.half + size * 0.36), // west raised bank
        ];
        for (const off of offsets) {
          const ox = snap(river.x + off - size / 2);
          if (ox >= minOx && ox <= maxOx) candidates.push({ ox, oz });
        }
      }
    }
    for (let i = 0; i < 12; i++) {
      const ox = snap(cx - size / 2 + (unit(hashAt(seed, 'site-x', gx, gz, i)) * 2 - 1) * travel);
      const oz = snap(cz - size / 2 + (unit(hashAt(seed, 'site-z', gx, gz, i)) * 2 - 1) * travel);
      candidates.push({ ox, oz });
    }
    let best: { ox: number; oz: number } | null = null;
    let bestScore = Infinity;
    for (const { ox, oz } of candidates) {
      // The hand-placed introductory village is off-centre; protect its outskirts too.
      const [sx, sz] = TUNING.structures.firstTownOrigin;
      const starterSize = TUNING.city.firstCityChunks * TUNING.world.chunkSize;
      const starterGap = Math.hypot(
        Math.max(sx - ox - size, ox - sx - starterSize, 0),
        Math.max(sz - oz - size, oz - sz - starterSize, 0),
      );
      if (starterGap < TUNING.structures.townSkirt * 2) continue;
      let low = Infinity,
        high = -Infinity,
        sum = 0,
        wet = 0,
        marsh = 0,
        dryGround = 0;
      for (const u of [0.1, 0.5, 0.9])
        for (const v of [0.1, 0.5, 0.9]) {
          const h = ground(ox + size * u, oz + size * v);
          low = Math.min(low, h);
          high = Math.max(high, h);
          sum += h;
          if (strict) {
            if (h < WATER_LEVEL + 0.35) wet++;
            else if (h < WATER_LEVEL + 1.45) marsh++;
            else dryGround++;
          } else {
            if (h < WATER_LEVEL + 0.75) wet++;
          }
        }
      const avg = sum / 9;
      if (strict) {
        // Allow straddling a river channel (up to 3 submerged channel samples) provided enough dry
        // raised bank exists, while rejecting flooded lakes, soggy marsh floodplains, and cliffs.
        const maxDrop = avg > 30 ? 20 : 16;
        if (wet > 3 || dryGround < 4 || marsh >= 5 || high - low > maxDrop || avg <= WATER_LEVEL + 1) continue;
      } else {
        // Do not turn a lake or steep mountainside into a giant village platform.
        if (wet > 1 || high - low > 32 || avg <= WATER_LEVEL + 1) continue;
      }
      const mx = ox + size / 2,
        mz = oz + size / 2;
      const treeline = climate?.treeline?.(mx, mz) ?? Infinity;
      // Avoid persistent snow peaks & glaciers (keep <=0.8% rare alpine monastery/outpost).
      if (avg > treeline - 4 && unit(hashAt(seed, 'settlement-alpine', gx, gz)) >= 0.008) continue;
      // Favor gentle, low valleys. Water alongside the footprint is welcome, underneath isn't.
      let bank = Infinity;
      for (const [u, v] of [
        [-0.15, 0.5],
        [1.15, 0.5],
        [0.5, -0.15],
        [0.5, 1.15],
      ])
        bank = Math.min(bank, Math.abs(ground(ox + size * u!, oz + size * v!) - WATER_LEVEL));
      const arid = climate?.aridity?.(mx, mz) ?? 0;
      const dryProvince = climate?.dryClimate?.(mx, mz) ?? 0;
      let thirst = 0;
      if (strict && climate?.water) {
        thirst = Math.max(0, climate.water(mx, mz) - size / 2);
        // Desert towns hard-bind to water (either straddling a river or hugging its raised bank <=45 m).
        if (dryProvince >= 0.5 || arid >= 0.45) {
          if (thirst > 45) continue;
        }
      } else if (climate?.water) {
        // How far the town's edge is from water. In dry country that decides where it stands.
        thirst = Math.max(0, climate.water(mx, mz) - size / 2);
        if (arid >= 0.45 && thirst > 140 && unit(hashAt(seed, 'settlement-desert-site', gx, gz)) >= 0.008)
          continue;
        thirst *= smoothstep(0.2, 0.6, arid);
      } else if (arid >= 0.45) {
        // Desert towns cluster near oases/rivers (sparse) and almost never sit in waterless dunes (<=0.8%).
        const desertChance = bank < 3.5 ? 0.22 : 0.008;
        if (unit(hashAt(seed, 'settlement-desert-site', gx, gz)) >= desertChance) continue;
      }
      // In v11, straddling a flowing river (wet 1..3 with ample dry banks) is welcome in desert/valleys;
      // low soggy marshlands are penalized so towns climb onto firm dry terraces beside the water.
      const waterPenalty = strict
        ? marsh * 14 + Math.max(0, wet - 2) * 10
        : wet * 20;
      const thirstWeight = strict && (dryProvince >= 0.5 || arid >= 0.45) ? 0.9 : 0.08;
      const score =
        (high - low) * 1.4 +
        avg * 0.12 +
        waterPenalty +
        Math.min(bank, 12) * 0.22 +
        arid * 16 +
        Math.min(thirst, 400) * thirstWeight;
      if (score < bestScore) {
        bestScore = score;
        best = { ox, oz };
      }
    }
    return best;
  };
}
