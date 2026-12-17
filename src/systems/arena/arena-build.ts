// What the arena looks like: a round paved court in front of painted mountains. A whitewashed
// wall with a tiled coping and timber posts runs round it, broken by four gatehouses; silk hangs
// on it, red over the east half and blue over the west, so a glance tells which way one faces.
// In the middle a raised stone stage with a lantern on each corner; broken stone walls for cover
// between. Everything solid lies inside the boxes of world/arena/site.ts, which the server
// judges shots by.
import * as THREE from 'three';
import { RoundedBoxGeometry } from 'three/examples/jsm/geometries/RoundedBoxGeometry.js';
import { ARENA } from '@/content/arena';
import { color, LANTERN_BASE } from '@/content/palette';
import { ALWAYS_COLOR, GeometryBuilder } from '@/engine/render/geometry-builder';
import { lumpGeometry } from '@/engine/render/soft-shapes';
import type { Tree } from '@/world/wilderness/chunk';
import { Rng } from '@/world/math/rng';
import type { ArenaSite } from '@/world/arena/site';

const TAU = Math.PI * 2;
const IDENTITY = new THREE.Matrix4();
/** How far the ground runs on behind the wall, under the trees. */
const OUTSKIRTS = 120;
/** Half the angle a gatehouse takes out of the wall. */
const GATE = 0.085;

const shapes = new Map<string, THREE.BufferGeometry>();
/** A block with its edges rounded off, centred on the origin. */
export function rounded(w: number, h: number, d: number): THREE.BufferGeometry {
  const key = [w, h, d].map((v) => v.toFixed(2)).join();
  let g = shapes.get(key);
  if (!g)
    shapes.set(key, (g = new RoundedBoxGeometry(w, h, d, 2, Math.min(0.12, Math.min(w, h, d) / 2 - 0.01))));
  return g;
}

/** A strip swept round the centre: `profile` is (radius, height) pairs, walked so that the
 * surface faces to the left of the walk seen from above its start. */
function sweep(
  profile: readonly (readonly [number, number])[],
  a0: number,
  a1: number,
  steps: number,
): THREE.BufferGeometry {
  const pos: number[] = [];
  const index: number[] = [];
  const P = profile.length;
  for (let i = 0; i <= steps; i++) {
    const a = a0 + ((a1 - a0) * i) / steps;
    for (const [r, y] of profile) pos.push(Math.cos(a) * r, y, Math.sin(a) * r);
  }
  for (let i = 0; i < steps; i++)
    for (let k = 0; k < P - 1; k++) {
      const a = i * P + k;
      const b = a + P;
      index.push(a, a + 1, b, b, a + 1, b + 1);
    }
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
  g.setIndex(index);
  g.computeVertexNormals();
  return g;
}

/** A flat ring, facing up. */
const annulus = (r0: number, r1: number, y: number, a0 = 0, a1 = TAU, steps = 96): THREE.BufferGeometry =>
  sweep(
    [
      [r1, y],
      [r0, y],
    ],
    a0,
    a1,
    steps,
  );

/** Something upright on the ring at angle `a`, `r` out, turned to face the middle. */
const onRing = (a: number, r: number, y: number): THREE.Matrix4 =>
  new THREE.Matrix4()
    .makeRotationY(Math.PI / 2 - a + Math.PI)
    .setPosition(Math.cos(a) * r, y, Math.sin(a) * r);

