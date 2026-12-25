// A wilderness chunk as plain data. The renderer and physics build from this; tests check it.
import { BIOMES, BIOME_INDEX } from '@/content/biomes';
import { color } from '@/content/palette';
import { TUNING } from '@/content/tuning';
import { hashAt, hashInts, unit } from '../math/hash';
import { lerp, smoothstep } from '../math/noise';
import { type Wilderness, WATER_LEVEL } from './generator';
import { aridityAt, rareException, treelineFactor } from './ecology-rules';
import { grovesNear, patchMask, seasNear, prepareGroves } from './groves';
import { inkWellInChunk } from './ink-wells';
import { type Lookout, lookoutsInChunk, type Spring, springsInChunk, prepareLandmarks } from './landmarks';
import { type Bridge, bridgeRect, type Trail, pathsOf } from './paths';
import { type ScenerySite, sourcesInChunk } from './sources';
import { type Ruin, ruinsInChunk } from './ruins';
import { type Farmstead, farmsteadInChunk, onFarmApproach } from './farmsteads';
import { groundPropsInChunk, type GroundProp } from './ground-props';


/** Trees per 4 m cell right at a bank (v10), tapering to nothing 50 m from the water. */
const RIPARIAN_DENSITY = 0.075;
/** The most any clumped wood reaches (0.12 × the densest clump): cells rolling above it skip the
 * climate lookups. */
const MAX_WOOD_DENSITY = 0.2;

/** 0.3..1.6, smooth over ~40 m: where trees gather and where a wood opens into a glade. */
function woodClump(seed: number, x: number, z: number): number {
  const gx = x / 40,
    gz = z / 40;
  const ix = Math.floor(gx),
    iz = Math.floor(gz);
  const tx = smoothstep(0, 1, gx - ix),
    tz = smoothstep(0, 1, gz - iz);
  const v = (i: number, k: number): number => unit(hashAt(seed, 'wood-clump', i, k));
  const top = lerp(v(ix, iz), v(ix + 1, iz), tx);
  const bottom = lerp(v(ix, iz + 1), v(ix + 1, iz + 1), tx);
  return 0.3 + 1.3 * lerp(top, bottom, tz);
}

export interface Tree {
  readonly x: number;
  readonly z: number;
  /** Ground height under the trunk. */
  readonly y: number;
  readonly height: number;
  readonly crown: number;
  readonly color: number;
  /** A great old tree, bamboo grove, oasis palm, riverbank willow, or flowering blossom tree. */
  readonly kind?: 'great' | 'bamboo' | 'palm' | 'willow' | 'blossom';
}

export interface WildChunk {
  readonly cx: number;
  readonly cz: number;
  /** World position of the chunk's minimum corner. */
  readonly x0: number;
  readonly z0: number;
  /** Cells per side. */
  readonly n: number;
  readonly cell: number;
  /** Terraced height at each cell, row-major [iz * n + ix]. */
  readonly heights: Float32Array;
  readonly biomes: Uint8Array;
  readonly trees: readonly Tree[];
  readonly groundProps: readonly GroundProp[];
  readonly hasWater: boolean;
  readonly sources: readonly ScenerySite[];
  readonly ruins: readonly Ruin[];
  readonly trails: readonly Trail[];
  /** Footpath bridges whose deck's middle is in this chunk (see paths.ts). */
  readonly bridges: readonly Bridge[];
  /** Hot springs and summit lookouts whose middle is in this chunk (see landmarks.ts). */
  readonly springs: readonly Spring[];
  readonly lookouts: readonly Lookout[];
  readonly farmstead: Farmstead | null;
}

/** Bamboo clumps: the chance per terrain cell deep in a grove, metres tall, clump spread. */
const BAMBOO = { density: 0.75, maxSlope: 2.2, height: [7, 11], crown: [1.3, 2.1] } as const;

/** Trees keep this far (metres) from a footpath's edge. */
const PATH_ROOM = 2.5;

export const chunkKey = (cx: number, cz: number): string => `${cx},${cz}`;

export function generateWildChunk(w: Wilderness, cx: number, cz: number): WildChunk {
  const steps = generateWildChunkSteps(w, cx, cz);
  let next = steps.next();
  while (!next.done) next = steps.next();
  return next.value;
}

/** Stream the data too: yielding only during mesh construction leaves terrain sampling
 * and vegetation placement as one large, uninterruptible frame. */
