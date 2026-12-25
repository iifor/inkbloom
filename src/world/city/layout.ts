// Town skeleton generator. Runs once per town, fully deterministic from the town's seed and the
// land under it. Saves track village ownership and guard defeats. Generation proceeds in order.
//   1. a square on the flattest ground near the middle, and gates in the wall round it
//      (gates.ts)
//   2. a main street from each gate to the square, along the cheapest way there: climbing
//      costs, and a slow noise makes the streets wander (streets.ts)
//   3. lanes out to points spread over the rest of the town, each joining the nearest street
//      (running along a street is cheap, so lanes branch off the streets like a tree)
//   4. houses along both sides of every street, turned to face it, each on a level pad
//      (houses.ts)
//   5. the land left over becomes yards, cut into patches per district (yards.ts)
// A 4 m raster of streets, houses and yards supports walking and patrols.
import { CITY_PREFIX, CITY_SUFFIX } from '@/content/names';
import { color } from '@/content/palette';
import { TUNING } from '@/content/tuning';
import { settlementBoundary, type BoundaryKind } from './settlement';
import type { SurfaceInfo } from './surfaces';
import { hashInts, unit } from '../math/hash';
import { alpineLine, coastalWarmth } from '../climate/temperature';
import { type Entrance, type Wilderness, riverbedMeadow, WATER_LEVEL } from '../wilderness/generator';
import { waterKindAt } from '../wilderness/ecology-rules';
import { waterCurrentsOf } from '../wilderness/water-current';
import type { Tree } from '../wilderness/chunk';
import { type CitySkeleton, placeFeatures } from './features';
import { createSettlementForm, type SettlementFormKind } from './form';
import { type Gate, type Square, placeGates, placeSquare } from './gates';
import { type Building, placeHouses } from './houses';
import { type Face, type Point, ROAD_MAIN, ROAD_NONE, type Site, surveySite } from './site';
import { type Street, layStreets } from './streets';
import { fillYards, plantYardTrees } from './yards';
import { villageGroundEdge } from './outline';
import { cathedralSite, onCathedralPlot, type CathedralSite } from './cathedral';
import { travelAltar } from './travel-altar';

export {
  GATE_HALF,
  ROAD_ALLEY,
  ROAD_MAIN,
  ROAD_NONE,
  ROAD_SIDE,
  WET,
  groundAt,
  type Face,
  type Point,
  type RoadClass,
} from './site';
export { type Gate, type WorldGate, townGates } from './gates';
export type { Street } from './streets';
export { type Building, rectsOverlap } from './houses';

export interface CityLayout extends CitySkeleton {
  readonly boundary: BoundaryKind;
  /** Where the town stands: its north-west corner. Every metre position below (streets,
   * buildings, surfaces, doors, spawn) is in world space. The rasters are cells counted
   * from this corner. */
  readonly ox: number;
  readonly oz: number;
  /** Blocks (districts) per side. */
  readonly chunks: number;
  readonly id: string;
  readonly seed: number;
  readonly name: string;
  /** Cells per side. */
  readonly n: number;
  readonly cell: number;
  /** Metres per side. */
  readonly size: number;
  /** Ground height at the cell corners, row-major [kz * (n + 1) + kx]. */
  readonly heights: Float32Array;
  /** Street class per cell, row-major [iz * n + ix]. */
  readonly roads: Uint8Array;
  /** 1 where a river runs through the cell (streets cross it by bridge). */
  readonly water: Uint8Array;
  /** Yard region id + 1 per cell (0 = street or wall). */
  readonly blockOf: Uint16Array;
  /** Building id + 1 per cell (0 = none). */
  readonly buildingOf: Uint16Array;
  /** Ground surface index per cell, or -1. */
  readonly groundOf: Int32Array;
  readonly gates: readonly Gate[];
  readonly streets: readonly Street[];
  readonly square: Square;
  readonly cathedral?: CathedralSite | null;
  /** Trees in the yards (as the wilderness's trees: ground height, size, leaf colour). */
  readonly trees: readonly Tree[];
  /** A mill's waterwheel in the river beside a house, turning on an axle along x; null when
   * no river runs through. */
  readonly wheel: (Point & { readonly y: number; readonly r: number }) | null;
  readonly buildings: readonly Building[];
  readonly surfaces: readonly SurfaceInfo[];
  /** Where a player entering through the main gate appears. */
  readonly spawn: { readonly x: number; readonly z: number; readonly yaw: number };
  /** Regional climate tag for visual and ecological adaptation (undefined in temperate valley). */
  readonly climate?: 'desert' | 'alpine' | 'coastal';
  /** True in arid desert provinces: suppresses damp vines, flower boxes, white fences and dry-sand crops. */
  readonly arid?: boolean;
  /** True near or above alpine treeline: suppresses temperate vegetable fields. */
  readonly alpine?: boolean;
  /** True in terrain v11+: non-square / twin-bank riverside layout with tight organic enclosure. */
  readonly shaped?: boolean;
  readonly form?: SettlementFormKind;
}

