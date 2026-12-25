// Country houses in both the wilderness chunk mesh and the village mesh.
// All details share the surface of the roof, door or wall they grow from.
import * as THREE from 'three';
import { color } from '@/content/palette';
import type { HouseStyle } from '@/content/templates';
import { NO_SURFACE, type GeometryBuilder } from '@/engine/render/geometry-builder';
import type { Vec3Like, ColliderData } from '@/engine/physics/world';
import type { Face } from '@/world/city/layout';
import { hashInts, unit } from '@/world/math/hash';
import { appendIvy, appendWindowBox } from './house-plants';

export interface House {
  /** District meshes build every house around local zero before moving it to its plot. */
  appearanceSeed?: number;
  x0: number;
  z0: number;
  x1: number;
  z1: number;
  base: number;
  /** Ground level at the foot of the plinth, when the caller builds one. */
  foot?: number;
  enterable?: boolean;
  height: number;
  front: Face;
  doorAt: number;
  style: HouseStyle;
  plaster: number;
  tile: number;
  doorColor: number;
  surfaces?: { walls: Readonly<Record<Face, number>>; roof: number; door: number };
  /** Arid desert climate: omits damp climbing ivy and flowering window boxes. */
  arid?: boolean;
  /** Flat mudbrick/adobe roof with parapet and vigas (desert v11 settlements). */
  flatRoof?: boolean;
}

export const DOOR_WIDTH = 1.6;
export const DOOR_HEIGHT = 2.4;
const CEILING_THICKNESS = 0.12;
const wood = color('brown'),
  beam = color('bark'),
  stone = color('stone'),
  glass = color('glass');
const faces: readonly Face[] = ['px', 'nx', 'pz', 'nz'];
const up = { x: 0, y: 1, z: 0 };
const v = (x: number, y: number, z: number): Vec3Like => ({ x, y, z });
const allFaces = (c: number) => ({ px: c, nx: c, py: c, ny: c, pz: c, nz: c });
/** 0..1 for a house and a salt: each house its own sag, ivy and so on, the same every build. */
const roll = (h: House, k: number): number => {
  if (h.appearanceSeed !== undefined) return unit(hashInts(h.appearanceSeed, k));
  const r = Math.sin(h.x0 * 12.9898 + h.z0 * 78.233 + k * 37.719) * 43758.5453;
  return r - Math.floor(r);
};

/** Orient a polygon towards its outside irrespective of the house's compass bearing. */
function panel(
  g: GeometryBuilder,
  points: Vec3Like[],
  out: Vec3Like,
  tint: number,
  surface: number,
  /** For window glass: which room shows behind it (see GeometryBuilder.pane). */
  pane?: number,
): void {
  const [a, b, c] = points as [Vec3Like, Vec3Like, Vec3Like];
  const ux = b.x - a.x,
    uy = b.y - a.y,
    uz = b.z - a.z,
    vx = c.x - a.x,
    vy = c.y - a.y,
    vz = c.z - a.z;
  let nx = uy * vz - uz * vy,
    ny = uz * vx - ux * vz,
    nz = ux * vy - uy * vx;
  if (nx * out.x + ny * out.y + nz * out.z < 0) {
    points.reverse();
    nx = -nx;
    ny = -ny;
    nz = -nz;
  }
  const len = Math.hypot(nx, ny, nz);
  if (!len) return;
  if (pane !== undefined) {
    g.pane(
      points[0]!,
      points[1]!,
      points[2]!,
      points[3]!,
      v(nx / len, ny / len, nz / len),
      tint,
      surface,
      pane,
    );
    return;
  }
  g.quad(
    points[0]!,
    points[1]!,
    points[2]!,
    points[3] ?? points[2]!,
    v(nx / len, ny / len, nz / len),
    tint,
    surface,
  );
}

/** Metres a roof tile covers along the eave, and each course covers up the slope. */
const TILE_WIDTH = 0.46;
const TILE_COURSE = 0.5;
/** Where a point lies on the roof, in tiles and courses. Keep the first within 30 of zero. */
type RoofPoint = (p: Vec3Like) => readonly [number, number];
/** The thickness of a course seen from below: the shaded butt of the tiles above it. */
const lipOf = (at: RoofPoint): RoofPoint => (p) => {
  const [u, course] = at(p);
  return [u, Math.round(course) - 0.04];
};

/** A panel of roof whose tiles lie where `at` says. */
function tiled(
  g: GeometryBuilder,
  points: [Vec3Like, Vec3Like, Vec3Like, Vec3Like] | [Vec3Like, Vec3Like, Vec3Like],
  out: Vec3Like,
  tint: number,
  surface: number,
  at: RoofPoint,
): void {
  const [a, b, c] = points;
  const n = new THREE.Vector3(b.x - a.x, b.y - a.y, b.z - a.z)
    .cross(new THREE.Vector3(c.x - a.x, c.y - a.y, c.z - a.z))
    .normalize();
  if (!n.lengthSq()) return;
  const p = points.length === 4 ? [...points] : [...points, points[2]];
  if (n.x * out.x + n.y * out.y + n.z * out.z < 0) {
    p.reverse();
    n.negate();
  }
  g.tiles(p[0]!, p[1]!, p[2]!, p[3]!, n, tint, surface, p.map(at));
}

type BoxSink = (min: Vec3Like, max: Vec3Like, data: ColliderData) => void;

const xFace = (f: Face) => f === 'px' || f === 'nx';
const normal = (f: Face) => v(f === 'px' ? 1 : f === 'nx' ? -1 : 0, 0, f === 'pz' ? 1 : f === 'nz' ? -1 : 0);
function wallPoint({ x0, x1, z0, z1, base }: House) {
  return (f: Face, u: number, y: number, offset: number) =>
    xFace(f)
      ? v(f === 'px' ? x1 + offset : x0 - offset, base + y, u)
      : v(u, base + y, f === 'pz' ? z1 + offset : z0 - offset);
}

/**
 * A country house: walls, facade, roof. The shell keeps flat joinery and
 * the same lit rooms while the detailed mesh is out of range or streaming.
 */
export function buildCountryHouse(g: GeometryBuilder, h: House, box: BoxSink, detail = true): void {
  const { x0, x1, z0, z1, base, height, surfaces } = h;
  const walls = surfaces?.walls;
  const eave = base + height;
  if (h.enterable) buildOpenShell(g, h, box);
  else {
    g.box(
      v(x0, base, z0),
      v(x1, eave, z1),
      { px: h.plaster, nx: h.plaster, pz: h.plaster, nz: h.plaster },
      walls,
    );
    box(v(x0, base, z0), v(x1, eave, z1), {});
  }
  addFacade(g, h, box, detail);
  addPorch(g, h, detail);
  if (detail) addIvy(g, h);
  if (h.flatRoof) addFlatRoof(g, h, box, detail);
  else addRoof(g, h, box, detail);
}

