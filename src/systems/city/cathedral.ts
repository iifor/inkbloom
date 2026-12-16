import * as THREE from 'three';
import { color, LANTERN_BASE } from '@/content/palette';
import { ALWAYS_COLOR, GeometryBuilder, NO_SURFACE } from '@/engine/render/geometry-builder';
import {
  cathedralPoint,
  type CathedralSite,
  STAIR_RISE,
  STAIR_TREAD,
  PLINTH_FRONT,
} from '@/world/city/cathedral';
import type { ColliderSink } from './build-city';

const ash = color('rock'),
  stone = color('stone'),
  ivory = color('cream'),
  wall = color('limewash'),
  dark = color('charcoal'),
  lead = color('slateTile'),
  oak = color('bark'),
  cedar = color('brown'),
  gilt = color('yellow'),
  brass = color('orange'),
  ruby = color('red'),
  blue = color('blue'),
  aqua = color('teal');
const lit = (c: number) => LANTERN_BASE + c + 0.25;
const v = (x: number, y: number, z: number) => new THREE.Vector3(x, y, z);
type V = THREE.Vector3;
type Plane = (u: number, y: number, d: number) => V;
const front =
  (x: number, z: number, s = 1): Plane =>
  (u, y, d) =>
    v(x + s * u, y, z + s * d);
const side =
  (x: number, z: number, s: number): Plane =>
  (u, y, d) =>
    v(x + s * d, y, z - s * u);
const tau = 2 * Math.PI;
const signs = [-1, 1] as const;

/** Nave floor is local y=0 and the square lies along +Z. The same survey feeds
 * both mesh resolutions. Only the shell pass creates collision, even when streaming. */