/** A mill's waterwheel, metres. */
const WHEEL_RADIUS = 2.4;
/** It stands where the river is at least this deep, at most this far from its mill's middle. */
const WHEEL_DEPTH = 0.8;
const WHEEL_REACH = 12;

/**
 * A town laid out with its north-west corner at the origin and its main gate in the `main`
 * wall, on ground of the given height (metres, town-local; flat when left out). Pass it through
 * `placeCity` to stand it in the world.
 */
export interface GenerateCityOptions {
  /** Terrain v11+: organic non-square / twin-bank riverside layout. */
  readonly shaped?: boolean;
  /** Suppress European Gothic cathedrals in desert/coastal cultural regions. */
  readonly noCathedral?: boolean;
}

export function generateCity(
  id: string,
  seed: number,
  chunks: number = TUNING.city.chunks,
  main: Face = 'pz',
  height: (x: number, z: number) => number = () => 0,
  options?: GenerateCityOptions,
): CityLayout {
  const site = surveySite(seed, chunks, height);
  const { n, cell, size, heights, water, surfaces, rng } = site;
  // ---- 1. gates and the square --------------------------------------------------------------
  const { gates, gateCell } = placeGates(site, main);
  const { square, at: sq } = placeSquare(site);
  const form = options?.shaped ? createSettlementForm(site, square) : undefined;
  // ---- 2 and 3. streets ---------------------------------------------------------------------
  const plan = layStreets(site, gates, gateCell, square, sq, form);
  const { roads, streets } = plan;
  // ---- 4. houses ----------------------------------------------------------------------------
  const { buildings, buildingOf } = placeHouses(site, plan, square, form);
  // ---- 5. yards -----------------------------------------------------------------------------
  const { blockOf, groundOf } = fillYards(site, roads, buildingOf);
  const trees = plantYardTrees(site, roads, blockOf, buildingOf, buildings, square);
  const wheel = placeWheel(site, roads, buildings, square);
  const spawn = spawnPoint(streets, square);
  const name = rng.pick(CITY_PREFIX) + rng.pick(CITY_SUFFIX);
  const city: CityLayout = {
    id,
    boundary: settlementBoundary(seed, chunks),
    ox: 0,
    oz: 0,
    chunks,
    seed,
    name,
    n,
    cell,
    size,
    heights,
    roads,
    water,
    blockOf,
    buildingOf,
    groundOf,
    gates,
    streets,
    square,
    trees,
    wheel,
    buildings,
    surfaces,
    spawn,
    ...(form ? { shaped: true, form: form.kind } : {}),
    ...placeFeatures({ seed, n, cell, chunks, roads, water, surfaces, buildings, spawn }),
  };
  const cathedral = !options?.noCathedral && chunks >= 3 ? cathedralSite(city, travelAltar(city)) : null;
  if (!cathedral) return city;
  return { ...city, cathedral, trees: trees.filter(t => !onCathedralPlot(cathedral, t, 3.2)) };
}

/** A waterwheel beside the riverside house nearest the square, where the river is deep enough
 * for its paddles. */