/** Flat adobe/mudbrick terrace roof with perimeter parapet, corner pilasters and timber vigas. */
function addFlatRoof(g: GeometryBuilder, h: House, box: BoxSink, detail: boolean): void {
  const { x0, x1, z0, z1, base, height, surfaces } = h;
  const eave = base + height;
  const roof = surfaces?.roof ?? NO_SURFACE;
  const parapetH = 0.56;
  const parapetT = 0.26;
  const overhang = 0.06;
  const wallTint = h.plaster;
  const capTint = h.tile;
  const surf = allFaces(roof);

  // Flat earthen roof terrace slab.
  g.box(v(x0 - overhang, eave - 0.1, z0 - overhang), v(x1 + overhang, eave + 0.12, z1 + overhang), allFaces(capTint), surf);
  // Four mudbrick parapet walls around the terrace edge.
  g.box(v(x0, eave + 0.12, z0), v(x1, eave + parapetH, z0 + parapetT), allFaces(wallTint), surf);
  g.box(v(x0, eave + 0.12, z1 - parapetT), v(x1, eave + parapetH, z1), allFaces(wallTint), surf);
  g.box(v(x0, eave + 0.12, z0 + parapetT), v(x0 + parapetT, eave + parapetH, z1 - parapetT), allFaces(wallTint), surf);
  g.box(v(x1 - parapetT, eave + 0.12, z0 + parapetT), v(x1, eave + parapetH, z1 - parapetT), allFaces(wallTint), surf);
  // Thin clay coping cap along the parapet crest.
  g.box(v(x0 - 0.03, eave + parapetH, z0 - 0.03), v(x1 + 0.03, eave + parapetH + 0.07, z0 + parapetT + 0.03), allFaces(capTint), surf);
  g.box(v(x0 - 0.03, eave + parapetH, z1 - parapetT - 0.03), v(x1 + 0.03, eave + parapetH + 0.07, z1 + 0.03), allFaces(capTint), surf);
  g.box(v(x0 - 0.03, eave + parapetH, z0 + parapetT), v(x0 + parapetT + 0.03, eave + parapetH + 0.07, z1 - parapetT), allFaces(capTint), surf);
  g.box(v(x1 - parapetT - 0.03, eave + parapetH, z0 + parapetT), v(x1 + 0.03, eave + parapetH + 0.07, z1 - parapetT), allFaces(capTint), surf);
  // Raised corner merlons/pilasters.
  for (const cx of [x0 + 0.18, x1 - 0.18]) {
    for (const cz of [z0 + 0.18, z1 - 0.18]) {
      g.box(v(cx - 0.2, eave + parapetH, cz - 0.2), v(cx + 0.2, eave + parapetH + 0.2, cz + 0.2), allFaces(wallTint), surf);
    }
  }
  if (detail) {
    // Protruding timber vigas (roof beams) under the front & back eaves.
    const count = Math.max(3, Math.floor((x1 - x0 - 0.8) / 1.15));
    for (let i = 0; i < count; i++) {
      const ux = x0 + 0.5 + ((x1 - x0 - 1.0) * i) / Math.max(1, count - 1);
      g.box(v(ux - 0.07, eave - 0.14, z0 - 0.28), v(ux + 0.07, eave - 0.01, z0 + 0.02), allFaces(beam), surf);
      g.box(v(ux - 0.07, eave - 0.14, z1 - 0.02), v(ux + 0.07, eave - 0.01, z1 + 0.28), allFaces(beam), surf);
    }
  }
  box(v(x0 - overhang, eave - 0.1, z0 - overhang), v(x1 + overhang, eave + parapetH + 0.08, z1 + overhang), {});
}

function buildOpenShell(g: GeometryBuilder, h: House, collide: BoxSink): void {
  const { x0, x1, z0, z1, base, height, front, doorAt } = h;
  const onFace = wallPoint(h);
  const thickness = 0.19;
  const piece = (f: Face, lo: number, hi: number, bottom: number) => {
    const a = onFace(f, lo, bottom, 0);
    const b = onFace(f, hi, height, -thickness);
    const min = v(Math.min(a.x, b.x), a.y, Math.min(a.z, b.z));
    const max = v(Math.max(a.x, b.x), b.y, Math.max(a.z, b.z));
    g.box(min, max, allFaces(h.plaster));
    collide(min, max, {});
  };
  for (const f of faces) {
    const [lo, hi] = xFace(f) ? [z0, z1] : [x0 + thickness, x1 - thickness];
    if (f !== front) piece(f, lo, hi, 0);
    else {
      const left = doorAt - DOOR_WIDTH / 2;
      const right = doorAt + DOOR_WIDTH / 2;
      piece(f, lo, left, 0);
      piece(f, right, hi, 0);
      piece(f, left, right, DOOR_HEIGHT);
    }
  }
  const eave = base + height;
  g.box(
    v(x0 + thickness, eave - CEILING_THICKNESS, z0 + thickness),
    v(x1 - thickness, eave, z1 - thickness),
    allFaces(wood),
  );
}

/** Ivy climbs one front corner of some cottages and shares the wall's appearance. */
function addIvy(g: GeometryBuilder, h: House): void {
  if (h.arid || h.style === 'barn' || roll(h, 1) > (h.style === 'cottage' ? 0.7 : 0.4)) return;
  const { front, height } = h;
  const onFace = wallPoint(h);
  const [lo, hi] = xFace(front) ? [h.z0, h.z1] : [h.x0, h.x1];
  const corner = roll(h, 2) < 0.5 ? lo : hi;
  const reach = height * (0.55 + 0.35 * roll(h, 3));
  const surface = h.surfaces?.walls[front] ?? NO_SURFACE;
  appendIvy(
    g,
    (u, y, depth) => onFace(front, u, y, depth),
    corner,
    corner === lo ? 1 : -1,
    reach,
    h.foot === undefined ? undefined : h.foot - h.base,
    surface,
    (salt) => roll(h, salt),
    roll(h, 6) < 0.6,
  );
}

function* windowBays(h: House, f: Face, lo: number, hi: number) {
  const bays = Math.max(f === h.front ? 2 : 1, Math.min(3, Math.floor((hi - lo) / 3.6)));
  const winHalf = Math.min(0.88, (hi - lo) * 0.096);
  for (let i = 0; i < bays; i++) {
    const u = lo + ((hi - lo) * (i + 0.5)) / bays;
    if (f === h.front && Math.abs(u - h.doorAt) < winHalf + 0.92) continue;
    yield { i, u, winHalf };
  }
}

