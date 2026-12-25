// A town's district meshes and colliders, where it stands in the world: its ground laid
// over the land's own triangles (yards carry their surfaces), streets as strips draped over it,
// country houses turned to face their street on stone plinths, and the low wall round it.
import * as THREE from 'three';
import { color } from '@/content/palette';
import { hashInts, unit } from '@/world/math/hash';
import { BUILDINGS } from '@/content/templates';
import { type ColliderData, type Vec3Like } from '@/engine/physics/world';
import { GeometryBuilder, NO_SURFACE } from '@/engine/render/geometry-builder';
import { WATER_LEVEL } from '@/world/wilderness/generator';
import { ROAD_MAIN, ROAD_NONE, WET, groundAt, type Building, type CityLayout } from '@/world/city/layout';
import { addTrunk } from '../wilderness/build-chunk';
import { appendTree, treeMatrix, treePalette } from '../wilderness/tree-geometry';
import { buildCountryHouse } from './country-house';
import { appendShrub } from './house-plants';
import { buildCathedral } from './cathedral';
import { buildBoundarySteps } from './build-boundary';
import { villageGroundEdge } from '@/world/city/outline';
import { villageFields } from '@/world/city/fields';
import { buildField } from './build-field';

/** Where buildCity puts colliders: a PhysicsWorld, or a recorder in the city worker. */
export interface ColliderSink {
  addBox(group: string, min: Vec3Like, max: Vec3Like, data?: ColliderData, yaw?: number): unknown;
}

/** A collider turned about +y by `angle` (as rotation.y), centred on (x, z), half `hx` by `hz`
 * across in its own frame, from y0 to y1. */
function turnedCollider(
  physics: ColliderSink,
  group: string,
  t: { x: number; z: number; angle: number; hx: number; hz: number },
  y0: number,
  y1: number,
  data: ColliderData = {},
): void {
  physics.addBox(
    group,
    { x: t.x - t.hx, y: y0, z: t.z - t.hz },
    { x: t.x + t.hx, y: y1, z: t.z + t.hz },
    data,
    t.angle,
  );
}

/** Collider group a town's walls and houses go in, so they leave with it. */
export const cityGroup = (id: string): string => `city:${id}`;

/** How far each kind of paving floats over the ground, so crossings never flicker. */
const LIFT = { square: 0.13, 3: 0.11, 2: 0.1, 1: 0.09 } as const;
/** Keep the yard above the identical wilderness triangles even at shallow viewing angles. */
const YARD_LIFT = 0.024;
/** Street strips are cut at most this far apart along their length, to follow the land. */
const STRIP_STEP = 2;
const UP = { x: 0, y: 1, z: 0 };
/** Bridges: how high the deck stands over the water at the least, how much it arches over a
 * long span, how thick the deck is, and its railings. */
const BRIDGE = { clearance: 0.7, arch: 0.07, maxArch: 1.4, deck: 0.45, rail: 0.95 } as const;
/** Garden fences: height, spacing of posts, and half the path's gap at the gate. */
const FENCE = { height: 0.95, post: 1.1, gate: 1.3 } as const;
/** Steps down to the river beside a bridge: rise and tread of each. */
const STEP = { rise: 0.3, tread: 0.55 } as const;

/** A box turned about +y (its own +z along `angle`), in one colour. */
function turnedSolid(g: GeometryBuilder, at: Vec3Like, angle: number, half: Vec3Like, tint: number): void {
  const b = new GeometryBuilder();
  const all = { px: tint, nx: tint, py: tint, ny: tint, pz: tint, nz: tint };
  b.box({ x: -half.x, y: -half.y, z: -half.z }, { x: half.x, y: half.y, z: half.z }, all);
  g.append(b, new THREE.Matrix4().makeRotationY(angle).setPosition(at.x, at.y, at.z));
}

/** A quad of four corners in order round it, wound to face up whichever way they go round. */
function upQuad(
  paving: number[],
  g: GeometryBuilder,
  q: readonly [Vec3Like, Vec3Like, Vec3Like, Vec3Like],
  normals: readonly [Vec3Like, Vec3Like, Vec3Like, Vec3Like],
  tint: number,
  edge?: readonly [number, number, number, number],
): void {
  const [a, b, c, d] = q;
  for (const p of q) paving.push(p.x, p.y, p.z);
  const cross = (b.x - a.x) * (d.z - a.z) - (b.z - a.z) * (d.x - a.x);
  if (cross > 0) g.quadSmooth(a, d, c, b, [normals[0], normals[3], normals[2], normals[1]], tint);
  else g.quadSmooth(a, b, c, d, normals, tint);
  if (edge) g.pathEdge(cross > 0 ? [edge[0], edge[3], edge[2], edge[1]] : edge);
}