function placeWheel(
  site: Site,
  roads: Uint8Array,
  buildings: readonly Building[],
  square: Square,
): CityLayout['wheel'] {
  const { cell, idx, inside, water, ground } = site;
  let wheel: CityLayout['wheel'] = null;
  let wheelD = Infinity;
  for (const b of buildings) {
    const reach = Math.ceil((Math.max(b.hw, b.hd) + WHEEL_REACH) / cell);
    const bx = Math.floor(b.x / cell);
    const bz = Math.floor(b.z / cell);
    let near = -1;
    let nearD = Infinity;
    for (let dz = -reach; dz <= reach; dz++)
      for (let dx = -reach; dx <= reach; dx++) {
        const x = bx + dx;
        const z = bz + dz;
        if (!inside(x, z) || !water[idx(x, z)] || roads[idx(x, z)] !== ROAD_NONE) continue;
        if (ground((x + 0.5) * cell, (z + 0.5) * cell) > WATER_LEVEL - WHEEL_DEPTH) continue;
        const d = Math.hypot((x + 0.5) * cell - b.x, (z + 0.5) * cell - b.z);
        if (d < nearD) {
          nearD = d;
          near = idx(x, z);
        }
      }
    if (near < 0 || nearD > Math.max(b.hw, b.hd) + WHEEL_REACH) continue;
    const d = Math.hypot(b.x - square.x, b.z - square.z);
    if (d < wheelD) {
      wheelD = d;
      const c = site.centreOf(near);
      wheel = { x: c.x, z: c.z, r: WHEEL_RADIUS, y: WATER_LEVEL + WHEEL_RADIUS * 0.55 };
    }
  }
  return wheel;
}

/** Spawn on the main street a little way in from the main gate, looking up it. */
function spawnPoint(streets: readonly Street[], square: Square): CityLayout['spawn'] {
  let spawn = { x: square.x, z: square.z, yaw: 0 };
  const entry = streets.find((s) => s.cls === ROAD_MAIN && s.points.length > 2);
  if (entry) {
    let walked = 0;
    for (let k = 0; k < entry.points.length - 1; k++) {
      const a = entry.points[k]!;
      const b = entry.points[k + 1]!;
      const len = Math.hypot(b.x - a.x, b.z - a.z);
      if (walked + len < 16 && k < entry.points.length - 2) {
        walked += len;
        continue;
      }
      const t = Math.min(1, (16 - walked) / (len || 1));
      spawn = {
        x: a.x + (b.x - a.x) * t,
        z: a.z + (b.z - a.z) * t,
        yaw: Math.atan2(-(b.x - a.x), -(b.z - a.z)),
      };
      break;
    }
  }
  return spawn;
}

/** The same town stood in the world with its north-west corner at (x, z). Heights belong to the
 * land, so they stay as they are. */
export function placeCity(c: CityLayout, at: Point): CityLayout {
  const move = <T extends Point>(p: T): T => ({ ...p, x: p.x + at.x, z: p.z + at.z });
  return {
    ...c,
    ox: c.ox + at.x,
    oz: c.oz + at.z,
    streets: c.streets.map((s) => ({ ...s, points: s.points.map(move) })),
    square: move(c.square),
    cathedral: c.cathedral && move(c.cathedral),
    wheel: c.wheel && move(c.wheel),
    trees: c.trees.map(move),
    buildings: c.buildings.map(move),
    surfaces: c.surfaces.map(move),
    monsters: c.monsters.map(move),
    spawn: move(c.spawn),
  };
}