function addFacade(g: GeometryBuilder, h: House, box: BoxSink, detail: boolean): void {
  const { x0, x1, z0, z1, height, front, surfaces } = h;
  const walls = surfaces?.walls,
    door = surfaces?.door ?? NO_SURFACE;
  const onFace = wallPoint(h);
  for (const f of faces) {
    const sid = walls?.[f] ?? NO_SURFACE,
      n = normal(f);
    const [lo, hi] = xFace(f) ? [z0, z1] : [x0, x1];
    const rect = (
      u0: number,
      u1: number,
      y0: number,
      y1: number,
      o: number,
      tint: number,
      s = sid,
      pane?: number,
    ) =>
      panel(
        g,
        [onFace(f, u0, y0, o), onFace(f, u1, y0, o), onFace(f, u1, y1, o), onFace(f, u0, y1, o)],
        n,
        tint,
        s,
        pane,
      );
    const room = (k: number) => Math.floor(roll(h, 200 + faces.indexOf(f) * 10 + k) * 16);
    const windowTop = Math.min(2.6, height - 0.38);
    if (!detail) {
      rect(lo, hi, height - 0.24, height, 0.06, wood);
      for (const post of [lo + 0.15, hi - 0.15])
        rect(post - 0.09, post + 0.09, 0, height - 0.24, 0.075, wood);
      for (const { i, u, winHalf } of windowBays(h, f, lo, hi)) {
        rect(u - winHalf - 0.12, u + winHalf + 0.12, 1.08, windowTop, 0.015, wood);
        rect(u - winHalf, u + winHalf, 1.22, windowTop - 0.13, 0.025, glass, sid, room(i));
        if (h.style === 'cottage' && f === front && !h.arid)
          appendWindowBox(
            null,
            (x, y, d) => onFace(f, x, y, d),
            u,
            winHalf,
            sid,
            () => 0,
            box,
          );
      }
      if (f === front && !h.enterable) {
        const u = h.doorAt;
        rect(u - 0.95, u + 0.95, 0, DOOR_HEIGHT + 0.17, 0.02, wood);
        rect(u - 0.8, u + 0.8, 0, DOOR_HEIGHT, 0.035, h.doorColor, door);
        rect(u - 0.52, u + 0.52, 1.47, 2.11, 0.05, glass, door, room(9));
      }
      continue;
    }
    // A piece that stands proud of the wall by `o`: its face and its four edges back to the
    // wall, so it throws a shadow and shows its thickness from the side.
    const slab = (u0: number, u1: number, y0: number, y1: number, o: number, tint: number, s = sid) => {
      rect(u0, u1, y0, y1, o, tint, s);
      const [a, b] = [onFace(f, u0, y0, 0), onFace(f, u1, y0, 0)];
      const side = v(a.x - b.x, 0, a.z - b.z);
      const edge = (p: Vec3Like, q: Vec3Like, r: Vec3Like, t: Vec3Like, out: Vec3Like) =>
        panel(g, [p, q, r, t], out, tint, s);
      edge(onFace(f, u0, y1, 0), onFace(f, u1, y1, 0), onFace(f, u1, y1, o), onFace(f, u0, y1, o), up);
      edge(
        onFace(f, u0, y0, 0),
        onFace(f, u1, y0, 0),
        onFace(f, u1, y0, o),
        onFace(f, u0, y0, o),
        v(0, -1, 0),
      );
      edge(onFace(f, u0, y0, 0), onFace(f, u0, y1, 0), onFace(f, u0, y1, o), onFace(f, u0, y0, o), side);
      edge(
        onFace(f, u1, y0, 0),
        onFace(f, u1, y1, 0),
        onFace(f, u1, y1, o),
        onFace(f, u1, y0, o),
        v(-side.x, 0, -side.z),
      );
    };
    // Break the footing and sill beam at the doorway so they never cover the bottom of the door.
    const baseTrim = (y0: number, y1: number, depth: number, tint: number) => {
      if (f === front) {
        slab(lo, h.doorAt - DOOR_WIDTH / 2, y0, y1, depth, tint);
        slab(h.doorAt + DOOR_WIDTH / 2, hi, y0, y1, depth, tint);
      } else slab(lo, hi, y0, y1, depth, tint);
    };
    // A shallow stone course with a bevel that catches the light.
    // Stop at the jambs so the farm's hinged door can still swing freely.
    const course = (left: number, right: number) => {
      const count = Math.max(1, Math.round((right - left) / 1.05));
      const width = (right - left) / count;
      for (let i = 0; i < count; i++) {
        const a = left + width * i,
          b = a + width;
        const depth = 0.105;
        const top = 0.39 + 0.035 * roll(h, 420 + i);
        const tint = (i + faces.indexOf(f)) % 4 === 1 ? color('sand') : stone;
        rect(a + 0.016, b - 0.016, 0, top, depth, tint);
        panel(
          g,
          [
            onFace(f, a + 0.016, top, depth),
            onFace(f, b - 0.016, top, depth),
            onFace(f, b - 0.016, 0.48, 0.097),
            onFace(f, a + 0.016, 0.48, 0.097),
          ],
          up,
          tint,
          sid,
        );
      }
    };
    baseTrim(0, 0.48, 0.097, color('charcoal'));
    if (f === front) {
      course(lo, h.doorAt - DOOR_WIDTH / 2);
      course(h.doorAt + DOOR_WIDTH / 2, hi);
    } else course(lo, hi);
    baseTrim(0.48, 0.63, 0.06, wood);
    slab(lo, hi, height - 0.24, height, 0.06, wood);
    for (const u of [lo + 0.15, hi - 0.15]) slab(u - 0.09, u + 0.09, 0.63, height - 0.24, 0.075, wood);
    // Brackets seat the lintel on the posts. Only the corner bays are
    // braced, leaving the window glass and climbing plants in front.
    const diagonal = (from: number, to: number, foot: number, head: number, breadth: number) =>
      panel(
        g,
        [
          onFace(f, from - breadth, foot, 0.04),
          onFace(f, from + breadth, foot, 0.04),
          onFace(f, to + breadth, head, 0.04),
          onFace(f, to - breadth, head, 0.04),
        ],
        n,
        wood,
        sid,
      );
    for (const dir of [-1, 1]) {
      const post = dir === 1 ? lo + 0.15 : hi - 0.15;
      slab(post - 0.145, post + 0.145, 0.48, 0.85, 0.125, stone);
      rect(post - 0.145, post + 0.145, 0.76, 0.85, 0.135, color('stone'));
      const reach = Math.min(0.86, (hi - lo) * 0.102);
      diagonal(post, post + dir * reach, height - 0.24 - reach, height - 0.22, 0.09);
    }
    if (h.style === 'barn') {
      baseTrim(0.57, 1.0, 0.023, wood);
      // The long barn braces stop before the first window jamb.
      const bays = [...windowBays(h, f, lo, hi)];
      for (const side of [-1, 1]) {
        const foot = side > 0 ? lo + 0.18 : hi - 0.18;
        const bay = side > 0 ? bays[0] : bays.at(-1);
        const span = bay ? Math.abs(bay.u - foot) - bay.winHalf - 0.22 : (hi - lo) * 0.21;
        if (span > 0.38) diagonal(foot + side * Math.min(1.65, span), foot, 1, height - 0.22, 0.08);
      }
    }
    // Shutters, inset blue-grey panes, a single crossbar and a deep sill.
    for (const { i, u, winHalf } of windowBays(h, f, lo, hi)) {
      const y = windowTop;
      // a frame standing out round the glass, which lies back in it; glazing bars over the
      // glass, and a sill deep enough to throw its shadow down the wall
      slab(u - winHalf - 0.12, u - winHalf, 1.08, y, 0.11, wood);
      slab(u + winHalf, u + winHalf + 0.12, 1.08, y, 0.11, wood);
      slab(u - winHalf, u + winHalf, y - 0.13, y, 0.11, wood);
      slab(u - winHalf, u + winHalf, 1.08, 1.22, 0.11, wood);
      rect(u - winHalf, u + winHalf, 1.22, y - 0.13, 0.025, glass, sid, room(i));
      rect(u - 0.045, u + 0.045, 1.22, y - 0.13, 0.05, wood);
      rect(u - winHalf, u + winHalf, y - 0.55, y - 0.48, 0.05, wood);
      slab(u - winHalf - 0.18, u + winHalf + 0.18, 1.03, 1.16, 0.19, wood);
      // A warm inner rail and a projecting drip cap catch the light.
      rect(u - winHalf, u + winHalf, 1.21, 1.27, 0.09, beam);
      slab(u - winHalf - 0.19, u + winHalf + 0.19, y, y + 0.085, 0.16, wood);
      if (h.style === 'shop' || (winHalf > 0.65 && roll(h, 32) < 0.5)) {
        for (const sign of [-1, 1]) {
          const bar = u + sign * winHalf * 0.54;
          rect(bar - 0.026, bar + 0.026, 1.22, y - 0.13, 0.055, wood);
        }
      }
      if (f === front && h.style !== 'barn') {
        // Slim leaded diamonds in the transom. The glass keeps one room id.
        const dy = y - 0.305;
        for (const sign of [-1, 1]) {
          const mid = u + sign * winHalf * 0.5;
          const diamond = (size: number, depth: number, tint: number) => {
            const p = (x: number, z: number) => onFace(f, mid + x * size, dy + z * size, depth);
            panel(g, [p(0, 1), p(1, 0), p(0, -1), p(-1, 0)], n, tint, sid);
          };
          diamond(0.157, 0.064, wood);
          diamond(0.105, 0.071, h.style === 'shop' ? color('yellow') : color('sky'));
        }
      }
      if (h.style === 'cottage') {
        // Leave space for corner posts and keep both leaves clear of the door.
        for (const side of [-1, 1]) {
          const shutter = u + side * (winHalf + 0.36);
          if (shutter < lo + 0.44 || shutter > hi - 0.44) continue;
          if (f === front && Math.abs(shutter - h.doorAt) < 1.17) continue;
          const tint = roll(h, 31) < 0.6 || h.doorColor === wood ? color('teal') : h.doorColor;
          slab(shutter - 0.2, shutter + 0.2, 1.22, y - 0.1, 0.06, tint);
          if (f === front) {
            for (let row = 0; row < 5; row++) {
              const at = 1.55 + row * 0.123;
              rect(shutter - 0.152, shutter + 0.152, at, at + 0.031, 0.071, wood);
            }
            for (const at of [1.38, y - 0.34]) {
              const end = shutter - side * 0.148;
              rect(end - 0.044, end + 0.044, at - 0.034, at + 0.108, 0.083, color('charcoal'));
            }
          }
          for (const rail of [1.38, y - 0.34])
            rect(shutter - 0.2, shutter + 0.2, rail, rail + 0.075, 0.074, wood);
        }
        if (f === front && !h.arid) {
          appendWindowBox(
            g,
            (x, y, depth) => onFace(f, x, y, depth),
            u,
            winHalf,
            sid,
            (salt) => roll(h, 300 + i * 97 + salt),
            box,
          );
        }
      }
    }
    if (f !== front) continue;
    const u = h.doorAt;
    // the door hangs back in a frame that stands out round it
    slab(u - 0.95, u - 0.8, 0, DOOR_HEIGHT + 0.17, 0.13, wood);
    slab(u + 0.8, u + 0.95, 0, DOOR_HEIGHT + 0.17, 0.13, wood);
    slab(u - 0.8, u + 0.8, DOOR_HEIGHT, DOOR_HEIGHT + 0.17, 0.13, wood);
    // Pegged, stepped stone thresholds and carved jambs stop at the clear opening.
    for (const sign of [-1, 1]) {
      const edge = u + sign * 0.925;
      slab(edge - 0.121, edge + 0.121, 0.035, 0.36, 0.187, stone);
      slab(edge - 0.124, edge + 0.124, 0.36, 0.438, 0.205, color('stone'));
      rect(edge - 0.025, edge + 0.025, 0.438, 2.25, 0.145, beam);
      rect(edge - 0.034, edge + 0.034, 2.25, 2.337, 0.151, color('yellow'));
    }
    if (!h.enterable) {
      rect(u - 0.8, u + 0.8, 0, DOOR_HEIGHT, 0.035, h.doorColor, door);
      rect(u - 0.52, u + 0.52, 1.47, 2.11, 0.05, glass, door, room(9));
      rect(u - 0.035, u + 0.035, 1.47, 2.11, 0.065, wood, door);
      const handle = u + (h.style === 'barn' ? 0.09 : 0.54);
      rect(handle, handle + 0.11, 0.97, 1.16, 0.07, wood, door);
      for (const offset of [-0.31, 0, 0.31])
        rect(u + offset - 0.012, u + offset + 0.012, 0.15, 1.27, 0.048, wood, door);
      for (const y of [0.07, 1.27, 2.12]) rect(u - 0.77, u + 0.77, y, y + 0.105, 0.059, wood, door);
      rect(handle + 0.02, handle + 0.09, 1.05, 1.12, 0.08, color('yellow'), door);
      if (h.style === 'barn') {
        // Cross-brace the paired leaves below the glazing. Working farm doors
        // are animated separately and never receive a static leaf here.
        rect(u - 0.045, u + 0.045, 0, 2.35, 0.072, wood, door);
        for (const s of [-1, 1]) {
          const plank = (x: number, y: number) => onFace(f, u + s * x, y, 0.063);
          panel(
            g,
            [plank(0.04, 0.17), plank(0.15, 0.17), plank(0.76, 1.17), plank(0.76, 1.35)],
            n,
            color('brown'),
            door,
          );
          for (const y of [0.11, 1.3, 2.15]) {
            const x = u + s * 0.64;
            rect(x - 0.145, x + 0.145, y, y + 0.065, 0.08, color('charcoal'), door);
          }
        }
      }
    }
    if (h.style === 'barn' && height > 3.65) {
      // A dark, inset hayloft vent with overlapping timber louvres.
      const y = height - 0.43;
      slab(u - 0.82, u + 0.82, 3.04, y, 0.09, wood);
      rect(u - 0.7, u + 0.7, 3.13, y - 0.08, 0.105, color('charcoal'));
      for (let s = 3.18; s < y - 0.1; s += 0.155)
        panel(
          g,
          [
            onFace(f, u - 0.7, s, 0.19),
            onFace(f, u + 0.7, s, 0.19),
            onFace(f, u + 0.7, s + 0.09, 0.11),
            onFace(f, u - 0.7, s + 0.09, 0.11),
          ],
          up,
          color('brown'),
          sid,
        );
    }
  }
}