/** One district's share of a town: drawn in full near by, and with its houses as shells (no
 * window frames, doors or flower boxes) from far off. Ground, streets and walls are in both. */
export interface CityTile {
  readonly paving: number[];
  readonly full: GeometryBuilder;
  readonly far: GeometryBuilder;
}

/** A town's geometry, a tile per district, so the camera and the sun's shadow camera draw only
 * the tiles they see. Colliders go to `physics` once. */
export function buildCity(city: CityLayout, physics: ColliderSink, streamed = false): CityTile[] {
  const steps = buildCitySteps(city, physics, streamed);
  for (;;) {
    const next = steps.next();
    if (next.done) return next.value;
  }
}

/** Main-thread fallback when the worker has not finished: keep the same geometry
 * and collider order, but allow the scene's build budget to interrupt the work. */
export function* buildCitySteps(
  city: CityLayout,
  physics: ColliderSink,
  streamed = false,
): Generator<void, CityTile[], void> {
  const group = cityGroup(city.id);
  const { n, cell, groundOf, ox, oz, heights, chunks } = city;
  const tiles = Array.from({ length: chunks * chunks }, () => ({
    base: new GeometryBuilder(),
    paving: [] as number[],
    full: new GeometryBuilder(),
    far: new GeometryBuilder(),
  }));
  const per = city.size / chunks;
  const side = (v: number): number => Math.min(chunks - 1, Math.max(0, Math.floor(v / per)));
  const tileAt = (x: number, z: number) => tiles[side(z - oz) * chunks + side(x - ox)]!;
  const corner = (kx: number, kz: number): number => heights[kz * (n + 1) + kx]!;
  const ground = (x: number, z: number): number => groundAt(city, x, z);
  const normalAt = (x: number, z: number): THREE.Vector3 =>
    new THREE.Vector3(
      ground(x - 1, z) - ground(x + 1, z),
      2,
      ground(x, z - 1) - ground(x, z + 1),
    ).normalize();

  // ground: the land's own two triangles per cell, so it lies exactly over the terrain
  const kNormal = (kx: number, kz: number): THREE.Vector3 =>
    new THREE.Vector3(
      corner(Math.max(0, kx - 1), kz) - corner(Math.min(n, kx + 1), kz),
      2 * cell,
      corner(kx, Math.max(0, kz - 1)) - corner(kx, Math.min(n, kz + 1)),
    ).normalize();
  const groundColorAt = (ix: number, iz: number): number => {
    if (ix < 0 || iz < 0 || ix >= n || iz >= n) return -1;
    const surface = groundOf[iz * n + ix]!;
    return surface < 0 ? -1 : city.surfaces[surface]!.color;
  };
  for (let iz = 0; iz < n; iz++) {
    for (let ix = 0; ix < n; ix++) {
      const surface = groundOf[iz * n + ix]!;
      // Open verges are already drawn by the wilderness ground under the village.
      if (surface < 0) continue;
      const c = city.surfaces[surface]!.color;
      const P = (kx: number, kz: number): Vec3Like => ({
        x: ox + kx * cell,
        y: corner(kx, kz) + YARD_LIFT,
        z: oz + kz * cell,
      });
      // (x+1, z), (x, z), (x, z+1), (x+1, z+1): the diagonal runs (x+1, z)–(x, z+1)
      const base = tileAt(ox + (ix + 0.5) * cell, oz + (iz + 0.5) * cell).base;
      const paving = tileAt(ox + (ix + 0.5) * cell, oz + (iz + 0.5) * cell).paving;
      for (const p of [P(ix + 1, iz), P(ix, iz), P(ix, iz + 1), P(ix + 1, iz + 1)])
        paving.push(p.x, p.y, p.z);
      base.quadSmooth(
        P(ix + 1, iz),
        P(ix, iz),
        P(ix, iz + 1),
        P(ix + 1, iz + 1),
        [kNormal(ix + 1, iz), kNormal(ix, iz), kNormal(ix, iz + 1), kNormal(ix + 1, iz + 1)],
        c,
        surface,
      );
      // Join adjacent cells of the same material across surface boundaries.
      const sides =
        Number(groundColorAt(ix - 1, iz) !== c) +
        2 * Number(groundColorAt(ix + 1, iz) !== c) +
        4 * Number(groundColorAt(ix, iz - 1) !== c) +
        8 * Number(groundColorAt(ix, iz + 1) !== c);
      base.pathEdge(
        [
          villageGroundEdge(city, surface, ox + (ix + 1) * cell, oz + iz * cell),
          villageGroundEdge(city, surface, ox + ix * cell, oz + iz * cell),
          villageGroundEdge(city, surface, ox + ix * cell, oz + (iz + 1) * cell),
          villageGroundEdge(city, surface, ox + (ix + 1) * cell, oz + (iz + 1) * cell),
        ],
        sides,
      );
    }

    yield;
  }

  // the square: a disc of flagstones
  const sq = city.square;
  const sqTile = tileAt(sq.x, sq.z).base;
  const rim = 28;
  for (let k = 0; k < rim; k++) {
    const a0 = (k / rim) * Math.PI * 2;
    const a1 = ((k + 1) / rim) * Math.PI * 2;
    const ring = (a: number, r: number): Vec3Like => {
      const x = sq.x + Math.cos(a) * r;
      const z = sq.z + Math.sin(a) * r;
      return { x, y: ground(x, z) + LIFT.square, z };
    };
    for (const [r0, r1] of [
      [0, sq.r / 2],
      [sq.r / 2, sq.r],
    ] as const) {
      upQuad(
        tileAt(sq.x, sq.z).paving,
        sqTile,
        [ring(a0, r0), ring(a0, r1), ring(a1, r1), ring(a1, r0)],
        [UP, UP, UP, UP],
        color('stone'),
      );
    }
  }

  yield;
  // streets: strips draped over the ground, three points across so they follow its camber
  for (const st of city.streets) {
    if (st.points.length < 2) continue;
    const pts: { x: number; z: number }[] = [];
    for (let k = 0; k < st.points.length - 1; k++) {
      const a = st.points[k]!;
      const b = st.points[k + 1]!;
      const steps = Math.max(1, Math.ceil(Math.hypot(b.x - a.x, b.z - a.z) / STRIP_STEP));
      for (let j = 0; j < steps; j++)
        pts.push({ x: a.x + ((b.x - a.x) * j) / steps, z: a.z + ((b.z - a.z) * j) / steps });
    }
    pts.push(st.points[st.points.length - 1]!);
    const lift = LIFT[st.cls];
    const tint = st.cls === ROAD_MAIN ? color('stone') : color('sand');
    // where the street meets the river it goes over on a bridge: rows over the water stand
    // on a deck arching from bank to bank instead of on the ground
    const deck = bridgeDeck(
      pts.map((p) => ground(p.x, p.z)),
      pts,
      lift,
    );
    const rows = pts.map((p, i) => {
      const a = pts[Math.max(0, i - 1)]!;
      const b = pts[Math.min(pts.length - 1, i + 1)]!;
      const len = Math.hypot(b.x - a.x, b.z - a.z) || 1;
      const nx = -(b.z - a.z) / len;
      const nz = (b.x - a.x) / len;
      return [-1, 0, 1].map((u) => {
        // on the ground a street's edges wander and sink into the verge rather than running
        // ruled straight a hand's breadth over it; on a bridge deck they keep to the deck
        const onDeck = deck[i] !== undefined;
        const ragged =
          u === 0 || onDeck
            ? 1
            : 0.9 +
              0.1 * Math.sin(p.x * 1.3 + p.z * 0.7 + u) +
              0.06 * Math.sin(p.x * 3.7 - p.z * 2.9 + u * 2);
        const x = p.x + nx * u * (st.width / 2) * ragged;
        const z = p.z + nz * u * (st.width / 2) * ragged;
        const y = deck[i] ?? ground(x, z) + (u === 0 ? lift : lift * 0.55);
        return { p: { x, y, z }, n: onDeck ? UP : normalAt(x, z) };
      });
    });
    for (const span of spansOf(deck)) {
      buildBridge(span, pts, deck, st.width, tileAt, group, physics);
      yield;
    }
    for (let i = 0; i < rows.length - 1; i++) {
      for (let j = 0; j < 2; j++) {
        const a = rows[i]![j]!;
        const b = rows[i]![j + 1]!;
        const c = rows[i + 1]![j + 1]!;
        const d = rows[i + 1]![j]!;
        const verge = j === 0 ? ([0.82, 0, 0, 0.82] as const) : ([0, 0.82, 0.82, 0] as const);
        const onDeck = deck[i] !== undefined || deck[i + 1] !== undefined;
        upQuad(
          tileAt(a.p.x, a.p.z).paving,
          tileAt(a.p.x, a.p.z).base,
          [a.p, b.p, c.p, d.p],
          [a.n, b.n, c.n, d.n],
          tint,
          onDeck ? undefined : verge,
        );
      }
      if (i % 16 === 15) yield;
    }
    yield;
  }

  for (const field of villageFields(city)) {
    buildField(tileAt(field.x, field.z).base, field, ground);
    yield;
  }

  if (city.cathedral) {
    const site = city.cathedral, tile = tileAt(site.x, site.z);
    buildCathedral(tile.far, site, city.seed, false, physics, group);
    yield;
    buildCathedral(tile.full, site, city.seed, true);
    yield;
  }

  for (const b of city.buildings) {
    const t = tileAt(b.x, b.z);
    buildHouse(streamed ? null : t.full, t.far, city, b, group, physics);
    yield;
  }

  // Streamed towns instance trees separately. Their colliders still live with the town.
  for (const t of city.trees) {
    if (!streamed) {
      const tile = tileAt(t.x, t.z);
      const palette = treePalette(t);
      const m = treeMatrix(t);
      appendTree(tile.full, palette, m, false, t.kind);
      appendTree(tile.far, palette, m, true, t.kind);
    }
    addTrunk(physics, group, t);
    yield;
  }

  buildWell(tileAt(sq.x, sq.z).base, { x: sq.x, y: ground(sq.x, sq.z), z: sq.z }, group, physics);

  yield* buildBoundarySteps(city, tileAt, physics);
  yield;
  const same = new THREE.Matrix4();
  const result: CityTile[] = [];
  for (const { base, full, far, paving } of tiles) {
    full.append(base, same);
    yield;
    far.append(base, same);
    result.push({ full, far, paving });
    yield;
  }
  return result;
}