/** The paving: rings of flags with darker joints, two inlaid bands, and turf along the wall. */
function paving(g: GeometryBuilder, y: number): void {
  const flat = (r0: number, r1: number, c: number, lift: number, a0 = 0, a1 = TAU, steps = 96): void =>
    g.meshSmooth(annulus(r0, r1, y + lift, a0, a1, steps), IDENTITY, c, ALWAYS_COLOR);
  const rng = new Rng(71);
  // the bed the joints show
  flat(0, 42, color('rock'), 0);
  for (let r = 8; r < 41.5; r += 2) {
    const n = Math.max(12, Math.round((TAU * (r + 1)) / 3));
    const shift = rng.next();
    for (let i = 0; i < n; i++) {
      const gap = 0.035 / (r + 1);
      const a0 = ((i + shift) / n) * TAU + gap;
      const a1 = ((i + shift + 1) / n) * TAU - gap;
      flat(r + 0.04, r + 1.96, color('stone'), 0.012, a0, a1, 4);
    }
  }
  // two inlaid bands: a slate line either side of a row of small tiles
  for (const r of [23, 35]) {
    flat(r - 0.62, r - 0.46, color('slateTile'), 0.02);
    flat(r + 0.46, r + 0.62, color('slateTile'), 0.02);
    const n = Math.round((TAU * r) / 1.1 / 2) * 2;
    for (let i = 0; i < n; i++)
      flat(r - 0.34, r + 0.34, color(i % 2 ? 'teal' : 'rock'), 0.018, (i / n) * TAU + 0.002, ((i + 1) / n) * TAU - 0.002, 2);
  }
  // turf along the wall, running on under the trees outside, with low tufts and flowers in it:
  // nothing anyone could hide in
  flat(42, OUTSKIRTS, color('grass'), -0.02);
  const m = new THREE.Matrix4();
  const turn = new THREE.Quaternion();
  const tufts = [lumpGeometry(5, 0.3), lumpGeometry(6, 0.3), lumpGeometry(7, 0.3)];
  for (let i = 0; i < 260; i++) {
    const a = rng.next() * TAU;
    if (Math.abs(Math.sin(2 * a)) < Math.sin(2 * GATE)) continue;
    const r = 42.5 + rng.next() * 2.1;
    const bloom = rng.next() < 0.4;
    const size = bloom ? 0.07 + rng.next() * 0.05 : 0.22 + rng.next() * 0.26;
    const at = new THREE.Vector3(Math.cos(a) * r, y + (bloom ? 0.2 : 0), Math.sin(a) * r);
    g.meshSmooth(
      tufts[i % 3]!,
      m.compose(at, turn, new THREE.Vector3(size, size * 0.62, size)),
      color(bloom ? (['pink', 'cream', 'yellow'] as const)[i % 3]! : 'sprout'),
      ALWAYS_COLOR,
    );
  }
}

/** The wall round the court, between the gates. */
function wall(g: GeometryBuilder, site: ArenaSite): void {
  const y = site.ground;
  const R = site.radius;
  const W = ARENA.wall;
  const out = R + W.thickness;
  const h = W.height;
  for (let q = 0; q < 4; q++) {
    const a0 = (q / 4) * TAU + GATE;
    const a1 = ((q + 1) / 4) * TAU - GATE;
    const ring = (profile: [number, number][], c: number): void =>
      g.meshSmooth(sweep(profile.map(([r, up]) => [r, y + up]), a0, a1, 40), IDENTITY, c, ALWAYS_COLOR);
    // (each face its own strip, so its normals stay its own and the edges stay crisp)
    // a stone footing, plaster over it, a timber rail under the eaves
    ring([[R - 0.14, 0.7], [R - 0.14, -0.2]], color('rock'));
    ring([[R, 0.7], [R - 0.14, 0.7]], color('stone'));
    ring([[R, h - 0.75], [R, 0.7]], color('limewash'));
    ring([[R - 0.06, h - 0.45], [R - 0.06, h - 0.75]], color('brown'));
    ring([[out, -0.2], [out, h - 0.45]], color('limewash'));
    // the coping: tiles falling to either side of a ridge
    ring([[R + W.thickness / 2, h + 0.35], [R - 0.2, h + 0.06], [R - 0.62, h - 0.28]], color('slateTile'));
    ring([[R - 0.62, h - 0.28], [R - 0.6, h - 0.42], [R - 0.06, h - 0.45]], color('brown'));
    ring([[out + 0.6, h - 0.28], [out + 0.2, h + 0.06], [R + W.thickness / 2, h + 0.35]], color('slateTile'));
    const mid = R + W.thickness / 2;
    ring([[mid + 0.16, h + 0.28], [mid + 0.14, h + 0.5], [mid - 0.14, h + 0.5], [mid - 0.16, h + 0.28]], color('charcoal'));
    // posts every few metres, and a length of silk on every other bay
    const bays = 9;
    for (let i = 0; i <= bays; i++) {
      const a = a0 + ((a1 - a0) * i) / bays;
      g.meshSmooth(rounded(0.34, h - 0.5, 0.2), onRing(a, R - 0.04, y + (h - 0.5) / 2), color('brown'), ALWAYS_COLOR);
    }
    for (let i = 1; i < bays; i += 2) {
      const a = a0 + ((a1 - a0) * (i + 0.5)) / bays;
      const east = Math.cos(a) > 0;
      g.meshSmooth(rounded(1.9, 2.5, 0.05), onRing(a, R - 0.1, y + 2.35), color(east ? 'red' : 'blue'), ALWAYS_COLOR);
      g.meshSmooth(rounded(1.98, 0.14, 0.09), onRing(a, R - 0.11, y + 3.62), color('cream'), ALWAYS_COLOR);
      g.meshSmooth(rounded(1.98, 0.1, 0.08), onRing(a, R - 0.11, y + 1.12), color('cream'), ALWAYS_COLOR);
    }
  }
}