// The front roof and its supports are in wall coordinates. Use the same
// profile for the distant shell, where the eaves frame the street lanterns.
function addPorch(g: GeometryBuilder, h: House, detail: boolean): void {
  const f = h.front,
    n = normal(f),
    onFace = wallPoint(h);
  const sid = h.surfaces?.walls[f] ?? NO_SURFACE;
  const [lo, hi] = xFace(f) ? [h.z0, h.z1] : [h.x0, h.x1];
  const shop = h.style === 'shop',
    cottage = h.style === 'cottage';
  const aw = Math.min(shop ? 2.8 : 1.67, (hi - lo) / 2 - 0.18);
  const mid = Math.max(lo + aw, Math.min(hi - aw, h.doorAt));
  const depth = shop ? 1.32 : cottage ? 1.48 : 0.88;
  const farY = 2.72;
  const pitch = cottage ? 0.47 + 0.18 * roll(h, 41) : 0;
  const fall = cottage ? 0.11 : 0.29;
  const p = (x: number, y: number, d: number) => onFace(f, mid + x, y, d);
  const side = (s: number) => (xFace(f) ? v(0, 0, s) : v(s, 0, 0));
  const down = v(0, -1, 0);
  const face = (points: Vec3Like[], out: Vec3Like, c = wood) => panel(g, points, out, c, sid);
  const slope = (x: number, d: number, dy = 0) =>
    p(x, farY + fall * (1 - d / depth) + pitch * (1 - Math.abs(x) / aw) + dy, d);
  for (const s of [-1, 1]) {
    const x = s * aw;
    tiled(g, [slope(0, 0), slope(x, 0), slope(x, depth), slope(0, depth)], up, h.tile, sid, (q) => {
      const from = wallPoint(h)(f, 0, 0, 0);
      const out = xFace(f) ? Math.abs(q.x - from.x) : Math.abs(q.z - from.z);
      const off = Math.abs((xFace(f) ? q.z : q.x) - mid);
      // The cottage's little gable sheds to both sides, the other hoods straight out.
      return cottage
        ? [out / TILE_WIDTH + s * 8, ((aw - off) / TILE_COURSE) * 1.06]
        : [(s * off) / TILE_WIDTH, (depth - out) / TILE_COURSE];
    });
    face([slope(0, depth), slope(x, depth), slope(x, depth, -0.135), slope(0, depth, -0.135)], n);
    if (cottage) {
      face(
        [slope(0, depth - 0.09, -0.12), slope(x, depth - 0.09, -0.12), p(0, farY - 0.12, depth - 0.09)],
        n,
        h.plaster,
      );
    }
    if (!detail) continue;
    face([slope(x, 0), slope(x, depth), slope(x, depth, -0.135), slope(x, 0, -0.135)], side(s));
    face([slope(0, 0, -0.135), slope(x, 0, -0.135), slope(x, depth, -0.135), slope(0, depth, -0.135)], down);
    // A stripe of light wood follows the rake above the tie beam.
    face(
      [
        slope(0, depth + 0.012, -0.025),
        slope(x, depth + 0.012, -0.025),
        slope(x, depth + 0.012, -0.067),
        slope(0, depth + 0.012, -0.067),
      ],
      n,
      color('brown'),
    );
    if (cottage) {
      face(
        [
          p(0, farY - 0.1, depth - 0.06),
          p(0, farY + 0.035, depth - 0.06),
          p(x * 0.42, farY + pitch * 0.57 - 0.11, depth - 0.06),
          p(x * 0.52, farY + pitch * 0.47 - 0.11, depth - 0.06),
        ],
        n,
      );
    }
    // Two boxed knee braces anchored on the jambs, clear of both windows.
    const jamb = h.doorAt - mid + s * 0.88,
      end = shop ? 0.49 : depth - 0.23;
    const q = (k: number, d: number, low = 0) => p(jamb + k * 0.065, 2.12 + (0.44 * d) / end - low, d);
    for (const k of [-1, 1]) face([q(k, 0), q(k, end), q(k, end, 0.13), q(k, 0, 0.13)], side(k));
    for (const low of [0, 0.13])
      face([q(-1, 0, low), q(1, 0, low), q(1, end, low), q(-1, end, low)], low ? down : up);
  }
  const timber = (left: number, right: number, bottom: number, top: number, near: number, far: number) => {
    const a = p(left, bottom, near),
      b = p(right, top, far);
    g.box(
      v(Math.min(a.x, b.x), a.y, Math.min(a.z, b.z)),
      v(Math.max(a.x, b.x), b.y, Math.max(a.z, b.z)),
      allFaces(wood),
      allFaces(sid),
    );
  };
  if (detail) {
    const d = shop ? 0.5 : depth - 0.2;
    timber(-aw + 0.11, aw - 0.11, 2.5, shop ? 2.8 : 2.66, d - 0.13, d + (shop ? 0.01 : 0.14));
    if (cottage) timber(-0.069, 0.069, 2.58, farY + pitch - 0.09, depth - 0.14, depth - 0.044);
    // Seat both street lantern hooks against wood, even at the pitched entrance.
    if (cottage) timber(-1.43, 1.43, 2.745, 2.82, 0.79, 0.93);
    if (shop) timber(-aw + 0.05, aw - 0.05, 2.7, 2.79, 0.79, 0.93);
  }
  if (shop) {
    const cloth = roll(h, 40) < 0.5 ? color('teal') : color('red');
    const border = color('cream');
    if (detail) {
      // A projecting merchant's sign under the outer eave, painted on both sides.
      const u = roll(h, 42) < 0.5 ? -aw + 0.21 : aw - 0.21;
      timber(u - 0.057, u + 0.057, 2.48, 2.59, 0.02, 1.27);
      for (const d of [0.49, 1.08]) timber(u - 0.027, u + 0.027, 2.22, 2.48, d - 0.024, d + 0.024);
      timber(u - 0.066, u + 0.066, 1.62, 2.27, 0.32, 1.25);
      for (const s of [-1, 1]) {
        const mark = (d: number, y: number, o: number) => p(u + s * o, y, d);
        face(
          [mark(0.37, 1.68, 0.071), mark(1.2, 1.68, 0.071), mark(1.2, 2.21, 0.071), mark(0.37, 2.21, 0.071)],
          side(s),
          cloth,
        );
        for (const [r, o, c] of [
          [0.23, 0.077, border],
          [0.14, 0.083, color('orange')],
        ] as const) {
          face(
            [
              mark(0.785 - r, 1.945, o),
              mark(0.785, 1.945 - r, o),
              mark(0.785 + r, 1.945, o),
              mark(0.785, 1.945 + r, o),
            ],
            side(s),
            c,
          );
        }
      }
    }
    for (let k = 0; k < 3; k++) {
      const x = mid + (k - 1) * ((2 * aw) / 3);
      const half = aw / 3 - 0.055;
      const hem = farY - (k === 1 ? 0.71 : 0.61);
      const at = (du: number, y: number, offset = 0) =>
        onFace(f, x + du, y, 0.56 - Math.abs(du) * 0.035 + offset);
      const dip = 0.075;
      if (!detail) {
        face([at(-half, hem), at(half, hem), at(half, farY - 0.09), at(-half, farY - 0.09)], n, cloth);
        continue;
      }
      for (const sign of [-1, 1]) {
        const end = sign * half;
        panel(g, [at(0, hem - dip), at(end, hem), at(end, farY - 0.09), at(0, farY - 0.09)], n, cloth, sid);
        panel(
          g,
          [
            at(0, hem - dip + 0.05, 0.01),
            at(end, hem + 0.05, 0.01),
            at(end, hem + 0.09, 0.01),
            at(0, hem - dip + 0.09, 0.01),
          ],
          n,
          border,
          sid,
        );
      }
      const y = (hem + farY - 0.08) / 2;
      const badge = (r: number, depth: number, c: number) =>
        panel(g, [at(-r, y, depth), at(0, y + r, depth), at(r, y, depth), at(0, y - r, depth)], n, c, sid);
      badge(k === 1 ? 0.22 : 0.14, 0.015, border);
      badge(k === 1 ? 0.145 : 0.075, 0.025, cloth);
    }
  }
}