/** A single flight mesh in town-relative coordinates. Reuse the actual roof
 * silhouettes and street raster, without a surface texture or physics world. */
export function buildAerialTown(city: CityLayout): THREE.BufferGeometry {
  const g = new GeometryBuilder();
  const { ox, oz, n, cell, heights, roads } = city;
  const point = (x: number, z: number) => ({
    x: ox + x * cell,
    y: Math.max(WATER_LEVEL + 0.7, heights[z * (n + 1) + x]! + LIFT.square),
    z: oz + z * cell,
  });
  for (let i = 0; i < roads.length; i++) {
    if (roads[i] === ROAD_NONE) continue;
    const x = i % n;
    const z = Math.floor(i / n);
    const tint = roads[i] === ROAD_MAIN ? color('stone') : color('sand');
    g.quad(point(x + 1, z), point(x, z), point(x, z + 1), point(x + 1, z + 1), UP, tint);
  }
  for (const b of city.buildings) buildHouse(null, g, city, b, cityGroup(city.id), null);
  if (city.cathedral) buildCathedral(g, city.cathedral, city.seed, false);
  const mesh = g.build({ x: ox, z: oz });
  mesh.getAttribute('aSurface').array.fill(NO_SURFACE);
  return mesh;
}

/** Only the disposable visuals. The shell pass has already installed every collider. */
export function* buildDistrictHouses(
  city: CityLayout,
  buildings: readonly Building[],
  origin: { x: number; z: number },
): Generator<void, THREE.BufferGeometry[], void> {
  // Cluster nearby houses into small 4-house batches so Three.js frustum culling skips
  // off-screen streets instead of drawing an entire 128 m district when one house is in view.
  const cell = 24;
  const sorted = [...buildings].sort(
    (a, b) => Math.floor(a.z / cell) - Math.floor(b.z / cell) || a.x - b.x,
  );
  const batch = 4;
  const meshes: THREE.BufferGeometry[] = [];
  for (let start = 0; start < sorted.length; start += batch) {
    const g = new GeometryBuilder();
    for (let i = start; i < Math.min(start + batch, sorted.length); i++) {
      buildHouse(g, null, city, sorted[i]!, cityGroup(city.id), null);
      yield;
    }
    meshes.push(g.build(origin));
    yield;
  }
  return meshes;
}