/** A hipped roof with its corners turned up, `w` across and `d` deep at the eaves. */
export function roof(w: number, d: number, h: number, ridge: number): THREE.BufferGeometry {
  const pos: number[] = [];
  const index: number[] = [];
  const U = 12;
  const V = 6;
  const side = (ax: number, az: number, bx: number, bz: number, tx0: number, tx1: number, tz: number): void => {
    const base = pos.length / 3;
    for (let v = 0; v <= V; v++)
      for (let u = 0; u <= U; u++) {
        const s = u / U;
        const t = v / V;
        const ex = ax + (bx - ax) * s;
        const ez = az + (bz - az) * s;
        const rx = tx0 + (tx1 - tx0) * s;
        const lift = Math.min(0.5, 0.1 * d) * Math.abs(2 * s - 1) ** 3 * (1 - t) ** 2;
        pos.push(ex + (rx - ex) * t, h * t ** 1.35 + lift, ez + (tz - ez) * t);
      }
    for (let v = 0; v < V; v++)
      for (let u = 0; u < U; u++) {
        const a = base + v * (U + 1) + u;
        index.push(a, a + 1, a + U + 1, a + 1, a + U + 2, a + U + 1);
      }
  };
  const x = w / 2;
  const z = d / 2;
  const r = ridge / 2;
  side(-x, z, x, z, -r, r, 0);
  side(x, -z, -x, -z, r, -r, 0);
  side(x, z, x, -z, r, r, 0);
  side(-x, -z, -x, z, -r, -r, 0);
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
  g.setIndex(index);
  g.computeVertexNormals();
  return g;
}

/** The underside of such a roof, following its turned-up corners and facing down. */
export function soffit(w: number, d: number, ridge: number): THREE.BufferGeometry {
  const g = roof(w, d, 0.02, ridge);
  g.setIndex([...g.getIndex()!.array].reverse());
  g.computeVertexNormals();
  return g;
}

/** A gatehouse set into the wall: shut doors between timber columns under a tiled roof. Its front
 * stays behind the wall's line, where the colliders are. */