/** A town's layout on the land the wilderness gives it, where the wilderness put it. */
export function townLayout(
  e: Entrance,
  w: Pick<Wilderness, 'heightAt' | 'planet' | 'climate'> & Partial<Pick<Wilderness, 'terrainVersion'>>,
): CityLayout {
  const continent = w.planet?.region(e.x, e.z)?.name;
  const v11 = (w.terrainVersion ?? 0) >= 11;
  const starter = e.cityId === `c${TUNING.structures.firstCityChunk[0]}_${TUNING.structures.firstCityChunk[1]}`;
  const shaped = v11 && !starter;
  const noCathedral = v11 && (continent === '赭泉' || continent === '落灯');
  const local = generateCity(
    e.cityId,
    e.seed,
    e.chunks,
    e.gate,
    (x, z) => w.heightAt(e.ox + x, e.oz + z),
    shaped || noCathedral ? { shaped, noCathedral } : undefined,
  );
  let city = placeCity(local, { x: e.ox, z: e.oz });
  if (v11 && city.wheel && 'riverAt' in w) {
    const full = w as Wilderness;
    const flow = waterCurrentsOf(full).surfaceAt(city.wheel.x, city.wheel.z);
    if (waterKindAt(full, city.wheel.x, city.wheel.z) !== 'fresh' || Math.hypot(flow.x, flow.z) < 0.08) {
      city = { ...city, wheel: null };
    }
  }
  if (w.planet?.dryClimate(e.x, e.z)) {
    // Sample the same water and soil as the land outside the settlement. Keep the
    // surface slots and layout RNG intact so saved village fingerprints stay stable.
    const cover = (p: Point) => riverbedMeadow(w.climate(p.x, p.z));
    const sand = color('sand'), grass = color('grass'), clay = color('clayTile');
    const surfaces = city.surfaces.map((s, index) => {
      let pigment = s.color;
      if (s.kind === 'ground') pigment = cover(s) > 0.55 ? grass : sand;
      if (s.kind === 'wall' && pigment !== color('cream')) {
        pigment = pigment === color('yellow') || pigment === color('orange') ? sand : color('limewash');
      }
      if (s.kind === 'roof' && unit(hashInts(e.seed, 0xc1a7, index)) < 0.7) pigment = clay;
      return pigment === s.color ? s : { ...s, color: pigment };
    });
    const trees = city.trees
      .filter((tree, i) => unit(hashInts(e.seed, 0x7ee5, i)) < cover(tree))
      .map((tree, i) =>
        unit(hashInts(e.seed, 0x9a11, i)) < 0.78
          ? { ...tree, kind: 'palm' as const, color: color('green') }
          : tree,
      );
    return { ...city, surfaces, trees, climate: 'desert', arid: true };
  }
  if (continent === '枕岚') {
    // Alpine highland palette: weathered stone/slate walls, deep slate & mountain-red roofs, dark timber doors.
    const stone = color('stone'), rock = color('rock'), cream = color('cream');
    const slate = color('slateTile'), charcoal = color('charcoal'), red = color('red'), bark = color('bark');
    const surfaces = city.surfaces.map((s, index) => {
      const r = unit(hashInts(e.seed, 0xa1b1, index));
      let pigment = s.color;
      if (s.kind === 'wall') pigment = r < 0.45 ? stone : r < 0.75 ? cream : rock;
      else if (s.kind === 'roof') pigment = r < 0.65 ? slate : r < 0.88 ? charcoal : red;
      else if (s.kind === 'door') pigment = bark;
      return pigment === s.color ? s : { ...s, color: pigment };
    });
    const trees = city.trees.map((tree, i) => {
      const r = unit(hashInts(e.seed, 0x5c3d, i));
      if (r < 0.72) return { ...tree, color: color('cedar') };
      if (r < 0.9) return { ...tree, color: r < 0.81 ? color('red') : color('orange') };
      return tree;
    });
    const high = e.y > alpineLine(coastalWarmth(w.planet, e.x, e.z)) + 2;
    return { ...city, surfaces, trees, climate: 'alpine', ...(high ? { alpine: true } : {}) };
  }
  if (continent === '落灯') {
    // Coastal archipelago palette: sunlit whitewash/cream walls, azure/teal/coral roofs, bright harbour doors.
    const limewash = color('limewash'), cream = color('cream'), sky = color('sky');
    const blue = color('blue'), teal = color('teal'), pink = color('pink'), clay = color('clayTile');
    const surfaces = city.surfaces.map((s, index) => {
      const r = unit(hashInts(e.seed, 0x10d3, index));
      let pigment = s.color;
      if (s.kind === 'wall') pigment = r < 0.52 ? limewash : r < 0.82 ? cream : sky;
      else if (s.kind === 'roof') pigment = r < 0.36 ? blue : r < 0.66 ? teal : r < 0.84 ? clay : pink;
      else if (s.kind === 'door') pigment = r < 0.5 ? blue : teal;
      return pigment === s.color ? s : { ...s, color: pigment };
    });
    const trees = city.trees.map((tree, i) => {
      const r = unit(hashInts(e.seed, 0x6b10, i));
      if (r < 0.45) return { ...tree, kind: 'blossom' as const, color: r < 0.3 ? pink : cream };
      if (r < 0.7) return { ...tree, kind: 'palm' as const, color: color('green') };
      return tree;
    });
    return { ...city, surfaces, trees, climate: 'coastal' };
  }
  return city;
}

/** The yard surface on the ground at (x, z), or null on streets, under houses and outside. */
export function groundSurfaceAt(l: CityLayout, x: number, z: number): number | null {
  const ix = Math.floor((x - l.ox) / l.cell);
  const iz = Math.floor((z - l.oz) / l.cell);
  if (ix < 0 || iz < 0 || ix >= l.n || iz >= l.n) return null;
  const s = l.groundOf[iz * l.n + ix]!;
  return s >= 0 && villageGroundEdge(l, s, x, z) <= 0.5 ? s : null;
}