/** A country house built in its own frame (front +z, floor at 0), then turned and set on its
 * pad, with a stone plinth down to the ground and steps up to the door where it needs them. */
function buildHouse(
  g: GeometryBuilder | null,
  shell: GeometryBuilder | null,
  city: CityLayout,
  b: Building,
  group: string,
  physics: ColliderSink | null,
): void {
  const h = g && new GeometryBuilder();
  const far = shell && new GeometryBuilder();
  const stone = color('stone');
  const walls = city.surfaces[b.walls.px]!.color;
  const { hw, hd } = b;
  const inset = 0.25;
  const down = b.foot - b.base - 0.4;
  const boxes: { min: Vec3Like; max: Vec3Like; data: ColliderData }[] = [];
  const house = {
    appearanceSeed: hashInts(city.seed, b.id),
    x0: -hw,
    x1: hw,
    z0: -hd,
    z1: hd,
    base: 0,
    foot: b.foot - b.base,
    height: b.height,
    front: 'pz',
    doorAt: 0,
    style: BUILDINGS[b.template]!.key,
    // field stone is dressed for a house: raw rock is painted with a boulder's moss and lichen
    plaster: walls === color('rock') ? stone : walls,
    tile: city.surfaces[b.roof]!.color,
    doorColor: city.surfaces[b.door]!.color,
    surfaces: b,
    ...(city.arid ? { arid: true } : {}),
    ...(city.arid && city.shaped ? { flatRoof: true } : {}),
  } as const;
  // the walls reach down through the plinth, so nothing walks in under a house on a slope
  const record = (min: Vec3Like, max: Vec3Like, data: ColliderData) => {
    if (physics) boxes.push({ min: { ...min, y: min.y <= 0 ? down : min.y }, max, data });
  };
  if (h) buildCountryHouse(h, house, record);
  if (far) buildCountryHouse(far, house, h ? () => {} : record, false);
  const all = (c: number) => ({ px: c, nx: c, pz: c, nz: c, py: c });
  const plinthMin = { x: -hw - inset, y: down, z: -hd - inset };
  const plinthMax = { x: hw + inset, y: 0.03, z: hd + inset };
  for (const k of [h, far]) k?.box(plinthMin, plinthMax, all(stone));
  boxes.push({ min: plinthMin, max: plinthMax, data: { tag: 'walk-surface' } });
  // steps down from the door to the street
  const rise = b.base - b.step;
  const flights = rise > 0.35 ? Math.ceil(rise / 0.3) : 0;
  for (let k = 0; k < flights; k++) {
    const top = -k * (rise / flights);
    const min = { x: -1.1, y: down, z: hd + inset };
    const max = { x: 1.1, y: top, z: hd + inset + 0.42 * (k + 1) };
    for (const k of [h, far]) k?.box(min, max, all(stone));
    boxes.push({ min, max, data: { tag: 'walk-surface' } });
  }
  if (b.garden > 0) fenceGarden(h, b, boxes, !!city.arid);
  plantBeds(h, far, city, b, house.appearanceSeed, house.style === 'barn');
  const turn = new THREE.Matrix4().makeRotationY(b.angle).setPosition(b.x, b.base, b.z);
  if (h) g!.append(h, turn);
  if (far) shell!.append(far, turn);
  if (!physics) return;
  const c = Math.cos(b.angle);
  const s = Math.sin(b.angle);
  for (const box of boxes) {
    // Move each collider's centre from the house's local frame to the town.
    const mx = (box.min.x + box.max.x) / 2;
    const mz = (box.min.z + box.max.z) / 2;
    const x = b.x + c * mx + s * mz;
    const z = b.z - s * mx + c * mz;
    turnedCollider(
      physics,
      group,
      { x, z, angle: b.angle, hx: (box.max.x - box.min.x) / 2, hz: (box.max.z - box.min.z) / 2 },
      b.base + box.min.y,
      b.base + box.max.y,
      box.data,
    );
  }
}