export function* generateWildChunkSteps(
  w: Wilderness,
  cx: number,
  cz: number,
  isPeaceful?: (cityId: string) => boolean,
): Generator<void, WildChunk, void> {
  const size = TUNING.world.chunkSize;
  const cell = TUNING.world.cellSize;
  const n = size / cell;
  const x0 = cx * size;
  const z0 = cz * size;
  if (w.planet && w.planet.shore(x0+size/2,z0+size/2) < -5000) {
    return { cx,cz,x0,z0,n,cell, heights:new Float32Array(n*n).fill(w.rawHeightAt(x0,z0)),
      biomes:new Uint8Array(n*n).fill(BIOME_INDEX.get('water')!), hasWater:true,
      trees:[],groundProps:[],sources:[],ruins:[],trails:[],bridges:[],springs:[],lookouts:[],farmstead:null };
  }
  // Road earthworks query 64 m spatial buckets plus their shoulders. Prepare the
  // overlapping routes separately so the first height sample cannot build them all.
  yield* pathsOf(w).prepare(x0 - 96, z0 - 96, x0 + size + 96, z0 + size + 96);
  const heights = new Float32Array(n * n);
  const biomes = new Uint8Array(n * n);
  let hasWater = false;
  for (let iz = 0; iz < n; iz++) {
    for (let ix = 0; ix < n; ix++) {
      const x = x0 + (ix + 0.5) * cell;
      const z = z0 + (iz + 0.5) * cell;
      const h = w.heightAt(x, z);
      heights[iz * n + ix] = h;
      biomes[iz * n + ix] = w.biomeAt(x, z);
      if (h < WATER_LEVEL) hasWater = true;
    }
    yield;
  }

  const trees: Tree[] = [];
  const shapedWoods = w.terrainVersion >= 10;
  // bamboo stands in place of the trees in a grove; a flower sea is open ground
  const mid = { x: x0 + size / 2, z: z0 + size / 2 };
  yield* prepareGroves(w, mid.x, mid.z, size * 0.75);
  const groves = grovesNear(w, mid.x, mid.z, size * 0.75);
  const seas = seasNear(w, mid.x, mid.z, size * 0.75);
  const at = (ix: number, iz: number): number =>
    ix >= 0 && iz >= 0 && ix < n && iz < n
      ? heights[iz * n + ix]!
      : w.heightAt(x0 + (ix + 0.5) * cell, z0 + (iz + 0.5) * cell);
  for (let iz = 0; iz < n; iz++) {
    for (let ix = 0; ix < n; ix++) {
      const biome = BIOMES[biomes[iz * n + ix]!]!;
      const h = hashAt(w.seed, 'tree', cx * n + ix, cz * n + iz);
      const cxz = { x: x0 + (ix + 0.5) * cell, z: z0 + (iz + 0.5) * cell };
      const grove = groves.reduce((m, g) => Math.max(m, patchMask(g, cxz.x, cxz.z)), 0);
      const bamboo = grove > 0.2;
      let density = bamboo ? BAMBOO.density * grove : biome.treeDensity;
      /** 0..1: how close the tree stands to fresh water (v10). */
      let riparian = 0;
      if (!bamboo && shapedWoods && unit(h) < MAX_WOOD_DENSITY) {
        if (biome.key === 'forest' || biome.key === 'grassland') {
          // Woods thicken gradually with moisture and grow in clumps with glades between.
          const moisture = w.climate(cxz.x, cxz.z).moisture;
          density = lerp(0.008, 0.12, smoothstep(0.02, 0.32, moisture)) * woodClump(w.seed, cxz.x, cxz.z);
        }
        // Banks carry their own strip of trees, even in dry country.
        riparian = 1 - smoothstep(6, 50, w.waterDistance(cxz.x, cxz.z, 50));
        density = Math.max(density, RIPARIAN_DENSITY * riparian);
      }
      if (unit(h) >= density) continue;
      if (!bamboo && seas.some((f) => patchMask(f, cxz.x, cxz.z) > 0.05)) continue;
      const y = heights[iz * n + ix]!;
      if (y < WATER_LEVEL + 0.5) continue;
      const slope = Math.max(
        Math.abs(at(ix + 1, iz) - y),
        Math.abs(at(ix - 1, iz) - y),
        Math.abs(at(ix, iz + 1) - y),
        Math.abs(at(ix, iz - 1) - y),
      );
      if (slope > (bamboo ? BAMBOO.maxSlope : biome.treeMaxSlope)) continue;
      // (shifted hashes are too few bits for `unit`, which lines trees up near the cell's corner;
      // bamboo, packed close, would stand in rows: it draws its spot properly)
      const x = x0 + (ix + 0.2 + 0.6 * unit(bamboo ? hashInts(h, 3) : h >>> 3)) * cell;
      const z = z0 + (iz + 0.2 + 0.6 * unit(bamboo ? hashInts(h, 4) : h >>> 11)) * cell;
      if (Math.hypot(x, z) < 14) continue;
      if (w.planet && unit(hashInts(h, 17)) < w.planet.beachCover(x, z)) continue;
      const aridity = aridityAt(w, x, z);
      if (aridity > 0.45 && !rareException(w.seed, 'desert-tree', x, z, 0.008)) continue;
      if (w.planet?.dryClimate(x, z) && unit(hashInts(h, 18)) < aridity) continue;
      const alpine = treelineFactor(w, x, z, y);
      if (bamboo && alpine < 0.7) continue;
      const loneAlpine =
        !bamboo && alpine < 0.05 && rareException(w.seed, 'alpine-pine', x, z, 0.008);
      if (alpine < 1 && !loneAlpine && unit(hashInts(h, 19)) >= alpine) continue;
      if (w.townAt(x, z, TUNING.structures.townClearance)) continue;
      if (bamboo) {
        trees.push({
          x,
          z,
          y: w.heightAt(x, z) - 0.15,
          // taller in the heart of the grove, shorter shoots at its edge
          height:
            (BAMBOO.height[0] + (BAMBOO.height[1] - BAMBOO.height[0]) * unit(hashInts(h, 1))) *
            (0.6 + 0.4 * grove),
          crown: BAMBOO.crown[0] + (BAMBOO.crown[1] - BAMBOO.crown[0]) * unit(hashInts(h, 2)),
          color: color('cedar'),
          kind: 'bamboo',
        });
        continue;
      }
      // Near or above the alpine treeline, trees stay shorter and lean to hardy conifers.
      const scale = loneAlpine ? 0.65 : 0.72 + 0.28 * alpine;
      const continent = w.planet?.region(x, z)?.name;
      const shore = w.planet?.shore(x, z) ?? Infinity;
      const treeRoll = unit(hashInts(h, 23));
      const groveHueRoll = unit(hashAt(w.seed, 'tree-grove-hue', Math.floor(x / 72), Math.floor(z / 72)));
      let kind: Tree['kind'];
      let treeColor = alpine < 0.55 ? color('cedar') : biome.treeColor;
      if (alpine >= 0.6) {
        if ((continent === '赭泉' || aridity > 0.22) && treeRoll < 0.72) {
          kind = 'palm';
          treeColor = color('green');
        } else if (continent === '落灯' && shore < 180 && treeRoll < 0.42) {
          kind = 'palm';
          treeColor = color('green');
        } else if (
          (shapedWoods
            ? (y < WATER_LEVEL + 2.5 || riparian > 0.35) && aridity < 0.4
            : y < WATER_LEVEL + 2.5 && aridity < 0.22) &&
          treeRoll < 0.48
        ) {
          kind = 'willow';
          treeColor = color('grass');
        } else if (
          (continent === '落灯' && treeRoll > 0.68) ||
          (continent !== '赭泉' && groveHueRoll > 0.88 && treeRoll < 0.55)
        ) {
          kind = 'blossom';
          treeColor = treeRoll < 0.7 ? color('pink') : color('cream');
        } else if (groveHueRoll < 0.14 && treeRoll < 0.65) {
          // Clustered maple / ginkgo groves break up endless green canopies.
          treeColor =
            groveHueRoll < 0.05 ? color('red') : groveHueRoll < 0.095 ? color('orange') : color('yellow');
        }
      }
      trees.push({
        x,
        z,
        // rooted a little into the slope where it actually stands
        y: w.heightAt(x, z) - 0.2,
        height: (kind === 'palm' ? 6.5 + 3.5 * unit(h >>> 5) : 4 + 5 * unit(h >>> 5)) * scale,
        crown: (kind === 'palm' ? 2.2 + 1.1 * unit(h >>> 17) : 1.6 + 1.4 * unit(h >>> 17)) * scale,
        color: treeColor,
        ...(kind ? { kind } : {}),
      });
    }
    yield;
  }

  const { sources, ruins, great, springs, lookouts, marks, farmstead } = yield* ruralSites(
    w,
    cx,
    cz,
    isPeaceful,
  );
  const paths = pathsOf(w);
  const offPath = (x: number, z: number): boolean => paths.edgeDistance(x, z) > PATH_ROOM;
  // keep trees off scenery sites, ruins, paths and landmarks so they stay visible and reachable
  const clearTrees = trees.filter(
    (t) =>
      !sources.some((src) => Math.hypot(t.x - src.x, t.z - src.z) < 4) &&
      !ruins.some((r) => Math.hypot(t.x - r.x, t.z - r.z) < 14) &&
      !(great && Math.hypot(t.x - great.x, t.z - great.z) < GREAT.room) &&
      !marks.some((m) => Math.hypot(t.x - m.x, t.z - m.z) < m.room) &&
      !(
        farmstead &&
        Math.abs(t.x - farmstead.x) < farmstead.hw + 2.5 &&
        Math.abs(t.z - farmstead.z) < farmstead.hd + 2.5
      ) &&
      !(farmstead && onFarmApproach(farmstead, t.x, t.z, 2.5)) && offPath(t.x, t.z),
  );
  if (great) clearTrees.push(great);
  const groundProps = groundPropsInChunk(
    w,
    cx,
    cz,
    clearTrees,
    (x, z) =>
      !sources.some((p) => Math.hypot(x - p.x, z - p.z) < 8) &&
      !ruins.some((p) => Math.hypot(x - p.x, z - p.z) < 18) &&
      !marks.some((p) => Math.hypot(x - p.x, z - p.z) < p.room + 4) &&
      !(
        farmstead &&
        ((Math.abs(x - farmstead.x) < farmstead.hw + 5 &&
        Math.abs(z - farmstead.z) < farmstead.hd + 5) || onFarmApproach(farmstead, x, z, 2))
      ),
  );
  const bridges: Bridge[] = [];
  const trails = paths.trailsNear(x0, z0, x0 + size, z0 + size);
  for (const t of trails)
    for (const b of t.bridges) {
      const r = bridgeRect(b);
      const mx = (r.minX + r.maxX) / 2;
      const mz = (r.minZ + r.maxZ) / 2;
      if (mx < x0 || mx >= x0 + size || mz < z0 || mz >= z0 + size) continue;
      // paths that cross the river at the same spot share one bridge: the widest of theirs
      const at = bridges.findIndex(
        (o) => o.axis === b.axis && b.x0 === o.x0 && b.x1 === o.x1 && b.z === o.z && b.z0 === o.z0 && b.z1 === o.z1,
      );
      if (at < 0) bridges.push(b);
      else if (b.half > bridges[at]!.half) bridges[at] = b;
    }
  return {
    cx,
    cz,
    x0,
    z0,
    n,
    cell,
    heights,
    biomes,
    trees: clearTrees,
    groundProps,
    hasWater,
    sources,
    ruins,
    trails,
    bridges,
    springs,
    lookouts,
    farmstead,
  };
}