export function buildCathedral(
  out: GeometryBuilder,
  site: CathedralSite,
  seed: number,
  detail: boolean,
  physics?: ColliderSink,
  group = 'cathedral',
) {
  const g = new GeometryBuilder();
  const { angle, scale, base } = site;
  const roof = [lead, blue, color('clayTile')][(seed >>> 0) % 3]!;
  const jewel = roof === blue ? aqua : blue;
  const carpet = seed % 2 ? ruby : aqua;
  const low = (site.foot - base) / scale;
  function block(x: number, y: number, z: number, w: number, h: number, d: number, walk = false) {
    if (!physics) return;
    const p = cathedralPoint(site, x, z);
    physics.addBox(
      group,
      { x: p.x - w * 0.5 * scale, y: base + (y - h * 0.5) * scale, z: p.z - d * 0.5 * scale },
      { x: p.x + w * 0.5 * scale, y: base + (y + h * 0.5) * scale, z: p.z + d * 0.5 * scale },
      walk ? { tag: 'walk-surface' } : {},
      angle,
    );
  }
  function box(x: number, y: number, z: number, w: number, h: number, d: number, c: number, solid = false) {
    g.box(v(x - w * 0.5, y - h * 0.5, z - d * 0.5), v(x + w * 0.5, y + h * 0.5, z + d * 0.5), {
      px: c,
      nx: c,
      py: c,
      ny: c,
      pz: c,
      nz: c,
    });
    if (solid) block(x, y, z, w, h, d);
  }
  function face(a: V, b: V, c: V, d: V, tint: number, normal: V) {
    const n = b.clone().sub(a).cross(c.clone().sub(a)).normalize();
    const attr = tint >= LANTERN_BASE ? ALWAYS_COLOR : NO_SURFACE;
    if (n.dot(normal) < 0) g.quad(a, d, c, b, n.negate(), tint, attr);
    else g.quad(a, b, c, d, n, tint, attr);
  }
  const up = v(0, 1, 0);
  function beam(a: V, b: V, width: number, tint: number, depth = width) {
    const axis = b.clone().sub(a).normalize();
    const t = axis
      .clone()
      .cross(Math.abs(axis.y) > 0.995 ? v(1, 0, 0) : up)
      .normalize();
    const n = axis.clone().cross(t);
    const edges = [t, n, t.clone().negate(), n.clone().negate()];
    const corners = edges.map((e, i) =>
      e
        .clone()
        .multiplyScalar((i % 2 ? depth : width) / 2)
        .addScaledVector(edges[(i + 1) % 4]!, (i % 2 ? width : depth) / 2),
    );
    for (let i = 0; i < 4; i++) {
      const p = corners[i]!,
        q = corners[(i + 1) % 4]!;
      face(a.clone().add(p), a.clone().add(q), b.clone().add(q), b.clone().add(p), tint, edges[(i + 1) % 4]!);
    }
  }
  // Profile entries are height, radius, and colour of the band above.
  function turned(x: number, z: number, profile: number[][], sides = 8) {
    let last: V[] = [];
    for (let k = 0; k < profile.length; k++) {
      const [y, r] = profile[k]!;
      const row = Array.from({ length: sides }, (_, i) =>
        v(x + r! * Math.sin(((i + 0.5) * tau) / sides), y!, z + r! * Math.cos(((i + 0.5) * tau) / sides)),
      );
      if (k)
        for (let i = 0; i < sides; i++) {
          const j = (i + 1) % sides,
            p = profile[k - 1]!;
          face(
            last[i]!,
            last[j]!,
            row[j]!,
            row[i]!,
            p[2]!,
            v(
              (y! - p[0]!) * Math.sin(((i + 1) * tau) / sides),
              p[1]! - r!,
              (y! - p[0]!) * Math.cos(((i + 1) * tau) / sides),
            ),
          );
        }
      last = row;
    }
  }
  function ring(p: Plane, y: number, r: number, w: number, d: number, c: number, n = 32) {
    const normal = p(0, 0, 1).sub(p(0, 0, 0));
    const pt = (i: number, rad: number) =>
      p(Math.cos((i * tau) / n) * rad, y + Math.sin((i * tau) / n) * rad, d);
    for (let i = 0; i < n; i++) face(pt(i, r), pt(i + 1, r), pt(i + 1, r - w), pt(i, r - w), c, normal);
  }
  // Paired arcs meet at a point. Offset layers form stone mouldings or leadwork.
  function arch(
    p: Plane,
    bottom: number,
    spring: number,
    r: number,
    rise: number,
    d: number,
    width: number,
    c: number,
    fill?: number,
  ) {
    const normal = p(0, 0, 1).sub(p(0, 0, 0));
    const count = detail ? 8 : 4;
    for (const s of signs) {
      const at = (i: number, inset: number) => {
        const t = i / count;
        return p(s * (r - inset) * Math.sqrt(1 - t) * (1 - 0.14 * t), spring + t * (rise - inset), d);
      };
      const a = p(s * r, bottom, d),
        b = p(s * (r - width), bottom, d);
      face(a, b, at(0, width), at(0, 0), c, normal);
      if (fill !== undefined) face(b, p(0, bottom, d), p(0, spring, d), at(0, width), fill, normal);
      for (let i = 0; i < count; i++) {
        face(at(i, 0), at(i, width), at(i + 1, width), at(i + 1, 0), c, normal);
        if (fill !== undefined) {
          const u = at(i, width),
            w = at(i + 1, width);
          face(
            u,
            p(0, spring + (i / count) * (rise - width), d),
            p(0, spring + ((i + 1) / count) * (rise - width), d),
            w,
            fill,
            normal,
          );
        }
      }
    }
  }
  function rose(p: Plane, y: number, r: number) {
    const normal = p(0, 0, 1).sub(p(0, 0, 0));
    ring(p, y, r * 1.1, 0.15 * r, 0.07, ash);
    ring(p, y, r * 1.04, r * 1.04, 0.1, dark);
    ring(p, y, r, 0.055 * r, 0.11, ivory);
    const polar = (a: number, l: number, d = 0.12) => p(Math.cos(a) * r * l, y + Math.sin(a) * r * l, d);
    for (let i = 0; i < 12; i++) {
      const a = (tau * i) / 12;
      const pane = i % 2 ? jewel : color('purple');
      face(polar(a, 0.19), polar(a - 0.222, 0.56), polar(a, 0.89), polar(a + 0.222, 0.56), lit(pane), normal);
      if (!detail) continue;
      face(
        polar(a, 0.28, 0.14),
        polar(a - 0.111, 0.54, 0.14),
        polar(a, 0.74, 0.14),
        polar(a + 0.111, 0.54, 0.14),
        i % 2 ? color('sky') : ruby,
        normal,
      );
      const b = a + Math.PI / 12;
      face(
        polar(b, 0.51),
        polar(b - 0.124, 0.78),
        polar(b, 0.92),
        polar(b + 0.124, 0.78),
        lit(i % 2 ? brass : aqua),
        normal,
      );
      face(
        polar(a, 0.43, 0.16),
        polar(a - 0.052, 0.54, 0.16),
        polar(a, 0.63, 0.16),
        polar(a + 0.052, 0.54, 0.16),
        lit(gilt),
        normal,
      );
      beam(polar(b, 0.21, 0.14), polar(b, 0.62, 0.14), 0.033, ivory);
    }
    ring(p, y, 0.21 * r, 0.21 * r, 0.17, lit(brass), 16);
    ring(p, y, 0.158 * r, 0.138 * r, 0.18, lit(gilt), 16);
    if (detail) {
      ring(p, y, 0.23 * r, 0.035 * r, 0.19, ivory, 16);
      ring(p, y, 0.925 * r, 0.018 * r, 0.18, gilt, 36);
      ring(p, y, 1.112 * r, 0.03 * r, 0.17, stone);
    }
  }
  function glass(p: Plane, b: number, r: number, h: number) {
    const spring = b + h - r * 1.65;
    arch(p, b - 0.13, spring, r + 0.19, 1.65 * r + 0.2, 0.04, 0.15, ash, dark);
    arch(p, b, spring, r, 1.65 * r, 0.07, 0.09, ivory, lit(jewel));
    if (!detail) return;
    const n = p(0, 0, 1).sub(p(0, 0, 0));
    for (const s of signs) {
      const u = s * r * 0.433;
      const pane: Plane = (x, y, d) => p(u + x, y, d);
      arch(pane, b + 0.1, spring - 0.19 * r, 0.415 * r, 0.78 * r, 0.095, 0.062, dark, s === 1 ? aqua : blue);
      for (let j = 0; j < 3; j++) {
        const y = b + 0.24 + ((spring - b - 0.52) * (j + 0.5)) / 3;
        const d = (spring - b - 0.55) / 6;
        face(
          pane(0, y - d, 0.11),
          pane(0.31 * r, y, 0.11),
          pane(0, y + d, 0.11),
          pane(-0.31 * r, y, 0.11),
          lit(j % 2 ? brass : color('sky')),
          n,
        );
        face(
          pane(0, y - d * 0.57, 0.117),
          pane(0.15 * r, y, 0.117),
          pane(0, y + d * 0.57, 0.117),
          pane(-0.15 * r, y, 0.117),
          j % 2 ? ruby : jewel,
          n,
        );
      }
    }
    for (const y of [b + 0.1, spring - 0.2 * r, b + (spring - b) / 3, b + ((spring - b) * 2) / 3])
      beam(p(-r, y, 0.13), p(r, y, 0.13), 0.045, oak);
    ring(p, spring + 0.76 * r, 0.31 * r, 0.31 * r, 0.15, lit(brass), 12);
    ring(p, spring + 0.76 * r, 0.337 * r, 0.065 * r, 0.175, ivory, 12);
    beam(p(-r - 0.27, b - 0.12, 0.09), p(r + 0.27, b - 0.12, 0.09), 0.23, stone);
  }
  // Raised plinth and broad exposed treads. There is no portal or hidden loading scene.
  box(0, low / 2, 0, 13.96, -low, 22.6, ash);
  block(0, low / 2, 0, 13.96, -low, 22.6, true);
  box(0, -0.12, 0, 14.18, 0.21, 22.75, stone);
  if (detail) for (const x of [-4.8, 4.8]) box(x, 0.12, 11.03, 4.3, 0.25, 0.5, stone);
  const tread = STAIR_TREAD / scale;
  for (let i = 0; i < site.steps; i++) {
    const z = PLINTH_FRONT + tread * (i + 0.5),
      h = (-STAIR_RISE * i) / scale,
      w = 5.22 + i * 0.075;
    const bottom = Math.min(low, h - 0.54);
    box(0, (bottom + h) / 2, z, w, h - bottom, tread, stone);
    block(0, (bottom + h) / 2, z, w, h - bottom, tread, true);
    if (detail) box(0, h - 0.054, z + tread * 0.46, w + 0.08, 0.09, 0.092, ivory);
  }
  // The door opening is clear on both mesh levels. Front towers frame the narthex.
  for (const s of signs) {
    box(4.18 * s, 5.4, 10.52, 4.84, 10.8, 0.67, wall, true);
    box(6.29 * s, 5.4, 0, 0.62, 10.8, 21.12, wall, true);
    box(s * 6.29, 0.54, 0, 0.91, 1.08, 21.36, ash);
    box(s * 6.29, 1.13, 0, 1.04, 0.17, 21.36, stone);
    box(s * 6.29, 10.55, 0, 1.2, 0.43, 21.56, ivory);
  }
  box(0, 7.19, 10.52, 3.52, 7.22, 0.67, wall, true);
  box(0, 5.4, -10.52, 13.2, 10.8, 0.67, wall, true);
  if (detail) {
    for (const s of signs) {
      // Lanterns flank the portal without narrowing the stairway.
      const x = s * 2.42;
      box(x, 2.19, 11.45, 0.118, 0.66, 0.41, oak);
      turned(
        x,
        11.71,
        [
          [1.67, 0.031, brass],
          [1.91, 0.258, lit(brass)],
          [2.42, 0.211, lead],
          [2.48, 0.322, roof],
          [2.74, 0.06, gilt],
          [2.88, 0],
        ],
        6,
      );
      for (let i = 0; i < 6; i++) {
        const a = ((i + 0.5) * tau) / 6;
        beam(
          v(x + Math.sin(a) * 0.266, 1.91, 11.71 + Math.cos(a) * 0.266),
          v(x + Math.sin(a) * 0.221, 2.44, 11.71 + Math.cos(a) * 0.221),
          0.031,
          oak,
        );
      }
    }
  }
  const ridge = 16.28;
  for (const s of signs) {
    const p = front(0, s * 10.85, s);
    face(p(-6.6, 10.8, 0), p(6.6, 10.8, 0), p(0, ridge, 0), p(0, ridge, 0), wall, v(0, 0, s));
    const inner = front(0, s * 10.185, -s);
    face(
      inner(-6.6, 10.8, 0),
      inner(6.6, 10.8, 0),
      inner(0, ridge, 0),
      inner(0, ridge, 0),
      stone,
      v(0, 0, -s),
    );
    const pitch = (x: number, z: number, dy = 0) => v(x * s, ridge - x * 0.83 + dy, z);
    face(pitch(0, -11.19), pitch(7, -11.19), pitch(7, 11.19), pitch(0, 11.19), roof, up);
    face(
      pitch(0, -10.4, -0.25),
      pitch(7, -10.4, -0.25),
      pitch(7, 10.4, -0.25),
      pitch(0, 10.4, -0.25),
      oak,
      v(0, -1, 0),
    );
    beam(pitch(7, -11.22), pitch(7, 11.22), 0.34, lead);
    for (const z of [-11.04, 11.04]) {
      beam(pitch(0, z), pitch(7, z), 0.36, ivory);
      if (detail) beam(pitch(0, z, -0.38), pitch(7, z, -0.38), 0.125, ash);
    }
    if (detail)
      for (let i = 1; i <= 14; i++)
        beam(pitch(i * 0.46, -11.15, 0.024), pitch(i * 0.46, 11.15, 0.024), 0.065, lead);
    for (let i = 0; i < 5; i++) {
      const x = (i + 0.5) * 1.34 * s;
      block(x, 10.48 + (5 - i) * 0.556, 0, 1.34, (5 - i) * 1.112 + 0.21, 22.17);
    }
  }
  beam(v(0, ridge, -11.25), v(0, ridge, 11.25), 0.41, lead);

  // Twin belfries with open arcades, suspended bells and copper finials.
  function pinnacle(x: number, y: number, z: number, h: number, r: number) {
    turned(
      x,
      z,
      [
        [y, r, stone],
        [y + 0.18 * h, r * 0.83, ivory],
        [y + 0.21 * h, r * 1.09, roof],
        [y + h, r * 0.08, gilt],
        [y + 1.07 * h, 0],
      ],
      6,
    );
  }
  for (const s of signs) {
    const x = s * 4.96,
      z = 8.91;
    box(x, 6.33, z, 3.54, 12.66, 3.97, wall, true);
    for (const [y, w, h, tint] of [
      [0.54, 3.96, 1.08, ash],
      [1.14, 4.13, 0.19, stone],
      [5.97, 3.83, 0.24, stone],
      [10.85, 3.94, 0.27, ash],
      [12.46, 3.92, 0.55, stone],
      [12.82, 4.19, 0.24, ivory],
      [16.64, 3.97, 0.35, ash],
      [16.93, 4.23, 0.31, ivory],
    ] as const)
      box(x, y, z, w, h, w + 0.43, tint);
    for (const k of signs)
      for (const j of signs) {
        const a = x + k * 1.45,
          b = z + j * 1.68;
        box(a, 14.69, b, 0.62, 3.71, 0.62, stone);
        pinnacle(a, 17.05, b, 2.4, 0.38);
        if (detail) {
          box(a + k * 0.183, 6.38, b + j * 0.195, 0.5, 12.61, 0.51, stone);
          for (let i = 1; i <= 7; i++) box(a + k * 0.19, i * 1.54, b + j * 0.22, 0.58, 0.19, 0.6, ivory);
          box(a, 13.35, b, 0.79, 0.37, 0.79, ivory);
          box(a, 16.02, b, 0.8, 0.28, 0.8, ivory);
        }
      }
    block(x, 14.83, z, 3.62, 4.4, 4.02);
    block(x, 19.18, z, 2.93, 4.3, 2.93);
    block(x, 23.74, z, 1.26, 4.99, 1.26);
    for (const p of [front(x, z + 1.985), front(x, z - 1.985, -1), side(x + s * 1.77, z, s)]) {
      glass(p, 2.05, 0.78, 3.19);
      glass(p, 6.78, 0.78, 3.36);
      arch(p, 13.11, 15.14, 1.31, 1.31, 0.025, 0.205, ivory);
      if (detail) {
        arch(p, 13.13, 15.12, 1.12, 1.18, 0.04, 0.07, ash);
        for (let j = 0; j < 6; j++)
          beam(p(-1.5, 12.27 + j * 0.061, 0.24), p(1.5, 12.27 + j * 0.061, 0.24), 0.046, j % 2 ? stone : ash);
      }
    }
    turned(
      x,
      z,
      [
        [13.6, 0.1, brass],
        [13.82, 0.26, dark],
        [14.09, 0.08, brass],
        [14.1, 0.92, gilt],
        [14.27, 0.94, brass],
        [14.55, 0.68, brass],
        [15.22, 0.51, gilt],
        [15.38, 0.49, brass],
        [15.57, 0.19, oak],
        [16.57, 0.1],
      ],
      12,
    );
    turned(
      x,
      z,
      [
        [17.06, 2.3, lead],
        [17.48, 2.19, roof],
        [18.01, 1.77, roof],
        [21.86, 0.91, lead],
        [21.98, 1, roof],
        [25.47, 0.18, brass],
        [25.72, 0.29, gilt],
        [26.02, 0.108, gilt],
        [27.47, 0],
      ],
      8,
    );
    if (detail) {
      for (let k = 0; k < 8; k++) {
        const a = ((k + 0.5) * tau) / 8;
        const pt = (r: number, y: number) => v(x + r * Math.sin(a), y, z + r * Math.cos(a));
        beam(pt(1.8, 18), pt(0.17, 25.58), 0.083, lead);
      }
      box(x, 26.16, z, 0.15, 1.14, 0.15, gilt);
      box(x, 26.51, z, 0.91, 0.135, 0.13, gilt);
    }
  }
  // The portal and the choir repeat the same radial window tracery.
  const portal = front(0, 10.855),
    choir = front(0, -10.185),
    back = front(0, -10.855, -1);
  rose(portal, 8.74, 2.35);
  rose(choir, 8.52, 2.64);
  rose(back, 8.52, 2.64);
  for (const p of [portal, back]) {
    arch(p, 10.53, 11.5, 2.03, 2.71, 0.045, 0.2, stone, dark);
    for (let i = -1; i <= 1; i++)
      arch(
        (u, y, d) => p(u + i * 0.98, y, d),
        11.57,
        12.17,
        0.409,
        i === 0 ? 1.32 : 0.61,
        0.081,
        0.073,
        ivory,
        lit(jewel),
      );
  }
  for (const s of signs) {
    glass(front(s * 4.54, -10.185), 1.27, 1.06, 7.76);
    glass(front(s * 4.54, -10.855, -1), 1.27, 1.06, 7.76);
    for (const x of [1.86, 2.21, 2.56]) {
      box(s * x, 1.79, 11.06, 0.265, 3.58, 0.58, x === 2.21 ? stone : ivory);
      box(s * x, 3.5, 11.06, 0.356, 0.29, 0.68, ash);
      box(s * x, 0.32, 11.06, 0.36, 0.64, 0.69, stone);
    }
    block(s * 1.72, 1.75, 9.54, 0.14, 3.49, 1.53);
    if (detail) {
      // Recessed open double doors with inset oak panels and brass straps.
      box(s * 1.72, 1.75, 9.54, 0.14, 3.49, 1.53, oak);
      for (let i = 0; i < 3; i++) {
        box(s * 1.63, 0.625 + i * 1.07, 9.54, 0.067, 0.9, 1.24, cedar);
        box(s * 1.58, 0.625 + i * 1.07, 9.54, 0.043, 0.75, 1.11, oak);
        box(s * 1.57, 0.13 + i * 1.07, 9.54, 0.069, 0.091, 1.52, brass);
      }
      box(s * 1.52, 1.36, 9.12, 0.15, 0.32, 0.08, gilt);
    }
  }
  arch(portal, 3.57, 3.58, 2.83, 2.64, 0.235, 0.27, ash, oak);
  arch(portal, 3.57, 3.58, 2.54, 2.42, 0.26, 0.21, ivory);
  arch(portal, 3.57, 3.58, 2.22, 2.18, 0.29, 0.16, stone);
  arch(portal, 3.57, 3.58, 1.94, 1.99, 0.32, 0.15, gilt, lit(jewel));
  rose((u, y, d) => portal(u, y, d + 0.36), 4.41, 0.57);
  beam(portal(-2.91, 3.59, 0.37), portal(2.91, 3.59, 0.37), 0.18, ivory);
  if (detail) {
    rose(front(0, 10.185, -1), 8.74, 2.35);
    for (const s of signs) {
      beam(portal(0, 6.54, 0.37), portal(s * 2.93, 3.55, 0.37), 0.2, ivory);
      for (let i = 0; i < 6; i++)
        box(s * (0.39 + i * 0.437), 6.22 - i * 0.44, 11.23, 0.155, 0.34, 0.154, stone);
    }
  }
  // Four bays on either side. Buttresses, stepped caps and pinnacles cast real shadows.
  for (const s of signs) {
    for (let i = 0; i <= 4; i++) {
      const z = -10 + i * 4.26;
      box(6.65 * s, 4.46, z, 1.38, 8.92, 0.89, stone, true);
      box(6.65 * s, 1.12, z, 1.62, 2.24, 1.13, ash);
      box(6.65 * s, 2.32, z, 1.75, 0.21, 1.22, ivory);
      box(6.65 * s, 8.93, z, 1.5, 0.19, 1.1, ivory);
      pinnacle(s * 6.64, 9, z, 2.84, 0.62);
      if (i === 4) continue;
      glass(side(s * 6.6, z + 2.13, s), 1.86, 1.24, 7.39);
      if (detail) glass(side(s * 5.98, z + 2.13, -s), 1.86, 1.24, 7.39);
    }
  }
  // Interior colonnade. Keep collision independent of visual level, including pews.
  const bays = [-9.35, -5.41, -1.47, 2.47, 6.41];
  for (const s of signs) {
    const x = s * 3.89;
    for (const z of bays) {
      block(x, 4.8, z, 0.99, 9.6, 0.99);
      if (!detail) {
        box(x, 4.8, z, 0.86, 9.6, 0.86, stone);
        continue;
      }
      turned(x, z, [
        [0, 0.72, ash],
        [0.27, 0.72, stone],
        [0.4, 0.58, ivory],
        [0.63, 0.57, ash],
        [0.78, 0.38, stone],
        [6.39, 0.36, ash],
        [6.53, 0.49, gilt],
        [6.59, 0.49, ivory],
        [6.96, 0.66, stone],
        [7.27, 0.66, ash],
        [7.36, 0.47, stone],
        [10.59, 0.34, ivory],
        [10.76, 0.57],
        [10.77, 0],
      ]);
      for (const a of signs)
        for (const j of signs)
          turned(
            x + 0.264 * a,
            z + 0.264 * j,
            [
              [0.45, 0.137, ivory],
              [6.55, 0.12, brass],
              [6.68, 0.2],
            ],
            6,
          );
      beam(v(x, 7.26, z), v(s * 5.95, 9.61, z), 0.34, stone);
    }
    // Add rows as the nave grows. Keep the seat height and depth in metres.
    const rows = 1 + Math.round((8.9 * scale) / 1.67);
    for (let i = 0; i < rows; i++) {
      const z = -3.99 + (i * 8.9) / (rows - 1),
        x = s * 2.42;
      const seat = (u: number, y: number, dz: number, w: number, h: number, d: number, c: number) =>
        box(u, y / scale, z + dz / scale, w, h / scale, d / scale, c);
      block(x, 0.55 / scale, z, 1.89, 1.1 / scale, 0.86 / scale);
      seat(x, 0.465, 0, 1.88, 0.18, 0.82, oak);
      seat(x, 0.82, 0.34, 1.9, 0.64, 0.13, cedar);
      if (!detail) continue;
      seat(x, 0.561, -0.055, 1.74, 0.063, 0.58, carpet);
      seat(x, 1.145, 0.34, 1.98, 0.121, 0.182, oak);
      seat(x, 0.83, 0.417, 1.61, 0.39, 0.045, oak);
      seat(x, 0.83, 0.449, 1.49, 0.296, 0.025, cedar);
      seat(x, 1.05, 0.427, 1.72, 0.028, 0.046, brass);
      for (const end of signs) {
        const u = x + end * 0.92;
        seat(u, 0.48, 0, 0.134, 0.96, 0.86, oak);
        seat(u, 0.96, 0, 0.169, 0.12, 0.916, cedar);
        seat(u, 0.67, 0.32, 0.145, 1.33, 0.172, oak);
        turned(
          u,
          z + 0.32 / scale,
          [
            [1.29 / scale, 0.107 / scale, brass],
            [1.41 / scale, 0.111 / scale, gilt],
            [1.55 / scale, 0],
          ],
          6,
        );
      }
    }
  }
  // The choir dais is shallow enough to walk onto without jumping.
  box(0, 0.11, -7.93, 7.1, 0.22, 4.51, stone);
  block(0, 0.11, -7.93, 7.1, 0.22, 4.51, true);
  box(0, 0.319, -8.27, 6.64, 0.207, 3.82, ivory);
  block(0, 0.319, -8.27, 6.64, 0.207, 3.82, true);
  box(0, 1.04, -7.67, 3.38, 1.22, 1.25, oak, true);
  box(0, 1.66, -7.67, 3.89, 0.194, 1.53, ivory);
  box(0, 1.06, -6.99, 1.4, 1.16, 0.079, carpet);
  if (detail) interior();
  const pose = new THREE.Matrix4()
    .makeRotationY(angle)
    .scale(v(scale, scale, scale))
    .setPosition(site.x, base, site.z);
  out.append(g, pose);

  function interior() {
    // Marble floor inlay, clear of the thresholds.
    const tile = (x: number, z: number, w: number, d: number, h: number, c: number) => {
      face(v(x - w, h, z - d), v(x - w, h, z + d), v(x + w, h, z + d), v(x + w, h, z - d), c, up);
    };
    for (let i = -6; i < 6; i++)
      for (let j = -10; j < 10; j++) tile(i + 0.5, j + 0.5, 0.491, 0.491, 0.012, (i + j) % 2 ? stone : wall);
    tile(0, 2.11, 1.29, 7.82, 0.023, carpet);
    for (const s of signs) {
      for (const u of [1.11, 1.218]) tile(s * u, 2.11, 0.018, 7.82, 0.029, gilt);
      for (let j = 0; j < 19; j++) {
        const x = 0.978 * s,
          z = -5.22 + j * 0.819;
        face(
          v(x - 0.073, 0.031, z),
          v(x, 0.031, z + 0.154),
          v(x + 0.073, 0.031, z),
          v(x, 0.031, z - 0.154),
          gilt,
          up,
        );
      }
      for (let i = 0; i < 4; i++) {
        const z = bays[i]! + 1.97;
        const p = side(3.89 * s, z, -s);
        for (const dir of signs) {
          const arc: Plane = (u, y, d) => p(u, y, dir * d);
          arch(arc, 6.73, 6.82, 1.995, 3.79, 0.12, 0.334, ivory);
          arch(arc, 6.73, 6.82, 1.68, 3.48, 0.14, 0.088, brass);
        }
        // A pair of branching stone ribs rises from each capital to the keystone.
        for (const j of signs) {
          const rib = (t: number) =>
            v(s * 3.89 * (1 - t), 7.16 + 6.34 * Math.sin(t * 1.41), z + j * 1.97 * (1 - t));
          for (let n = 0; n < 7; n++) beam(rib(n / 7), rib((n + 1) / 7), 0.205, ivory);
        }
        // Polychrome simulated light cast across the stone of the side aisles.
        for (let k = 0; k < 3; k++) {
          const u = s * 5.79,
            w = s * 4.22,
            a = z + (k - 1) * 0.409;
          face(
            v(u, 0.021, a),
            v(u, 0.021, a + 0.33),
            v(w, 0.021, a + 0.91),
            v(w, 0.021, a + 0.59),
            [color('sky'), color('sand'), color('pink')][k]!,
            up,
          );
        }
      }
      // Embroidered choir hangings, kept inside the two end windows.
      const bx = 3.39 * s;
      box(bx, 4.95, -9.87, 1.09, 4.06, 0.065, carpet);
      box(bx, 7.01, -9.87, 1.43, 0.106, 0.108, brass);
      for (const j of signs) {
        box(bx + 0.473 * j, 4.96, -9.827, 0.04, 4.02, 0.023, lit(gilt));
        beam(v(bx, 4.33, -9.811), v(bx + j * 0.308, 5.22, -9.811), 0.063, lit(gilt));
        beam(v(bx, 6.11, -9.811), v(bx + j * 0.308, 5.22, -9.811), 0.063, lit(gilt));
      }
      box(bx, 3.08, -9.824, 1.067, 0.08, 0.025, lit(gilt));
      for (let i = 0; i < 7; i++) {
        const x = s * (0.98 + 0.318 * i),
          h = 4.6 - i * 0.39;
        turned(
          x,
          -9.67,
          [
            [0.47, 0.16, brass],
            [h - 0.24, 0.14, gilt],
            [h - 0.15, 0.16, brass],
            [h, 0.158, dark],
            [h, 0.001],
          ],
          8,
        );
      }
      for (let i = 0; i < 3; i++) {
        const x = s * (1.12 + i * 0.31),
          z = -7.7;
        candle(x, 1.758, z, 0.37 + i * 0.165);
      }
    }
    box(0, 1.128, -6.93, 0.109, 0.844, 0.064, lit(gilt));
    box(0, 1.296, -6.93, 0.584, 0.107, 0.064, lit(gilt));
    box(0, 3.069, -9.29, 0.217, 4.46, 0.27, lit(gilt));
    box(0, 4.026, -9.29, 2.44, 0.202, 0.27, lit(gilt));
    for (const z of bays) {
      for (const s of signs) {
        const rib = (t: number) => v(s * 3.87 * (1 - t), 7.16 + 6.51 * Math.sin(t * 1.395), z);
        for (let n = 0; n < 8; n++) beam(rib(n / 8), rib((n + 1) / 8), 0.29, stone);
      }
      beam(v(0, 13.53, z), v(0, 15.97, z), 0.18, oak);
    }
    for (const z of [-3.44, 4.44]) {
      const y = 6.85;
      turned(0, z, [
        [y - 0.67, 0.021, brass],
        [y - 0.35, 0.19, gilt],
        [y, 0.11, brass],
        [y + 1.93, 0.079, oak],
        [16, 0.039],
      ]);
      turned(
        0,
        z,
        [
          [y - 0.07, 1.27, brass],
          [y + 0.12, 1.27, gilt],
          [y + 0.14, 1.16, brass],
          [y - 0.07, 1.16],
        ],
        12,
      );
      for (let i = 0; i < 12; i++) {
        const a = (i * tau) / 12,
          x = 1.21 * Math.cos(a),
          u = z + 1.21 * Math.sin(a);
        if (i % 3 === 0) beam(v(0, y + 1.91, z), v(x, y, u), 0.041, brass);
        beam(v(0, y - 0.29, z), v(x, y, u), 0.055, gilt);
        candle(x, y + 0.12, u, 0.24);
      }
    }
  }
  function candle(x: number, y: number, z: number, h: number) {
    turned(
      x,
      z,
      [
        [y, 0.098, brass],
        [y + 0.069, 0.11, ivory],
        [y + h, 0.062, lit(brass)],
        [y + h + 0.082, 0.096, lit(gilt)],
        [y + h + 0.293, 0],
      ],
      6,
    );
  }
}