/**
 * Deck heights for the stretch of a street over water, by row: undefined where the street is
 * on the ground. A bridge runs from the last dry row before the water to the first after it,
 * level with the banks, at least `clearance` over the water, arching a little over a long span.
 */
function bridgeDeck(
  grounds: readonly number[],
  pts: readonly { x: number; z: number }[],
  lift: number,
): (number | undefined)[] {
  const deck: (number | undefined)[] = grounds.map(() => undefined);
  for (let i = 0; i < grounds.length; i++) {
    if (grounds[i]! >= WET) continue;
    let j = i;
    while (j + 1 < grounds.length && grounds[j + 1]! < WET) j++;
    // the dry rows either side carry the bridge's ends
    const a = Math.max(0, i - 1);
    const b = Math.min(grounds.length - 1, j + 1);
    const ya = grounds[a]! + lift;
    const yb = grounds[b]! + lift;
    let length = 0;
    for (let k = a; k < b; k++) length += Math.hypot(pts[k + 1]!.x - pts[k]!.x, pts[k + 1]!.z - pts[k]!.z);
    const arch = Math.min(BRIDGE.maxArch, length * BRIDGE.arch);
    let walked = 0;
    for (let k = a; k <= b; k++) {
      if (k > a) walked += Math.hypot(pts[k]!.x - pts[k - 1]!.x, pts[k]!.z - pts[k - 1]!.z);
      const t = length > 0 ? walked / length : 0;
      const level = ya + (yb - ya) * t;
      deck[k] = Math.max(level, WATER_LEVEL + BRIDGE.clearance) + arch * Math.sin(Math.PI * t);
    }
    i = j;
  }
  return deck;
}

