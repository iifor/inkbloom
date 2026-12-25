// The wilderness is a set of global functions of (seed, x, z). Nothing here depends on which
// chunks were generated before, so neighbouring chunks always agree along their shared edge.
import { BIOME_INDEX, climateBiome, type ClimateSample } from '@/content/biomes';
import { TUNING } from '@/content/tuning';
import type { Face } from '../city/layout';
import { settlementChunks } from '../city/settlement';
import { hashAt, hashInts } from '../math/hash';
import { createNoise2D, fbm, lerp, smoothstep, type Noise2D } from '../math/noise';
import { pathsOf } from './paths';
import { WATER_LEVEL } from './water-level';
import { createLandforms } from './landforms';
import { createDrainage, type Drainage } from './drainage';
import { TERRAIN_VERSION, type TerrainVersion } from './terrain-version';
import { RIVER_LANE, RIVER_ORIGIN, RIVER_X } from './river-corridors';
import { createSettlementSiting } from './settlement-siting';
import { heightInterpolator } from './height-interpolator';
import { FifoCache } from '../fifo-cache';
import { PlanetGeography } from '../planet/geography';
import { DRY_SNOWLINE_RISE } from '../climate/temperature';

export { WATER_LEVEL } from './water-level';
/** Rivers run north–south, this many metres apart, the first this far east of spawn. */
export { RIVER_LANE, RIVER_X } from './river-corridors';
/** Height above the water where the sandy bank gives way to a full meadow. */
export const BANK_HEIGHT = 0.9;

interface RiverSection {
  x: number;
  half: number;
  /** Signed outlet strength along the river's z axis. Absent on inland reaches. */
  outlet?: number;
}

/** Exposed sand also follows the old riverbeds in the climate map, including on dry ground. */
export function riverbedMeadow(s: ClimateSample): number {
  const meadow = 1 - smoothstep(0.24, 0.4, s.wildness) * (1 - smoothstep(0.025, 0.065, s.water));
  return meadow * (1 - (s.aridity ?? 0)) * (1 - (s.beachCover ?? 0));
}

/** A town: where it stands in the world. The name is historical (towns used to be entered
 * through a door in the wilderness); every system that keys on a city still uses it. */
export interface Entrance {
  /** Stable city id; also the key of its save data. */
  readonly cityId: string;
  /** World position of the town's centre. */
  readonly x: number;
  readonly z: number;
  /** The town's average ground height; its hills rise and fall about it. */
  readonly y: number;
  /** The town's north-west corner (smallest x and z) and side length, metres. */
  readonly ox: number;
  readonly oz: number;
  readonly size: number;
  readonly seed: number;
  /** City size in blocks per side. */
  readonly chunks: number;
  /** The wall the main gate is in: the one facing the world origin, so the first approach
   * from spawn meets it. */
  readonly gate: Face;
}

/** Metres from a point to a town's footprint; 0 inside it. */
export function townDistance(e: Entrance, x: number, z: number): number {
  const dx = Math.max(e.ox - x, 0, x - e.ox - e.size);
  const dz = Math.max(e.oz - z, 0, z - e.oz - e.size);
  return Math.hypot(dx, dz);
}

export interface Wilderness {
  readonly planet?: PlanetGeography;
  readonly seed: number;
  readonly terrainVersion: TerrainVersion;
  /** Towns loaded from older saves keep their original footprint. */
  readonly legacyTowns: readonly string[];
  climate(x: number, z: number): ClimateSample;
  biomeAt(x: number, z: number): number;
  /** Ground height including riverbeds, lake shelves and the level ground of towns. */
  heightAt(x: number, z: number): number;
  /** Prepare only the road earthwork needed by height samples in this world-space box. */
  prepareHeights(x0: number, z0: number, x1: number, z1: number): Generator<void, void> | undefined;
  /** Surveyed terrain before road cut/fill. Routing must use this to avoid feedback. */
  terrainHeightAt(x: number, z: number): number;
  /** Ground height before water channels and town levelling. */
  rawHeightAt(x: number, z: number): number;
  entranceInCell(gx: number, gz: number): Entrance | null;
  /** Towns whose grid cell is within `cells` of the cell containing (x, z). */
  entrancesNear(x: number, z: number, cells?: number): Entrance[];
  /** The town whose footprint, grown by `margin` metres, contains the point. */
  townAt(x: number, z: number, margin?: number): Entrance | null;
  /** River `lane` (rivers run north–south, `RIVER_LANE` metres apart) at z: the x of its middle
   * and its half-width there (zero for an inactive desert corridor). */
  riverAt(lane: number, z: number): RiverSection;
  waterGuidesAt: Drainage['waterGuidesAt'];
  /** Metres to the nearest fresh water (river bank, lake shore or side stream), capped at
   * `limit`. Zero in the water. The sea does not count. */
  waterDistance(x: number, z: number, limit: number): number;
}