function gatehouse(g: GeometryBuilder, site: ArenaSite, a: number): void {
  const half = Math.sin(GATE) * site.radius + 0.35;
  const y = site.ground;
  const at = onRing(a, site.radius, y);
  const put = (geo: THREE.BufferGeometry, x: number, up: number, z: number, c: number): void =>
    g.meshSmooth(geo, new THREE.Matrix4().makeTranslation(x, up, z).premultiply(at), c, ALWAYS_COLOR);
  // local frame: x along the wall, +z towards the middle
  put(rounded(half * 2 + 0.4, 5.6, 1.4), 0, 2.7, -0.95, color('limewash'));
  put(rounded(half * 2 + 0.6, 0.7, 1.6), 0, 0.25, -0.9, color('rock'));
  for (const side of [-1, 1]) {
    put(rounded(1.75, 3.7, 0.12), side * 0.9, 1.95, -0.2, color('clayTile'));
    for (let row = 0; row < 4; row++)
      for (let col = 0; col < 3; col++)
        put(rounded(0.13, 0.13, 0.1), side * (0.42 + col * 0.48), 0.75 + row * 0.82, -0.12, color('yellow'));
    put(rounded(0.36, 5.5, 0.36), side * 2.05, 2.75, -0.24, color('brown'));
    put(rounded(0.36, 5.5, 0.36), side * (half - 0.1), 2.75, -0.24, color('brown'));
    // a lantern either side of the doors
    put(new THREE.SphereGeometry(0.34, 14, 10).scale(1, 1.15, 1), side * 2.9, 3.35, -0.1, LANTERN_BASE + color('orange') + 0.25);
    put(rounded(0.3, 0.1, 0.3), side * 2.9, 3.78, -0.1, color('charcoal'));
  }
  put(rounded(half * 2, 0.34, 0.4), 0, 4.0, -0.24, color('brown'));
  put(rounded(2.6, 0.85, 0.12), 0, 4.72, -0.16, color('charcoal'));
  put(rounded(2.2, 0.5, 0.1), 0, 4.72, -0.1, color('cream'));
  put(rounded(half * 2 + 0.5, 0.3, 1.5), 0, 5.4, -0.85, color('brown'));
  put(roof(half * 2 + 2.6, 4.4, 2.1, half * 1.3), 0, 5.45, -0.9, color('slateTile'));
  put(soffit(half * 2 + 2.6, 4.4, half * 1.3), 0, 5.42, -0.9, color('brown'));
  put(rounded(half * 1.3 + 0.5, 0.34, 0.34), 0, 7.6, -0.9, color('charcoal'));
}

/** The raised stage: tiers of dressed stone with a light edge, and a disc inlaid in the top. */
function stage(g: GeometryBuilder, site: ArenaSite): void {
  const m = new THREE.Matrix4();
  site.stage.forEach((b, tier) => {
    const w = b.max.x - b.min.x;
    const d = b.max.z - b.min.z;
    const h = b.max.y - b.min.y;
    g.meshSmooth(rounded(w, h, d), m.makeTranslation(0, b.min.y + h / 2, 0), color('rock'), ALWAYS_COLOR);
    const top = b.max.y + 0.006;
    const slab = (x0: number, z0: number, x1: number, z1: number, c: number, lift: number): void =>
      g.box({ x: x0, y: top - 0.05, z: z0 }, { x: x1, y: top + lift, z: z1 }, { py: c }, { py: ALWAYS_COLOR });
    const e = w / 2 - 0.1;
    slab(-e, -e, e, e, color('cream'), 0.002);
    slab(-e + 0.45, -e + 0.45, e - 0.45, e - 0.45, color('stone'), 0.006);
  });
  const top = site.stage.at(-1)!.max.y + 0.018;
  const disc = (r0: number, r1: number, c: number, lift: number): void =>
    g.meshSmooth(annulus(r0, r1, top + lift, 0, TAU, 72), IDENTITY, c, ALWAYS_COLOR);
  disc(6.1, 6.5, color('slateTile'), 0);
  disc(5.6, 5.8, color('slateTile'), 0);
  // a compass of eight petals under the middle cover
  for (let i = 0; i < 16; i++)
    g.meshSmooth(
      annulus(3.4, 5.3, top, (i / 16) * TAU + 0.03, ((i + 1) / 16) * TAU - 0.03, 6),
      IDENTITY,
      i % 2 ? color('cream') : color('teal'),
      ALWAYS_COLOR,
    );
}

/** A lantern post, inside its box up to the lantern. */
function post(g: GeometryBuilder, b: ArenaSite['posts'][number]): void {
  const x = (b.min.x + b.max.x) / 2;
  const z = (b.min.z + b.max.z) / 2;
  const m = new THREE.Matrix4();
  const put = (geo: THREE.BufferGeometry, y: number, c: number): void =>
    g.meshSmooth(geo, m.makeTranslation(x, y, z), c, ALWAYS_COLOR);
  const top = b.max.y;
  put(rounded(0.5, 1.6, 0.5), b.min.y + 0.8, color('stone'));
  put(rounded(0.24, top - b.min.y - 1.2, 0.24), (top + b.min.y) / 2, color('brown'));
  put(rounded(0.42, 0.62, 0.42), top - 0.5, LANTERN_BASE + color('orange') + 0.25);
  put(roof(1.05, 1.05, 0.5, 0.05), top - 0.2, color('slateTile'));
}