/** The row ranges [first, last] of each bridge in a street's deck heights. */
function spansOf(deck: readonly (number | undefined)[]): [number, number][] {
  const spans: [number, number][] = [];
  for (let i = 0; i < deck.length; i++) {
    if (deck[i] === undefined) continue;
    let j = i;
    while (j + 1 < deck.length && deck[j + 1] !== undefined) j++;
    spans.push([i, j]);
    i = j;
  }
  return spans;
}

/**
 * A bridge's sides, railings and colliders, a segment at a time along the street (its deck is
 * the street's own strip, lifted), and steps down to the water beside its first end.
 */
function buildBridge(
  [first, last]: [number, number],
  pts: readonly { x: number; z: number }[],
  deck: readonly (number | undefined)[],
  width: number,
  tileAt: (x: number, z: number) => { base: GeometryBuilder },
  group: string,
  physics: ColliderSink,
): void {
  const stone = color('rock');
  const wood = color('bark');
  const half = width / 2;
  for (let k = first; k < last; k++) {
    const a = pts[k]!;
    const b = pts[k + 1]!;
    const len = Math.hypot(b.x - a.x, b.z - a.z);
    if (len < 1e-3) continue;
    const angle = Math.atan2(b.x - a.x, b.z - a.z);
    const ya = deck[k]!;
    const yb = deck[k + 1]!;
    const top = Math.max(ya, yb);
    const mid = { x: (a.x + b.x) / 2, z: (a.z + b.z) / 2 };
    const g = tileAt(mid.x, mid.z).base;
    // the deck's body under the paving: its stone sides show from the river
    turnedSolid(
      g,
      { x: mid.x, y: (ya + yb) / 2 - BRIDGE.deck / 2 - 0.02, z: mid.z },
      angle,
      { x: half + 0.15, y: BRIDGE.deck / 2, z: len / 2 + 0.05 },
      stone,
    );
    turnedCollider(
      physics,
      group,
      { x: mid.x, z: mid.z, angle, hx: half, hz: len / 2 + 0.05 },
      Math.min(ya, yb) - BRIDGE.deck,
      top,
      { tag: 'walk-surface' },
    );
    // railings on both sides: a post per segment and a rail along the top
    const c = Math.cos(angle);
    const s = Math.sin(angle);
    for (const side of [-1, 1]) {
      const ex = c * side * (half + 0.08);
      const ez = -s * side * (half + 0.08);
      turnedSolid(
        g,
        { x: a.x + ex, y: ya + BRIDGE.rail / 2, z: a.z + ez },
        angle,
        { x: 0.08, y: BRIDGE.rail / 2, z: 0.08 },
        wood,
      );
      turnedSolid(
        g,
        { x: mid.x + ex, y: (ya + yb) / 2 + BRIDGE.rail - 0.05, z: mid.z + ez },
        angle,
        { x: 0.06, y: 0.05, z: len / 2 + 0.04 },
        wood,
      );
      turnedCollider(
        physics,
        group,
        { x: mid.x + ex, z: mid.z + ez, angle, hx: 0.08, hz: len / 2 },
        Math.min(ya, yb),
        top + BRIDGE.rail,
      );
    }
  }
  // steps down to the water beside the bridge's first end, along the bank
  const a = pts[first]!;
  const b = pts[Math.min(last, first + 1)]!;
  const len = Math.hypot(b.x - a.x, b.z - a.z);
  if (len < 1e-3 || last - first < 3) return;
  const angle = Math.atan2(b.x - a.x, b.z - a.z);
  const fx = (b.x - a.x) / len;
  const fz = (b.z - a.z) / len;
  const sideX = Math.cos(angle) * (half + 1.6);
  const sideZ = -Math.sin(angle) * (half + 1.6);
  let y = deck[first]! - STEP.rise;
  for (let k = 0; k < 10 && y > WATER_LEVEL - 0.25; k++, y -= STEP.rise) {
    const at = { x: a.x + sideX + fx * STEP.tread * (k + 0.5), z: a.z + sideZ + fz * STEP.tread * (k + 0.5) };
    const bottom = WATER_LEVEL - 1.2;
    turnedSolid(
      tileAt(at.x, at.z).base,
      { x: at.x, y: (y + bottom) / 2, z: at.z },
      angle,
      { x: 0.8, y: (y - bottom) / 2, z: STEP.tread / 2 },
      stone,
    );
    turnedCollider(physics, group, { x: at.x, z: at.z, angle, hx: 0.8, hz: STEP.tread / 2 }, bottom, y, {
      tag: 'walk-surface',
    });
  }
}