/** How far a desert river's banks stay damp, in metres from the water: wider rivers water more
 * land (v10). About the inner 40% of this reach is green enough to farm. */
const riverDampReach = (half: number): number => 120 + 10 * Math.min(half, 24);
/** The same for a lake shore or a side stream. */
const SHORE_DAMP_REACH = 220;

const W = TUNING.world;
const S = TUNING.structures;
/** 0..1 from the low bits of a hash. */
const unit = (h: number): number => (h & 0x3ff) / 1024;

export function cityCellOf(chunk: number): number {
  const half = Math.floor(S.cityGrid / 2);
  return Math.floor((chunk + half) / S.cityGrid);
}

export function createWilderness(
  seed: number,
  legacyTowns: readonly string[] = [],
  terrainVersion: TerrainVersion = TERRAIN_VERSION,
  circumference?: number,
): Wilderness {
  const planet = terrainVersion >= 7 ? new PlanetGeography(seed, circumference) : undefined;
  const legacy = new Set(legacyTowns);
  const n = (salt: string): Noise2D => createNoise2D(hashAt(seed, salt));
  const reliefN = n('relief');
  const moistN = n('moisture');
  const waterN = n('water');
  const baseN = n('base');
  const hillN = n('hills');
  const peakN = n('peaks');

  const bends = n('river-bends');
  const spawn = W.chunkSize / 2;
  const landforms = createLandforms(seed);
  const desertRiverSeed = hashAt(seed, 'desert-rivers');
  const hasRiver = terrainVersion >= 8 && planet ? (lane: number, z: number) => {
    if ((planet.region(RIVER_ORIGIN + lane * RIVER_LANE, z)?.moisture ?? 0) >= -0.25) return true;
    // Keep one of the middle two lanes in each group of four. The choice is
    // constant along the river, so it stays connected from inland to its estuary.
    const group = Math.floor((lane + 2) / 4);
    return lane === group * 4 - 1 + (hashInts(desertRiverSeed, group) & 1);
  } : undefined;
  const drainage = createDrainage(seed, landforms.heightAt, terrainVersion >= 3, terrainVersion >= 6, hasRiver);
  // Preserve the introductory valley, then gradually reveal the larger regions.
  const regional = (x: number, z: number) =>
    terrainVersion === 1 ? 0 : smoothstep(700, 1100, Math.hypot(x - spawn, z - spawn));

  // Continuous channels cross chunk boundaries. The first one crosses the route to the city.
  const riverMiddle = (lane: number, z: number): number => {
    const t = (z - spawn) / 155;
    return spawn + RIVER_X + lane * RIVER_LANE + 29 * bends(lane + 0.3, t) + 12 * Math.sin(t * 1.8);
  };
  const riverHalf = (z: number): number => 11 + 15 * smoothstep(0.1, 0.7, bends(4.3, z / 270));
  const riverDistance = (x: number, z: number): number =>
    Math.abs(x - riverMiddle(Math.round((x - spawn - RIVER_X) / RIVER_LANE), z));

  // Height-only queries need no moisture noise or climate object.
  const reliefAt = (x: number, z: number) => fbm(reliefN, x / 1100, z / 1100, 3);
  const waterAt = (x: number, z: number) => Math.abs(fbm(waterN, x / 1400, z / 1400, 3));
  const wildnessAt = (x: number, z: number) =>
    smoothstep(W.spawnCalmRadius * 0.4, W.spawnCalmRadius * 1.6, Math.hypot(x, z));
  const climate = (x: number, z: number): ClimateSample => {
    const shore = planet?.shore(x, z) ?? Infinity;
    if (shore < -250) return { relief: 0, moisture: 1, water: 0, wildness: 1 };
    // A grass patch can request hundreds of these samples. Fill just the returned
    // object, keeping optional fields absent on legacy and inland terrain.
    const s: { -readonly [K in keyof ClimateSample]: ClimateSample[K] } = {
      relief: reliefAt(x, z),
      moisture: fbm(moistN, x / 800, z / 800, 3),
      water: waterAt(x, z),
      wildness: wildnessAt(x, z),
    };
    const blend = regional(x, z);
    const beachCover = planet?.beachCover(x, z, shore) ?? 0;
    if (beachCover) s.beachCover = beachCover;
    if (!blend) return s;
    const region = planet?.region(x, z);
    if (region && region.moisture < -0.25) {
      // Jittered plant locations rarely share a row. Keep those one-off samples
      // from evicting the rows used by collision and terrain generation.
      const lane = Math.round((x - spawn - RIVER_X) / RIVER_LANE);
      const river = Number.isInteger(z) ? riverAt(lane, z) : sampleRiver(lane, z);
      const bank = river.half > 0 ? Math.abs(x - river.x) - river.half : Infinity;
      let aridity: number;
      if (terrainVersion >= 10) {
        // A river, lake or stream waters a band of land in proportion to its size: reeds and
        // palms at the water, fields further out, then the dunes.
        const wet = Math.min(
          bank / riverDampReach(river.half),
          drainage.waterDistance(x, z, SHORE_DAMP_REACH) / SHORE_DAMP_REACH,
        );
        aridity = lerp(0.1, 0.97 - 0.03 * s.moisture, smoothstep(0.03, 1, wet));
      } else {
        const dampReach = 32 + 12 * s.moisture;
        aridity = lerp(0.28, 0.97 - 0.03 * s.moisture, smoothstep(2, dampReach, bank));
      }
      if (aridity) s.aridity = aridity;
    }
    s.relief = lerp(s.relief, landforms.mountainAt(x, z) * 0.9 * (region?.relief ?? 1), blend);
    s.moisture += (region?.moisture ?? 0) * blend;
    s.water = lerp(s.water, Math.max(0.12, s.water), blend);
    return s;
  };

  const biomeAt = (x: number, z: number): number => {
    if (terrainHeightAt(x, z) <= WATER_LEVEL + 0.2) return BIOME_INDEX.get('water')!;
    return BIOME_INDEX.get(climateBiome(climate(x, z)))!;
  };

  const inlandHeight = (x: number, z: number, blend = regional(x, z)): number => {
    if (blend === 1) return landforms.heightAt(x, z) * (planet?.region(x,z)?.relief ?? 1);
    const wild = wildnessAt(x, z);
    let h = 2.5 * fbm(baseN, x / 300, z / 300, 3) + 1.5;
    h += 6 * fbm(hillN, x / 140, z / 140, 3) * (0.25 + 0.75 * wild);
    const mountain = smoothstep(0.2, 0.7, reliefAt(x, z)) * smoothstep(0.4, 0.8, wild);
    if (mountain > 0) h += mountain * 26 * (0.65 + 0.35 * fbm(peakN, x / 60, z / 60, 2));
    const river = smoothstep(0.09, 0.025, waterAt(x, z)) * smoothstep(0.25, 0.5, wild);
    h = lerp(h, -2, river);
    return blend ? lerp(h, landforms.heightAt(x, z), blend) : h;
  };

  const rawHeightAt = (x:number,z:number):number => {
    if (!planet) return inlandHeight(x,z);
    const shore = planet.shore(x,z);
    return planet.coastalHeight(shore,shore > 0 ? inlandHeight(x,z) : 0,WATER_LEVEL);
  };
  const siteInCell = createSettlementSiting(
    seed,
    (x, z) => {
      if (planet && planet.shore(x,z) < 60) return WATER_LEVEL - 1;
      return drainage.basinGround(drainage.riverGround(rawHeightAt(x, z), x, z), x, z);
    },
    {
      aridity: (x, z) => climate(x, z).aridity ?? 0,
      ...(terrainVersion >= 10 ? { water: (x: number, z: number) => waterDistance(x, z, 600) } : {}),
      ...(terrainVersion >= 11
        ? {
            strictSiting: true,
            dryClimate: (x: number, z: number) => planet?.dryClimate(x, z) ?? 0,
            nearestRiver: (x: number, z: number) => {
              const base = Math.round((x - RIVER_ORIGIN) / RIVER_LANE);
              let best: { x: number; half: number } | null = null;
              let bestDist = Infinity;
              for (let dl = -1; dl <= 1; dl++) {
                const r = riverAt(base + dl, z);
                if (r.half <= 0) continue;
                const d = Math.abs(r.x - x);
                if (d < bestDist) {
                  bestDist = d;
                  best = r;
                }
              }
              return best;
            },
          }
        : {}),
      treeline: (x, z) =>
        TUNING.season.meanTemp / TUNING.season.lapse + 6 + DRY_SNOWLINE_RISE * (planet?.dryClimate(x, z) ?? 0),
    },
  );
  /** Numeric key for a pair of city-cell coordinates (cells are hundreds of metres across). */
  const cellKey = (gx: number, gz: number): number => (gx + 32768) * 65536 + (gz + 32768);
  const cache = new Map<number, Entrance | null>();
  const entranceInCell = (gx: number, gz: number): Entrance | null => {
    const key = cellKey(gx, gz);
    const known = cache.get(key);
    if (known !== undefined) return known;
    if (cache.size >= 32_768) cache.clear();
    const half = Math.floor(S.cityGrid / 2);
    const first = gx === 0 && gz === 0;
    if (planet && !first) {
      const cell = S.cityGrid * W.chunkSize, x = gx*cell, z = gz*cell;
      const region = planet.region(x,z);
      if (!region || planet.shore(x,z) < -cell || (Math.hypot(x,z) > 4000 &&
          unit(hashAt(seed,'planet-settlements',gx,gz)) >
          region.population * (1 - .8*landforms.mountainAt(x,z)))) {
        cache.set(key,null);
        return null;
      }
      if (terrainVersion >= 8 && region.moisture < -0.25) {
        const river = riverAt(Math.round((x - RIVER_ORIGIN) / RIVER_LANE), z);
        const bank = river.half > 0 ? Math.abs(x - river.x) - river.half : Infinity;
        // Desert people live by the water. From v10 any water counts; from v11 desert cells
        // without water in reach never settle, while river cells settle reliably along the banks.
        const dist = terrainVersion >= 10 ? waterDistance(x, z, 480) : bank;
        const chance =
          terrainVersion >= 11
            ? dist > 420
              ? 0
              : lerp(0.42, 0.14, smoothstep(140, 420, dist))
            : terrainVersion >= 10
              ? lerp(0.3, 0.02, smoothstep(220, 460, dist))
              : lerp(0.9, 0.38, smoothstep(80, 350, bank));
        if (unit(hashAt(seed, 'desert-settlements', gx, gz)) >= chance) {
          cache.set(key, null);
          return null;
        }
      }
    }
    // the id names a chunk of the cell, as it always has, so saved progress keeps its key
    let cx: number;
    let cz: number;
    if (first) [cx, cz] = S.firstCityChunk;
    else {
      const h = hashAt(seed, 'city-cell', gx, gz);
      cx = gx * S.cityGrid - half + (h % S.cityGrid);
      cz = gz * S.cityGrid - half + ((h >>> 8) % S.cityGrid);
    }
    const h = hashAt(seed, 'city', cx, cz);
    const chunks = first
      ? TUNING.city.firstCityChunks
      : legacy.has(`c${cx}_${cz}`)
        ? TUNING.city.chunks
        : settlementChunks(seed, cx, cz, terrainVersion);
    const size = chunks * W.chunkSize;
    let ox: number;
    let oz: number;
    if (first) [ox, oz] = S.firstTownOrigin;
    else if (terrainVersion >= 5) {
      const site = siteInCell(gx, gz, size);
      if (!site) {
        cache.set(key, null);
        return null;
      }
      ({ ox, oz } = site);
      if (planet && [[0,0],[size,0],[0,size],[size,size],[size/2,size/2]].some(
        ([dx,dz]) => planet.shore(ox+dx!,oz+dz!) < 40)) {
        cache.set(key,null);
        return null;
      }
    } else {
      // the middle of the cell, nudged a little, so towns never crowd one another
      const mid = (S.cityGrid * 0.5 - half) * W.chunkSize;
      ox = gx * S.cityGrid * W.chunkSize + mid - size / 2 + S.townJitter * (2 * unit(h >>> 4) - 1);
      oz = gz * S.cityGrid * W.chunkSize + mid - size / 2 + S.townJitter * (2 * unit(h >>> 14) - 1);
      // on the terrain's own 4 m grid, so the town's ground and the land meet corner to corner
      ox = Math.round(ox / W.cellSize) * W.cellSize;
      oz = Math.round(oz / W.cellSize) * W.cellSize;
      if (regional(ox + size / 2, oz + size / 2) === 1) {
        // Keep the same town ids and cell bounds; choose a gentler, drier site within that cell.
        const centreX = gx * S.cityGrid * W.chunkSize + mid;
        const centreZ = gz * S.cityGrid * W.chunkSize + mid;
        const limit = (S.cityGrid * W.chunkSize - size) / 2 - S.townSkirt;
        let best = Infinity,
          bestX = ox,
          bestZ = oz;
        for (const dx of [-limit, 0, limit])
          for (const dz of [-limit, 0, limit]) {
            const px = Math.round((centreX + dx - size / 2) / W.cellSize) * W.cellSize;
            const pz = Math.round((centreZ + dz - size / 2) / W.cellSize) * W.cellSize;
            let low = Infinity,
              high = -Infinity,
              total = 0,
              wet = 0;
            for (const u of [0.15, 0.5, 0.85])
              for (const v of [0.15, 0.5, 0.85]) {
                const x = px + u * size,
                  z = pz + v * size;
                const height = drainage.basinGround(drainage.riverGround(rawHeightAt(x, z), x, z), x, z);
                low = Math.min(low, height);
                high = Math.max(high, height);
                total += height;
                if (height < WATER_LEVEL + 0.5) wet++;
              }
            const score = high - low + (total / 9) * 0.12 + wet * 8 + Math.hypot(px - ox, pz - oz) * 0.003;
            if (score < best) {
              best = score;
              bestX = px;
              bestZ = pz;
            }
          }
        ox = bestX;
        oz = bestZ;
      }
    }
    // the town's hills are the land's, gentler, about its average height
    const surveyed = regional(ox + size / 2, oz + size / 2) === 1;
    let sum = 0;
    for (let i = 0; i < 5; i++)
      for (let k = 0; k < 5; k++) {
        const x = ox + ((i + 0.5) / 5) * size,
          z = oz + ((k + 0.5) / 5) * size;
        const raw = rawHeightAt(x, z);
        sum += surveyed ? drainage.basinGround(drainage.riverGround(raw, x, z), x, z) : raw;
      }
    const y = sum / 25;
    let entrance: Entrance | null = null;
    if (first || y > WATER_LEVEL + 1) {
      const x = ox + size / 2;
      const z = oz + size / 2;
      const gate: Face = Math.abs(x) > Math.abs(z) ? (x > 0 ? 'nx' : 'px') : z > 0 ? 'nz' : 'pz';
      entrance = {
        cityId: `c${cx}_${cz}`,
        x,
        z,
        y: Math.max(y, WATER_LEVEL + 1.25),
        ox,
        oz,
        size,
        seed: h,
        chunks,
        gate: first ? 'nx' : gate,
      };
    }
    cache.set(key, entrance);
    return entrance;
  };

  const collectEntrancesNear = (x: number, z: number, cells: number): Entrance[] => {
    const gx = cityCellOf(Math.floor(x / W.chunkSize));
    const gz = cityCellOf(Math.floor(z / W.chunkSize));
    const out: Entrance[] = [];
    for (let dx = -cells; dx <= cells; dx++)
      for (let dz = -cells; dz <= cells; dz++) {
        const e = entranceInCell(gx + dx, gz + dz);
        if (e) out.push(e);
      }
    return out;
  };

  // heightAt runs thousands of times per chunk: keep each city cell's neighbourhood of
  // towns ready, instead of gathering a fresh list on every call. A town stays well inside
  // its own cell, so the cells around a point hold every town that can reach it.
  const nearCache = new Map<number, Entrance[]>();
  const townsNear = (x: number, z: number): Entrance[] => {
    const key = cellKey(cityCellOf(Math.floor(x / W.chunkSize)), cityCellOf(Math.floor(z / W.chunkSize)));
    let near = nearCache.get(key);
    if (!near) {
      if (nearCache.size >= 4096) nearCache.clear();
      near = collectEntrancesNear(x, z, 1);
      nearCache.set(key, near);
    }
    return near;
  };
  const entrancesNear = (x: number, z: number, cells = 1): Entrance[] =>
    cells === 1 ? townsNear(x, z).slice() : collectEntrancesNear(x, z, cells);
  const townAt = (x: number, z: number, margin = 0): Entrance | null => {
    for (const e of townsNear(x, z))
      if (x > e.ox - margin && z > e.oz - margin && x < e.ox + e.size + margin && z < e.oz + e.size + margin)
        return e;
    return null;
  };
  const skirt = S.townSkirt;
  /** The river channel cut into land of height h. Local widenings form pools, with a deep
   * channel and gently sloping shores. */
  const river = (h: number, x: number, z: number, blend: number): number => {
    if (terrainVersion >= 2) return drainage.riverGround(h, x, z, riverAt, blend);
    const bank = riverDistance(x, z);
    const width = riverHalf(z);
    const channel = lerp(WATER_LEVEL - 2.8, WATER_LEVEL, smoothstep(0, width, bank));
    return lerp(Math.min(h, channel), h, smoothstep(width * 0.8, width + 17, bank));
  };
  const legacyLakeDistance = (x: number, z: number) => {
    const lane = Math.round((x - spawn - 90) / 720), reach = Math.round((z - spawn + 166) / 960);
    const variation = bends(lane + 0.71, reach + 0.32);
    const lakeX = spawn + 90 + lane * 720 + 13 * variation;
    const lakeZ = spawn - 166 + reach * 960 + 11 * variation;
    return Math.hypot((x - lakeX) / (152 + 14 * variation), (z - lakeZ) / (107 + 10 * variation));
  };
  // Cut through the beach as well as the first shallow shelf, so the estuary
  // still has a submerged channel where the coastal height crosses sea level.
  const outletBed = (h: number, x: number, z: number, shore: number): number => {
    const section = riverAt(Math.round((x - spawn - RIVER_X) / RIVER_LANE), z);
    if (!section.outlet) return h;
    const across = Math.abs(x - section.x) / section.half;
    const depth = 4.2 * Math.abs(section.outlet) * (1 - smoothstep(0.18, 1, across));
    if (!depth) return h;
    const bed = WATER_LEVEL - depth;
    return lerp(h, Math.min(h, bed), smoothstep(-180, -80, shore) * (1 - smoothstep(100, 300, shore))
      * (1 - smoothstep(0.78, 1, across)));
  };
  const ground = (x: number, z: number): number => {
    const shore = planet?.shore(x,z) ?? Infinity;
    if (planet && shore <= 0) {
      const shelf = planet.coastalHeight(shore, 0, WATER_LEVEL);
      return shore <= -180 ? shelf : outletBed(shelf, x, z, shore);
    }
    const blend = regional(x, z);
    let h = inlandHeight(x, z, blend);
    if (planet && shore < 450) h = planet.coastalHeight(shore, h, WATER_LEVEL);
    if (h < WATER_LEVEL - 0.45) {
      // A small isolated hollow holds ankle-to-knee-deep water. Broad natural basins retain their depth.
      const rim = Math.max(
        rawHeightAt(x - 10, z),
        rawHeightAt(x + 10, z),
        rawHeightAt(x, z - 10),
        rawHeightAt(x, z + 10),
      );
      h = lerp(h, WATER_LEVEL - 0.45, smoothstep(WATER_LEVEL - 0.8, WATER_LEVEL + 0.1, rim));
    }
    const start = 1 - smoothstep(16, 43, Math.hypot(x - spawn, z - spawn));
    h = lerp(h, Math.max(h, WATER_LEVEL + 2), start);
    h = river(h, x, z, blend);
    // Lakes open off river channels, with long shallow shelves and a broad, deep interior.
    const beforeBasin = h;
    if (blend < 1) {
      const basin = legacyLakeDistance(x, z);
      if (basin < 1.45) {
        const shore = basin + 0.08 * bends(x / 48, z / 48);
        const bed = WATER_LEVEL - 4.8 * (1 - smoothstep(0.4, 1.12, shore));
        h = lerp(Math.min(h, bed), h, smoothstep(0.92, 1.35, shore));
      }
    }
    if (blend) h = lerp(h, drainage.basinGround(beforeBasin, x, z), blend);
    const puddle = Math.hypot((x - (spawn - 28)) / 8, (z - (spawn + 25)) / 6);
    if (puddle < 1.8) h = lerp(Math.min(h, WATER_LEVEL - 0.38), h, smoothstep(0.5, 1.8, puddle));
    for (const e of townsNear(x, z)) {
      const dx = Math.max(e.ox - x, 0, x - e.ox - e.size);
      const dz = Math.max(e.oz - z, 0, z - e.oz - e.size);
      if (dx >= skirt || dz >= skirt) continue;
      // in a town the land keeps its shape but not its steepness, and stays above the water
      // except where a river runs through (the town bridges it); lakes stop at its edge
      const surveyed = regional(e.x, e.z) === 1;
      const base = surveyed ? drainage.basinGround(river(rawHeightAt(x, z), x, z, blend), x, z) : rawHeightAt(x, z);
      const grade = Math.max(WATER_LEVEL + 0.6, e.y + S.townRelief * (base - e.y));
      // Valley shaping was already included in the survey; keep channels open through grading.
      const town = surveyed
        ? drainage.crossChannelGround(drainage.riverGround(grade, x, z, riverAt, 0), x, z)
        : river(grade, x, z, blend);
      if (dx === 0 && dz === 0) return town;
      h = lerp(h, town, smoothstep(skirt, 0, Math.hypot(dx, dz)));
    }
    if (!planet || shore >= 300) return h;
    const beach = lerp(WATER_LEVEL + planet.beachRise(shore), h, smoothstep(0, 100, shore));
    return outletBed(beach, x, z, shore);
  };

  // Cache corner samples in bounded tiles. Streaming, raycasts, and placement all share them.
  const tileKey = (cx: number, cz: number): number => (cx + 0x200000) * 0x400000 + (cz + 0x200000);
  const tiles = new FifoCache<number, Float32Array>(128);
  let cornerTileX = NaN,
    cornerTileZ = NaN;
  let cornerTile: Float32Array | undefined;
  const nSide = W.chunkSize / W.cellSize;
  const corner = (ix: number, iz: number): number => {
    const cx = Math.floor(ix / nSide),
      cz = Math.floor(iz / nSide);
    let tile = cx === cornerTileX && cz === cornerTileZ ? cornerTile : undefined;
    if (!tile) {
      const key = tileKey(cx, cz);
      tile = tiles.get(key);
      if (!tile) {
        tile = new Float32Array(nSide * nSide).fill(NaN);
        tiles.set(key, tile);
      }
      cornerTileX = cx;
      cornerTileZ = cz;
      cornerTile = tile;
    }
    const i = (iz - cz * nSide) * nSide + ix - cx * nSide;
    if (Number.isNaN(tile[i])) tile[i] = ground(ix * W.cellSize, iz * W.cellSize);
    return tile[i]!;
  };
  const terrainHeightAt = heightInterpolator(W.cellSize, corner);
  const roadTiles = new FifoCache<number, Float32Array>(128);
  // Feet sample several points in the same tile, often thousands per frame in a crowd.
  // Keep the hot tile directly: avoid rebuilding its key and looking it up each time.
  let roadTileX = NaN,
    roadTileZ = NaN;
  let roadTile: Float32Array | undefined;
  const earthworkAt = (ix: number, iz: number, h: number): number => {
    // Water and town surfaces never use road earthwork. Do not prepare roads there.
    if (h <= WATER_LEVEL + 0.25) return 0;
    const slope =
      Math.hypot(corner(ix + 1, iz) - corner(ix - 1, iz), corner(ix, iz + 1) - corner(ix, iz - 1)) /
      (2 * W.cellSize);
    const amount = smoothstep(0.1, 0.22, slope);
    return amount && !townAt(ix * W.cellSize, iz * W.cellSize, 4) ? amount : 0;
  };
  const roadCorner = (ix: number, iz: number): number => {
    const cx = Math.floor(ix / nSide),
      cz = Math.floor(iz / nSide);
    let tile = cx === roadTileX && cz === roadTileZ ? roadTile : undefined;
    if (!tile) {
      const key = tileKey(cx, cz);
      tile = roadTiles.get(key);
      if (!tile) {
        tile = new Float32Array(nSide * nSide).fill(NaN);
        roadTiles.set(key, tile);
      }
      roadTileX = cx;
      roadTileZ = cz;
      roadTile = tile;
    }
    const i = (iz - cz * nSide) * nSide + ix - cx * nSide;
    if (Number.isNaN(tile[i])) {
      const x = ix * W.cellSize,
        z = iz * W.cellSize,
        h = corner(ix, iz);
      const earthwork = earthworkAt(ix, iz, h);
      // Keep towns, gates, water channels and fords exactly where they were surveyed.
      tile[i] = !earthwork ? h : lerp(h, pathsOf(world).groundAt(x, z, h), earthwork);
    }
    return tile[i]!;
  };
  const heightAt = heightInterpolator(W.cellSize, roadCorner);
  function* prepareRoad(ix: number, iz: number): Generator<void, void> {
    const x = ix * W.cellSize,
      z = iz * W.cellSize,
      paths = pathsOf(world);
    do {
      yield* paths.prepareGround(x, z, x, z);
    } while (!paths.groundReady(x, z, x, z));
    roadCorner(ix, iz);
  }
  const prepareCorner = (ix: number, iz: number): Generator<void, void> | undefined => {
    const cx = Math.floor(ix / nSide),
      cz = Math.floor(iz / nSide);
    const tile = cx === roadTileX && cz === roadTileZ ? roadTile : roadTiles.get(tileKey(cx, cz));
    const i = (iz - cz * nSide) * nSide + ix - cx * nSide;
    if (tile && !Number.isNaN(tile[i])) return;
    if (earthworkAt(ix, iz, corner(ix, iz))) {
      const x = ix * W.cellSize, z = iz * W.cellSize;
      if (!pathsOf(world).groundReady(x, z, x, z)) return prepareRoad(ix, iz);
    }
    roadCorner(ix, iz);
  };
  function* prepareHeightRegion(first: Generator<void, void>, x0: number, z0: number, x1: number, z1: number): Generator<void, void> {
    yield* first;
    for (let x = x0; x <= x1; x++)
      for (let z = z0; z <= z1; z++) {
        const work = prepareCorner(x, z);
        if (work) yield* work;
      }
  }
  const prepareHeights = (x0: number, z0: number, x1: number, z1: number): Generator<void, void> | undefined => {
    const ax = Math.floor(x0 / W.cellSize), az = Math.floor(z0 / W.cellSize),
      bx = Math.ceil(x1 / W.cellSize), bz = Math.ceil(z1 / W.cellSize);
    for (let x = ax; x <= bx; x++)
      for (let z = az; z <= bz; z++) {
        const work = prepareCorner(x, z);
        if (work) return prepareHeightRegion(work, ax, az, bx, bz);
      }
  };

  const inlandSection = (lane: number, z: number) => {
    const old = { x: riverMiddle(lane, z), half: riverHalf(z) };
    const blend = regional(spawn + RIVER_X + lane * RIVER_LANE, z);
    if (!blend) return old;
    const next = drainage.riverAt(lane, z);
    return { x: lerp(old.x, next.x, blend), half: lerp(old.half, next.half, blend) };
  };
  const sampleRiver = (lane: number, z: number): RiverSection => {
    if (hasRiver && !hasRiver(lane, z)) return { x: RIVER_ORIGIN + lane * RIVER_LANE, half: 0 };
    const section = inlandSection(lane, z);
    if (!planet) return section;
    const shore = planet.shore(section.x, z);
    if (shore >= 360 || shore <= -180) return section;
    // Follow the actual meander in both directions. A channel skirting the
    // coast only opens out when one end reaches the sea and the other is inland.
    const reach = 480;
    const north = planet.shore(inlandSection(lane, z - reach).x, z - reach);
    const south = planet.shore(inlandSection(lane, z + reach).x, z + reach);
    const crossing = smoothstep(0, 55, -Math.min(north, south)) * smoothstep(0, 55, Math.max(north, south));
    const strength = crossing * (1 - smoothstep(0, 360, shore)) * smoothstep(-180, -20, shore);
    if (!strength) return section;
    return { x: section.x, half: section.half + strength * (40 + 1.2 * section.half),
      outlet: Math.sign(north - south) * strength };
  };
  // Terrain rows share the same river section across hundreds of x samples. Cache
  // exact coordinates (including fractional z), with a fixed memory ceiling.
  const riverSections = new FifoCache<number, FifoCache<number, RiverSection>>(8);
  const riverAt = (lane: number, z: number) => {
    let rows = riverSections.get(lane);
    if (!rows) riverSections.set(lane, (rows = new FifoCache(1024)));
    let river = rows.get(z);
    if (!river) rows.set(z, (river = sampleRiver(lane, z)));
    return river;
  };
  function waterDistance(x: number, z: number, limit: number): number {
    const lane = Math.round((x - RIVER_ORIGIN) / RIVER_LANE);
    let best = limit;
    // (the next lane over is 720 m away: look at it only when the reach could get there)
    for (const l of limit > RIVER_LANE / 2 - 40 ? [lane - 1, lane, lane + 1] : [lane]) {
      const river = Number.isInteger(z) ? riverAt(l, z) : sampleRiver(l, z);
      if (river.half > 0) best = Math.min(best, Math.max(0, Math.abs(x - river.x) - river.half));
    }
    return Math.min(best, drainage.waterDistance(x, z, best));
  }
  const world: Wilderness = {
    seed,
    planet,
    terrainVersion,
    legacyTowns: [...legacyTowns],
    climate,
    biomeAt,
    heightAt,
    prepareHeights,
    terrainHeightAt,
    rawHeightAt,
    entranceInCell,
    entrancesNear,
    townAt,
    // Keep cached rows private. External callers own the section they receive.
    riverAt: (lane, z) => ({ ...riverAt(lane, z) }),
    waterGuidesAt(x, z) {
      if (planet && planet.shore(x,z) < 0) return { basin:0, branch:null };
      const blend = regional(x, z);
      const old = blend < 1 ? 1 - smoothstep(0.8, 1.25, legacyLakeDistance(x, z)) : 0;
      if (!blend) return { basin: old, branch: null };
      const { basin, branch } = drainage.waterGuidesAt(x, z);
      return { basin: lerp(old, basin, blend), branch };
    },
    waterDistance,
  };
  return world;
}