/** Non-terrain features used by both live chunks and the census of actual occupied farms. */
export function* ruralSites(w: Wilderness, cx: number, cz: number, isPeaceful?: (id: string) => boolean) {
  const sources = sourcesInChunk(w, cx, cz);
  yield;
  const ruins = ruinsInChunk(w, cx, cz);
  yield;
  // now and then a great old tree stands alone in the open, the others giving it room
  const great = greatTreeIn(w, cx, cz, sources, ruins);
  yield;
  // springs and lookouts here and next door: trees near a chunk's edge give them room too
  yield* prepareLandmarks(w, cx, cz);
  const springs = springsInChunk(w, cx, cz);
  const lookouts = lookoutsInChunk(w, cx, cz);
  const marks: { x: number; z: number; room: number }[] = [];
  for (let dz = -1; dz <= 1; dz++)
    for (let dx = -1; dx <= 1; dx++) {
      yield* prepareLandmarks(w, cx + dx, cz + dz);
      const size = TUNING.world.chunkSize;
      yield* pathsOf(w).prepareGround(
        (cx + dx) * size - 4,
        (cz + dz) * size - 4,
        (cx + dx + 1) * size + 4,
        (cz + dz + 1) * size + 4,
      );
      for (const s of springsInChunk(w, cx + dx, cz + dz)) marks.push({ x: s.x, z: s.z, room: s.r + 5 });
      for (const l of lookoutsInChunk(w, cx + dx, cz + dz)) marks.push({ x: l.x, z: l.z, room: 7 });
      const well = inkWellInChunk(w, cx + dx, cz + dz);
      if (well) marks.push({ x: well.x, z: well.z, room: 6 });
      yield;
    }
  const farmstead = farmsteadInChunk(
    w,
    cx,
    cz,
    [
      ...marks,
      ...sources.map((p) => ({ x: p.x, z: p.z, room: 4 })),
      ...ruins.map((r) => ({ x: r.x, z: r.z, room: 16 })),
      ...(great ? [{ x: great.x, z: great.z, room: GREAT.room }] : []),
    ],
    isPeaceful,
  );
  return { sources, ruins, great, springs, lookouts, marks, farmstead };
}