/** Shrubs along the foot of the walls, by the front corners and down the sides: never before
 * the door. They only dress the house, so they take no part in collision. */
function plantBeds(
  near: GeometryBuilder | null,
  far: GeometryBuilder | null,
  city: CityLayout,
  b: Building,
  seed: number,
  barn: boolean,
): void {
  if (city.arid) {
    // Only houses on damp oasis grass keep garden shrubs; dry desert plots stay bare sand.
    const ix = Math.floor((b.x - city.ox) / city.cell);
    const iz = Math.floor((b.z - city.oz) / city.cell);
    const groundIdx = ix >= 0 && iz >= 0 && ix < city.n && iz < city.n ? city.groundOf[iz * city.n + ix]! : -1;
    if (groundIdx < 0 || city.surfaces[groundIdx]?.color !== color('grass')) return;
  }
  const { hw, hd } = b;
  const beds: readonly (readonly [number, number, number])[] = [
    [-hw + 0.5, hd + 0.62, b.walls.pz],
    [hw - 0.5, hd + 0.62, b.walls.pz],
    [-hw - 0.66, hd * 0.45, b.walls.nx],
    [-hw - 0.62, -hd * 0.4, b.walls.nx],
    [hw + 0.66, hd * 0.35, b.walls.px],
    [hw + 0.62, -hd * 0.5, b.walls.px],
  ];
  const c = Math.cos(b.angle),
    s = Math.sin(b.angle);
  for (const [i, [x, z, surface]] of beds.entries()) {
    const roll = (salt: number) => unit(hashInts(seed, 0x5b0d + i, salt));
    if (roll(0) > (barn ? 0.35 : i < 2 ? 0.8 : 0.55)) continue;
    const at = { x: b.x + c * x + s * z, z: b.z - s * x + c * z };
    const y = groundAt(city, at.x, at.z) - b.base - 0.04;
    const size = 0.95 + 0.5 * roll(4);
    for (const g of [near, far]) if (g) appendShrub(g, { x, y, z }, size, surface, roll, g === near);
  }
}

/** A white picket fence round a house's front garden, in the house's own frame (front +z,
 * floor at 0), standing on the ground before the door, open at the path. */