function addRoof(g: GeometryBuilder, h: House, box: BoxSink, detail: boolean): void {
  const { x0, x1, z0, z1, front, base, height, surfaces } = h;
  const walls = surfaces?.walls,
    roof = surfaces?.roof ?? NO_SURFACE;
  const onFace = wallPoint(h),
    cx = (x0 + x1) / 2,
    cz = (z0 + z1) / 2,
    eave = base + height;
  // Long, overhanging ridge. The barn has clipped (half-hipped) ends, the shop a full hip.
  const ridgeX = h.style === 'barn' ? xFace(front) : !xFace(front);
  const axis = (u: number, y: number, t: number) => (ridgeX ? v(cx + u, y, cz + t) : v(cx + t, y, cz + u));
  const along = (ridgeX ? x1 - x0 : z1 - z0) / 2,
    across = (ridgeX ? z1 - z0 : x1 - x0) / 2;
  const lip = 0.66,
    run = across + lip,
    end = along + lip;
  const cut =
    Math.min(along * 0.48, across * 0.74) * (h.style === 'shop' ? 1 : h.style === 'barn' ? 0.62 : 0);
  const ridge = end - cut,
    rise = Math.min(4.5, across * (h.style === 'barn' ? 0.88 : 0.65));
  const top = eave + rise,
    edge = eave - (lip * rise) / across + 0.14;
  // no roof is ruled straight: the ridge sags a little toward its middle (an old barn's most),
  // and the eaves waver; the ends, where hips and gables meet it, stay true
  const sag = (h.style === 'barn' ? 0.1 : 0.05) + 0.07 * roll(h, 4);
  const settle = (p: Vec3Like, t: number, s: number): Vec3Like => ({
    x: p.x,
    y:
      p.y -
      sag * Math.sin(Math.PI * t) * (0.25 + 0.75 * s) +
      (1 - s) * 0.025 * Math.sin(t * 9 + roll(h, 5) * 6) * Math.sin(Math.PI * t),
    z: p.z,
  });
  const lerp3 = (a: Vec3Like, b: Vec3Like, t: number): Vec3Like => ({
    x: a.x + (b.x - a.x) * t,
    y: a.y + (b.y - a.y) * t,
    z: a.z + (b.z - a.z) * t,
  });
  // Whole courses from eave to ridge, so the stepped rows below and the painted tiles agree.
  const courses = Math.max(5, Math.round(Math.hypot(run, top - edge) / TILE_COURSE));
  const alongOf = (p: Vec3Like) => (ridgeX ? p.x - cx : p.z - cz);
  const acrossOf = (p: Vec3Like) => (ridgeX ? p.z - cz : p.x - cx);
  const pitch: RoofPoint = (p) => [alongOf(p) / TILE_WIDTH, (1 - Math.abs(acrossOf(p)) / run) * courses];
  const hipped: RoofPoint = (p) => [
    acrossOf(p) / TILE_WIDTH + 6,
    ((end - Math.abs(alongOf(p))) / Math.max(cut, 0.01)) * courses,
  ];
  const SAG_ALONG = detail ? 6 : 3,
    SAG_UP = detail ? 2 : 1;
  for (const side of [-1, 1]) {
    const edgeA = axis(-end, edge, side * run),
      edgeB = axis(end, edge, side * run);
    const peakA = axis(-ridge, top, 0),
      peakB = axis(ridge, top, 0);
    const at = (t: number, s: number): Vec3Like =>
      settle(lerp3(lerp3(edgeA, edgeB, t), lerp3(peakA, peakB, t), s), t, s);
    for (let i = 0; i < SAG_ALONG; i++)
      for (let j = 0; j < SAG_UP; j++) {
        const [t0, t1, s0, s1] = [i / SAG_ALONG, (i + 1) / SAG_ALONG, j / SAG_UP, (j + 1) / SAG_UP];
        tiled(g, [at(t0, s0), at(t1, s0), at(t1, s1), at(t0, s1)], up, h.tile, roof, pitch);
      }
    const innerA = axis(-along, eave, side * across),
      innerB = axis(along, eave, side * across);
    if (detail) {
      const bottomA = axis(-end, edge - 0.18, side * run),
        bottomB = axis(end, edge - 0.18, side * run);
      panel(g, [bottomA, bottomB, innerB, innerA], v(0, -1, 0), wood, roof);
      const outside = ridgeX ? v(0, 0, side) : v(side, 0, 0);
      // Each overlapping tile course follows the same sag as the roof, rather than
      // crossing it on a straight line. The underlip catches the evening shadow.
      const rows = courses;
      for (let j = 1; j < rows; j++) {
        const z = j / rows;
        for (let i = 0; i < SAG_ALONG; i++) {
          const edgeAt = (k: number, dy: number) => {
            const p = at(k / SAG_ALONG, z);
            return v(p.x, p.y + dy, p.z);
          };
          const a = edgeAt(i, 0.047),
            b = edgeAt(i + 1, 0.047);
          tiled(g, [edgeAt(i, -0.014), edgeAt(i + 1, -0.014), b, a], outside, h.tile, roof, lipOf(pitch));
          tiled(
            g,
            [a, b, at((i + 1) / SAG_ALONG, z + 0.058), at(i / SAG_ALONG, z + 0.058)],
            up,
            h.tile,
            roof,
            pitch,
          );
        }
      }
      // Follow the roof mesh exactly, including the uneven lower row.
      for (let i = 0; i < SAG_ALONG; i++) {
        const a = i / SAG_ALONG,
          b = (i + 1) / SAG_ALONG;
        panel(
          g,
          [lerp3(bottomA, bottomB, a), lerp3(bottomA, bottomB, b), at(b, 0), at(a, 0)],
          outside,
          wood,
          roof,
        );
      }
      // Exposed rafter ends under the eaves. Keep the upper edge buried in the pitch.
      const count = Math.floor((end * 2) / 0.86);
      for (let i = 0; i < count; i++) {
        const u = (((i + 0.5) * 2) / count - 1) * end;
        const p = (x: number, y: number, inset: number) => axis(u + x, edge + y, side * (run - inset));
        panel(
          g,
          [p(-0.07, -0.26, 0.03), p(0.07, -0.26, 0.03), p(0.07, -0.11, 0.03), p(-0.07, -0.11, 0.03)],
          outside,
          color('brown'),
          roof,
        );
        panel(
          g,
          [p(-0.07, -0.26, 0.03), p(0.07, -0.26, 0.03), p(0.07, 0, lip), p(-0.07, 0, lip)],
          v(0, -1, 0),
          wood,
          roof,
        );
      }
    }
    const endFace: Face = ridgeX ? (side > 0 ? 'px' : 'nx') : side > 0 ? 'pz' : 'nz';
    const sid = walls?.[endFace] ?? NO_SURFACE,
      endNormal = normal(endFace);
    const peak = axis(side * ridge, top, 0);
    const l = axis(side * end, edge, -run),
      r = axis(side * end, edge, run);
    if (cut > 0) {
      tiled(g, [l, r, peak], endNormal, h.tile, roof, hipped);
      // Close the short ends too. The soffit shares its corners with the
      // long sides so the roof cannot appear to float above the end wall.
      const left = axis(side * end, edge - 0.18, -run);
      const right = axis(side * end, edge - 0.18, run);
      panel(g, [left, right, r, l], endNormal, wood, roof);
      if (detail) {
        panel(
          g,
          [left, right, axis(side * along, eave, across), axis(side * along, eave, -across)],
          v(0, -1, 0),
          wood,
          roof,
        );
        // Continue the stepped courses around the hip.
        const hip = (u: number, t: number, lift = 0) => {
          const a = lerp3(lerp3(l, r, u), peak, t);
          return v(a.x, a.y + lift, a.z);
        };
        const rows = courses;
        for (let j = 1; j < rows; j++) {
          const t = j / rows;
          const a = hip(0, t, 0.047),
            b = hip(1, t, 0.047);
          tiled(g, [hip(0, t), hip(1, t), b, a], endNormal, h.tile, roof, lipOf(hipped));
          tiled(g, [a, b, hip(1, t + 0.058), hip(0, t + 0.058)], up, h.tile, roof, hipped);
        }
        const tailCount = Math.round((2 * run) / 0.86);
        for (let i = 0; i < tailCount; i++) {
          const t = run * ((2 * i + 1) / tailCount - 1);
          const tail = (offset: number, dy: number) => axis(side * (end - 0.02), edge + dy, t + offset);
          panel(
            g,
            [tail(-0.07, -0.26), tail(0.07, -0.26), tail(0.07, -0.12), tail(-0.07, -0.12)],
            endNormal,
            color('brown'),
            roof,
          );
        }
        // The hip seam overlaps both pitches, like a folded row of tiles.
        for (const corner of [l, r]) {
          const crest = v(corner.x, edge + 0.105, corner.z);
          const apex = v(peak.x, top + 0.105, peak.z);
          const sign = corner === l ? -1 : 1;
          // One row of cap tiles climbs the hip, laid end to end.
          const seam: RoofPoint = (p) => [side * 14 + sign * 3, ((p.y - edge) / (top - edge)) * courses + 0.4];
          const lower = axis(side * end, edge, sign * (run - 0.13));
          const upper = lerp3(axis(side * end, edge, -sign * run), peak, 1 - 0.065 / run);
          tiled(g, [crest, apex, upper, lower], up, h.tile, roof, seam);
          tiled(
            g,
            [crest, apex, axis(side * (ridge - 0.13), top, 0), axis(side * (end - 0.13), edge, sign * run)],
            up,
            h.tile,
            roof,
            seam,
          );
        }
      }
    } else {
      const gablePeak = axis(side * along, top - 0.08, 0);
      panel(
        g,
        [axis(side * along, eave, -across), axis(side * along, eave, across), gablePeak],
        endNormal,
        h.plaster,
        sid,
      );
      if (!detail) continue;
      const mid = ridgeX ? cz : cx;
      // A small diamond-shaped louvre between the upper ends of the struts.
      const vent = (r: number, offset: number, c: number) => {
        const center = height + rise * 0.67;
        const at = (x: number, y: number) => onFace(endFace, mid + x, center + y, offset);
        panel(g, [at(-r, 0), at(0, r), at(r, 0), at(0, -r)], endNormal, c, sid);
      };
      const radius = Math.min(0.47, rise * 0.205);
      vent(radius, 0.052, wood);
      vent(radius * 0.78, 0.069, color('limewash'));
      vent(radius * 0.61, 0.083, color('charcoal'));
      panel(
        g,
        [
          onFace(endFace, mid - 0.14, height, 0.025),
          onFace(endFace, mid + 0.14, height, 0.025),
          onFace(endFace, mid + 0.14, height + rise - 0.28, 0.025),
          onFace(endFace, mid - 0.14, height + rise - 0.28, 0.025),
        ],
        endNormal,
        wood,
        sid,
      );
      for (const t of [-1, 1]) {
        // A king post truss with two raking struts, sized to the gable.
        const brace = (x: number, y: number) => onFace(endFace, mid + t * x, height + y, 0.033);
        const foot = across * (0.48 + 0.22 * roll(h, 35));
        panel(
          g,
          [brace(0.11, rise * 0.49), brace(foot, -0.03), brace(foot + 0.22, -0.03), brace(0.11, rise * 0.61)],
          endNormal,
          wood,
          sid,
        );
        const tip = axis(side * end, edge, t * run),
          below = axis(side * end, edge - 0.18, t * run);
        panel(g, [tip, peak, axis(side * end, top - 0.18, 0), below], endNormal, wood, roof);
        panel(
          g,
          [
            below,
            axis(side * end, top - 0.18, 0),
            axis(side * along, top - 0.18, 0),
            axis(side * along, edge - 0.18, t * run),
          ],
          v(0, -1, 0),
          wood,
          roof,
        );
      }
    }
  }
  const block = (u0: number, u1: number, y0: number, y1: number, t0: number, t1: number, c: number) =>
    g.box(axis(u0, y0, t0), axis(u1, y1, t1), allFaces(c), allFaces(roof));
  // Rounded cap tiles along the ridge, each lapping the next. The shell keeps a plain fold.
  const crest = (u: number) => top - sag * Math.sin(Math.PI * Math.min(1, Math.max(0, (u / ridge + 1) / 2)));
  const capEnd = ridge + (cut > 0 ? 0.08 : 0.16);
  const caps = detail ? Math.max(3, Math.round((2 * capEnd) / 0.62)) : SAG_ALONG;
  const arc = detail ? [-0.28, 0.13, 0.5, 0.87, 1.28] : [-0.1, 0.5, 1.1];
  for (let i = 0; i < caps; i++) {
    const u0 = (2 * i / caps - 1) * capEnd,
      u1 = (2 * (i + 1) / caps - 1) * capEnd;
    const capPoint = (u: number, turn: number, r: number) =>
      axis(u, crest(u) + 0.02 + Math.sin(turn * Math.PI) * r, Math.cos(turn * Math.PI) * r);
    const [r0, r1] = detail ? [0.235, 0.195] : [0.21, 0.21];
    const own: RoofPoint = () => [i + 0.5, 70.5];
    for (let k = 0; k < arc.length - 1; k++) {
      const middle = ((arc[k]! + arc[k + 1]!) / 2) * Math.PI;
      const out = axis(0, Math.sin(middle), Math.cos(middle));
      const away = v(out.x - cx * 1, out.y, out.z - cz * 1);
      tiled(
        g,
        [capPoint(u0, arc[k]!, r0), capPoint(u1, arc[k]!, r1), capPoint(u1, arc[k + 1]!, r1), capPoint(u0, arc[k + 1]!, r0)],
        away,
        h.tile,
        roof,
        own,
      );
      // The broad end of each cap stands proud of the last, and shows its thickness.
      if (detail)
        tiled(
          g,
          [capPoint(u0, arc[k]!, r0 - 0.07), capPoint(u0, arc[k + 1]!, r0 - 0.07), capPoint(u0, arc[k + 1]!, r0), capPoint(u0, arc[k]!, r0)],
          ridgeX ? v(-1, 0, 0) : v(0, 0, -1),
          h.tile,
          roof,
          own,
        );
    }
  }
  for (const side of [-1, 1]) {
    // A turned boss closes each end of the ridge.
    const out = ridgeX ? v(side, 0, 0) : v(0, 0, side);
    const sides = detail ? 10 : 6;
    const disc = (r: number, proud: number, c: number) => {
      const p = (k: number) => {
        const a = (k / sides) * Math.PI * 2;
        return axis(side * (capEnd + proud), top + 0.03 + Math.sin(a) * r, Math.cos(a) * r);
      };
      const middle = axis(side * (capEnd + proud), top + 0.03, 0);
      for (let k = 0; k < sides; k += 2) panel(g, [middle, p(k), p(k + 1), p(k + 2)], out, c, roof);
      if (!detail || proud < 0.05) return;
      for (let k = 0; k < sides; k++) {
        const [a, b] = [p(k), p(k + 1)];
        const inner = (q: Vec3Like) => (ridgeX ? v(q.x - side * 0.09, q.y, q.z) : v(q.x, q.y, q.z - side * 0.09));
        const m = v((a.x + b.x) / 2 - middle.x, (a.y + b.y) / 2 - middle.y, (a.z + b.z) / 2 - middle.z);
        panel(g, [a, b, inner(b), inner(a)], m, c, roof);
      }
    };
    if (cut === 0) {
      disc(0.29, 0.06, wood);
      if (detail) {
        disc(0.2, 0.068, beam);
        disc(0.07, 0.076, wood);
      }
    } else disc(0.2, 0.01, wood);
    if (!detail || cut > 0) continue;
    // A row of tiles folded over each rake, so the gable reads as a thick, warm edge.
    for (const t of [-1, 1]) {
      const rake = (s: number, u: number, lift: number) => {
        const y = edge + (top - edge) * s;
        return axis(side * u, y + lift, t * run * (1 - s));
      };
      for (let j = 0; j < courses; j++) {
        const s0 = j / courses,
          s1 = (j + 1.12) / courses;
        const own: RoofPoint = () => [j + 0.5 + t * 9 + side * 4, 80.5];
        const [i0, i1] = [end - 0.2, end + 0.05];
        const top1 = Math.min(s1, 1);
        tiled(g, [rake(s0, i0, 0.1), rake(s0, i1, 0.1), rake(top1, i1, 0.055), rake(top1, i0, 0.055)], up, h.tile, roof, own);
        tiled(g, [rake(s0, i1, 0.1), rake(top1, i1, 0.055), rake(top1, i1, -0.1), rake(s0, i1, -0.1)], out, h.tile, roof, own);
        tiled(g, [rake(s0, i0, 0.0), rake(s0, i1, 0.0), rake(s0, i1, 0.1), rake(s0, i0, 0.1)], v(0, -1, 0), h.tile, roof, own);
      }
    }
  }
  // the chimney stays in the shell: its shadow on the roof shows from far off
  if (h.style !== 'barn') {
    const u = -ridge * 0.48,
      t = across * 0.36,
      chimney = top - rise * 0.36 + 1.33;
    block(u - 0.35, u + 0.35, chimney - 2, chimney, t - 0.31, t + 0.31, stone);
    if (detail) {
      block(u - 0.38, u + 0.38, chimney - 0.39, chimney - 0.29, t - 0.34, t + 0.34, color('stone'));
      block(u - 0.41, u + 0.41, chimney - 0.25, chimney - 0.15, t - 0.37, t + 0.37, wood);
    }
    block(u - 0.44, u + 0.44, chimney - 0.16, chimney + 0.07, t - 0.4, t + 0.4, color('stone'));
    // its sooty mouth, where the smoke comes from
    const y = chimney + 0.075;
    g.chimney(
      axis(u - 0.2, y, t + 0.2),
      axis(u + 0.2, y, t + 0.2),
      axis(u + 0.2, y, t - 0.2),
      axis(u - 0.2, y, t - 0.2),
      color('charcoal'),
      roof,
    );
  }
  if (detail && h.style === 'cottage') {
    // A little loft window pushed out of the front pitch. Its cheeks disappear
    // into the roof and its own eaves cast a shadow over the glazing.
    const side = front === 'px' || front === 'pz' ? 1 : -1;
    const t = side * across * 0.72,
      u = along * (0.1 + 0.26 * roll(h, 36));
    const bottom = top + ((edge - top) * Math.abs(t)) / run - 0.1;
    // A shallow pitch cannot swallow the back of a tall dormer. Give it a
    // wide shed window, also used on a share of the deeper cottages.
    const shed = top - bottom < 1.6 || roll(h, 43) < 0.37;
    const sill = bottom + 0.1,
      ledge = Math.min(sill + (shed ? 0.84 : 0.94), top - 0.26),
      peak = shed ? ledge : ledge + 0.38 + 0.29 * roll(h, 37);
    const width = shed ? Math.min(1.45, (along - u) / 1.05) : 1;
    const rear = Math.min(top - 0.17, peak + (shed ? 0.44 : 0.08));
    const rearSide = shed ? rear : ledge - 0.07;
    const brow = shed ? ledge + 0.08 : ledge - 0.07;
    const n = normal(front),
      p = (du: number, y: number, dt = 0) => axis(u + du * width, y, t + dt * side),
      back = (du: number, y: number) => axis(u + du * width, y, 0);
    panel(g, [p(-0.87, bottom), p(0.87, bottom), p(0.87, ledge), p(-0.87, ledge)], n, h.plaster, roof);
    if (!shed) panel(g, [p(-0.87, ledge), p(0.87, ledge), p(0, peak)], n, h.plaster, roof);
    const trim = (left: number, right: number, low: number, high: number, offset: number, c = wood) =>
      panel(
        g,
        [p(left, low, offset), p(right, low, offset), p(right, high, offset), p(left, high, offset)],
        n,
        c,
        roof,
      );
    trim(-0.87, 0.87, ledge - 0.1, ledge + 0.015, 0.032);
    trim(-0.68, 0.68, sill - 0.025, sill + 0.07, 0.09, color('brown'));
    trim(-0.47, 0.47, ledge - 0.43, ledge - 0.375, 0.058);
    if (shed) {
      for (const x of [-0.25, 0.25]) trim(x - 0.018, x + 0.018, sill + 0.11, ledge - 0.19, 0.06);
    } else trim(-0.048, 0.048, ledge, peak - 0.045, 0.044);
    panel(
      g,
      [p(-0.57, sill, 0.02), p(0.57, sill, 0.02), p(0.57, ledge - 0.09, 0.02), p(-0.57, ledge - 0.09, 0.02)],
      n,
      wood,
      roof,
    );
    // One room behind the mullion, so the two halves do not double
    // the light falling across the dormer and bleach the plaster.
    panel(
      g,
      [
        p(-0.47, sill + 0.11, 0.04),
        p(0.47, sill + 0.11, 0.04),
        p(0.47, ledge - 0.19, 0.04),
        p(-0.47, ledge - 0.19, 0.04),
      ],
      n,
      glass,
      roof,
      Math.floor(roll(h, 260) * 16),
    );
    panel(
      g,
      [
        p(-0.05, sill + 0.11, 0.065),
        p(0.05, sill + 0.11, 0.065),
        p(0.05, ledge - 0.19, 0.065),
        p(-0.05, ledge - 0.19, 0.065),
      ],
      n,
      wood,
      roof,
    );
    for (const k of [-1, 1]) {
      trim(k * 0.72, k * 0.87, bottom, ledge, 0.029);
      // Board under the verge connects the overhanging roof to the cheek.
      const tip = (dy: number) => p(k * 1.05, brow + dy, 0.2);
      const heel = (dy: number) => back(k * 1.05, rearSide + dy);
      panel(g, [tip(0), heel(0), heel(-0.135), tip(-0.135)], ridgeX ? v(k, 0, 0) : v(0, 0, k), wood, roof);
      panel(g, [tip(0), p(0, peak + 0.08, 0.2), p(0, peak - 0.055, 0.2), tip(-0.135)], n, wood, roof);
      panel(
        g,
        [tip(-0.135), p(0, peak - 0.055, 0.2), p(0, peak - 0.055), p(k * 1.05, brow - 0.135)],
        v(0, -1, 0),
        wood,
        roof,
      );
      panel(
        g,
        [
          p(k * 0.87, bottom),
          p(k * 0.87, ledge),
          back(k * 0.87, shed ? rearSide : ledge),
          back(k * 0.87, bottom),
        ],
        ridgeX ? v(k, 0, 0) : v(0, 0, k),
        wood,
        roof,
      );
      tiled(g, [tip(0), p(0, peak + 0.08, 0.2), back(0, rear), heel(0)], up, h.tile, roof, (q) => {
        const out = Math.abs(acrossOf(q)),
          off = Math.abs(alongOf(q) - u);
        return shed
          ? [(alongOf(q) - u) / TILE_WIDTH + 12, (Math.abs(t) + 0.2 - out) / TILE_COURSE + 50]
          : [out / TILE_WIDTH + k * 12, ((1.05 * width - off) / TILE_COURSE) * 1.2 + 50];
      });
    }
  }
  const roofBox = (u0: number, u1: number, y0: number, y1: number, t0: number, t1: number) => {
    if (u0 < u1 && y0 < y1 && t0 < t1) box(axis(u0, y0, t0), axis(u1, y1, t1), {});
  };
  // Cover each height band's widest section, including the eaves and overhanging ends.
  // The rendered sag can only lower the ridge, so a landing stays above the visible pitch.
  const bands = 8;
  const ceiling = eave - CEILING_THICKNESS;
  const level = (fraction: number) => edge + (top - edge) * fraction;
  for (let i = 0; i < bands; i++) {
    const fraction = i / bands;
    const half = run * (1 - fraction);
    const length = end - cut * fraction;
    const bottom = i === 0 ? edge - 0.18 : level(fraction);
    const upper = level((i + 1) / bands);
    if (!h.enterable || bottom >= ceiling) {
      roofBox(-length, length, bottom, upper, -half, half);
      continue;
    }
    // Below the ceiling, cover only the roof outside the room's footprint.
    const lowerTop = Math.min(upper, ceiling);
    const roomEnd = Math.min(length, along);
    roofBox(-length, -roomEnd, bottom, lowerTop, -half, half);
    roofBox(roomEnd, length, bottom, lowerTop, -half, half);
    roofBox(-roomEnd, roomEnd, bottom, lowerTop, -half, -across);
    roofBox(-roomEnd, roomEnd, bottom, lowerTop, across, half);
    roofBox(-length, length, ceiling, upper, -half, half);
  }
}