/** One block of cover: stone courses, each a little set back and rounded, the top one broken
 * off unevenly, with rubble and moss. All inside its box. */
function coverBlock(g: GeometryBuilder, box: ArenaSite['cover'][number], seed: number): void {
  const rng = new Rng(seed);
  const m = new THREE.Matrix4();
  const w = box.max.x - box.min.x;
  const d = box.max.z - box.min.z;
  const cx = (box.min.x + box.max.x) / 2;
  const cz = (box.min.z + box.max.z) / 2;
  const height = box.max.y - box.min.y;
  const courses = Math.max(2, Math.round(height / 0.6));
  const along = w >= d ? 'x' : 'z';
  const long = Math.max(w, d);
  const short = Math.min(w, d);
  for (let c = 0; c < courses; c++) {
    const h = height / courses;
    const y0 = box.min.y + c * h;
    // stones in this course: a row along the block's length, joints staggered course to course
    const n = Math.max(1, Math.round(long / 1.4));
    const last = c === courses - 1;
    const len = long / n;
    for (let s = 0; s < n; s++) {
      const off = -long / 2 + len * (s + 0.5) + (c % 2 ? len * 0.15 : -len * 0.15);
      const sl = len * 0.97;
      const sh = h * (last ? 0.72 + 0.24 * rng.next() : 0.97);
      const sd = short * (0.92 + 0.06 * rng.next());
      const geo = along === 'x' ? rounded(sl, sh, sd) : rounded(sd, sh, sl);
      const x = along === 'x' ? cx + THREE.MathUtils.clamp(off, -w / 2 + sl / 2, w / 2 - sl / 2) : cx;
      const z = along === 'z' ? cz + THREE.MathUtils.clamp(off, -d / 2 + sl / 2, d / 2 - sl / 2) : cz;
      g.meshSmooth(geo, m.makeTranslation(x, y0 + sh / 2, z), color((s + c) % 3 === 0 ? 'rock' : 'stone'), ALWAYS_COLOR);
      // moss on what faces up
      if (rng.next() < (last ? 0.6 : 0.12))
        g.meshSmooth(
          lumpGeometry(seed + s * 7 + c, 0.3),
          m.compose(
            new THREE.Vector3(x + (rng.next() - 0.5) * sl * 0.4, y0 + sh, z + (rng.next() - 0.5) * sd * 0.4),
            new THREE.Quaternion(),
            new THREE.Vector3(0.35 * Math.min(1, sl), 0.07, 0.25),
          ),
          color('forest'),
          ALWAYS_COLOR,
        );
    }
  }
}

/** The court, ready to draw. */
export function buildArena(site: ArenaSite): THREE.BufferGeometry {
  const g = new GeometryBuilder();
  paving(g, site.ground);
  wall(g, site);
  for (let q = 0; q < 4; q++) gatehouse(g, site, (q / 4) * TAU);
  stage(g, site);
  for (const b of site.posts) post(g, b);
  site.cover.forEach((b, i) => coverBlock(g, b, 1000 + i));
  return g.build();
}

/** Trees behind the wall, their crowns showing over it: cedars and bamboo with a few in blossom. */
export function arenaTrees(site: ArenaSite): Tree[] {
  const rng = new Rng(4409);
  const out: Tree[] = [];
  for (let i = 0; i < 64; i++) {
    const a = ((i + rng.next() * 0.7) / 64) * TAU;
    // clear of the gatehouses
    if (Math.abs(Math.sin(2 * a)) < Math.sin(2 * GATE) * 1.1) continue;
    const r = site.radius + 6 + rng.next() * 13;
    const roll = rng.next();
    const common = { x: Math.cos(a) * r, y: site.ground - 0.1, z: Math.sin(a) * r };
    if (roll < 0.22) out.push({ ...common, height: 8 + rng.next() * 2.5, crown: 3.1, color: color('pink'), kind: 'blossom' });
    else if (roll < 0.42) out.push({ ...common, height: 10 + rng.next() * 3, crown: 2.2, color: color('cedar'), kind: 'bamboo' });
    else out.push({ ...common, height: 10 + rng.next() * 5, crown: 3.2 + rng.next(), color: color('canopy') });
  }
  return out;
}