function fenceGarden(
  h: GeometryBuilder | null,
  b: Building,
  boxes: { min: Vec3Like; max: Vec3Like; data: ColliderData }[],
  arid = false,
): void {
  const paint = color(arid ? 'sand' : 'limewash');
  const all = { px: paint, nx: paint, pz: paint, nz: paint, py: paint };
  const foot = b.step - b.base;
  const bottom = foot - 0.4;
  const top = foot + FENCE.height;
  const wide = b.hw + 0.4;
  const front = b.hd + b.garden;
  /** A straight run from (x0, z0) to (x1, z1): posts, two rails, one collider. */
  const run = (x0: number, z0: number, x1: number, z1: number): void => {
    const len = Math.hypot(x1 - x0, z1 - z0);
    const posts = Math.max(1, Math.round(len / FENCE.post));
    for (let k = 0; h && k <= posts; k++) {
      const x = x0 + ((x1 - x0) * k) / posts;
      const z = z0 + ((z1 - z0) * k) / posts;
      h.box({ x: x - 0.05, y: bottom, z: z - 0.05 }, { x: x + 0.05, y: top, z: z + 0.05 }, all);
    }
    const lo = { x: Math.min(x0, x1) - 0.03, z: Math.min(z0, z1) - 0.03 };
    const hi = { x: Math.max(x0, x1) + 0.03, z: Math.max(z0, z1) + 0.03 };
    for (const y of [foot + 0.35, top - 0.15])
      h?.box({ x: lo.x, y: y - 0.04, z: lo.z }, { x: hi.x, y: y + 0.04, z: hi.z }, all);
    boxes.push({
      min: { x: lo.x, y: bottom, z: lo.z },
      max: { x: hi.x, y: top, z: hi.z },
      data: {},
    });
  };
  run(-wide, front, -FENCE.gate, front);
  run(FENCE.gate, front, wide, front);
  for (const x of [-wide, wide]) run(x, b.hd - 0.4, x, front);
}

/** A stone well in the middle of the square, with its little roof. */
function buildWell(g: GeometryBuilder, at: Vec3Like, group: string, physics: ColliderSink): void {
  const stone = color('rock');
  const wood = color('bark');
  const tile = color('clayTile');
  const m = new THREE.Matrix4();
  const sides = 14;
  const innerRadius = 0.98;
  const waterHeight = 0.4;
  // One stone profile runs up the outside, over the rim and down the inside to the water.
  const wall = new THREE.LatheGeometry(
    [
      new THREE.Vector2(1.2, -0.2),
      new THREE.Vector2(1.1, 0.76),
      new THREE.Vector2(1.26, 0.9),
      new THREE.Vector2(1.12, 1.04),
      new THREE.Vector2(innerRadius, 0.9),
      new THREE.Vector2(innerRadius, waterHeight),
    ],
    sides,
  );
  g.mesh(wall, m.makeTranslation(at.x, at.y, at.z), stone);
  wall.dispose();
  // Match the inner wall's corners so the water meets the stone on every side.
  const water = new THREE.CircleGeometry(innerRadius, sides, -Math.PI / 2).rotateX(-Math.PI / 2);
  g.mesh(water, m.makeTranslation(at.x, at.y + waterHeight, at.z), color('water'));
  water.dispose();
  const all = (c: number) => ({ px: c, nx: c, pz: c, nz: c, py: c });
  for (const x of [-1.25, 1.25])
    g.box(
      { x: at.x + x - 0.09, y: at.y, z: at.z - 0.09 },
      { x: at.x + x + 0.09, y: at.y + 2.5, z: at.z + 0.09 },
      all(wood),
    );
  g.box(
    { x: at.x - 1.3, y: at.y + 2.15, z: at.z - 0.06 },
    { x: at.x + 1.3, y: at.y + 2.27, z: at.z + 0.06 },
    all(wood),
  );
  // a pitched roof of two slabs over the windlass
  const slab = new THREE.BoxGeometry(3, 0.08, 1.15);
  for (const side of [-1, 1])
    g.mesh(slab, m.makeRotationX(side * 0.55).setPosition(at.x, at.y + 2.75, at.z + side * 0.48), tile);
  slab.dispose();
  physics.addBox(
    group,
    { x: at.x - 1.25, y: at.y - 0.5, z: at.z - 1.25 },
    { x: at.x + 1.25, y: at.y + 0.95, z: at.z + 1.25 },
  );
}