/** Great trees: the chance a chunk has one, their size, and the room they are given. */
const GREAT = { chance: 0.35, height: [16, 22], crown: [8.5, 11.5], room: 14, steep: 1.6 } as const;

/** A chunk's great old tree, if it has one: on gentle open ground, dry, away from spawn, towns,
 * scenery sites and ruins. Deterministic from the world seed, like everything else in a chunk. */
export function greatTreeIn(
  w: Wilderness,
  cx: number,
  cz: number,
  sources: readonly { x: number; z: number }[] = sourcesInChunk(w, cx, cz),
  ruins: readonly { x: number; z: number }[] = ruinsInChunk(w, cx, cz),
): Tree | null {
  const size = TUNING.world.chunkSize;
  const h = hashAt(w.seed, 'great-tree', cx, cz);
  if (unit(h) >= GREAT.chance) return null;
  for (let attempt = 0; attempt < 6; attempt++) {
    const r = hashAt(w.seed, 'great-tree-spot', cx, cz, attempt);
    const x = cx * size + 20 + unit(r) * (size - 40);
    const z = cz * size + 20 + unit(r >>> 7) * (size - 40);
    if (Math.hypot(x - size / 2, z - size / 2) < 70) continue;
    if (w.townAt(x, z, 30)) continue;
    if (sources.some((p) => Math.hypot(p.x - x, p.z - z) < GREAT.room)) continue;
    if (ruins.some((p) => Math.hypot(p.x - x, p.z - z) < GREAT.room + 10)) continue;
    // a great tree stands in the open, not in the middle of a bamboo grove
    if (grovesNear(w, x, z, 0).some((g) => patchMask(g, x, z) > 0)) continue;
    // beside a footpath, not on it: its spread may reach over the way
    if (pathsOf(w).edgeDistance(x, z) < PATH_ROOM + 3) continue;
    const y = w.heightAt(x, z);
    if (y < WATER_LEVEL + 1.2) continue;
    // Great trees do not grow on sandy beaches, high snowy summits, or arid desert dunes
    // (outside a rare <=0.6% oasis miracle).
    if ((w.planet?.beachCover(x, z) ?? 0) > 0.35) continue;
    if (treelineFactor(w, x, z, y) < 0.35) continue;
    if (aridityAt(w, x, z) >= 0.42 && !rareException(w.seed, 'desert-great-tree', x, z, 0.006)) continue;
    // gentle ground under the whole spread
    let lo = y;
    let hi = y;
    for (const [dx, dz] of [
      [10, 0],
      [-10, 0],
      [0, 10],
      [0, -10],
    ] as const) {
      const g = w.heightAt(x + dx, z + dz);
      lo = Math.min(lo, g);
      hi = Math.max(hi, g);
      if (g < WATER_LEVEL + 0.5) lo = -Infinity;
    }
    if (hi - lo > GREAT.steep) continue;
    const t = hashAt(w.seed, 'great-tree-size', cx, cz);
    return {
      x,
      z,
      y: y - 0.3,
      height: GREAT.height[0] + unit(t) * (GREAT.height[1] - GREAT.height[0]),
      crown: GREAT.crown[0] + unit(t >>> 9) * (GREAT.crown[1] - GREAT.crown[0]),
      color: unit(t >>> 3) < 0.5 ? color('leaf') : color('canopy'),
      kind: 'great',
    };
  }
  return null;
}
