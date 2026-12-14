import * as THREE from 'three';
import { color } from '@/content/palette';
import { NO_SURFACE } from '@/engine/render/geometry-builder';

// +z is forward. The neck and skull have separate pivots, so the nose can
// reach the grass without driving the antlers into the ground.
export const WITHERS = new THREE.Vector3(0, 0.988, 0.387);
export const POLL = new THREE.Vector3(0, 0.649, 0.363);

type Point = [number, number, number];
// Centre and two elliptical radii in metres.
type Ring = [number, number, number, number, number];
type Pigment = number | ((section: number, cos: number, sin: number) => number);
const ivory = 0xffebc7, tawny = 0xd58342, umber = 0x683825, espresso = 0x392020;
const bark = 0x87502b, rust = 0xa35328, dark = 0x281a20;
const X: Point = [1, 0, 0], Y: Point = [0, 1, 0], Z: Point = [0, 0, 1];
const v = (p: Point) => new THREE.Vector3(...p);

/** Indexed sections with continuous normals. All the coat patterns and facial
 * markings use the existing painted-prop colour stream, including on the legs. */
class Hide {
  private xyz: number[] = [];
  private rgb: number[] = [];
  private index: number[] = [];
  private pigment = new THREE.Color();

  private vertex(p: THREE.Vector3, hex: number) {
    this.xyz.push(p.x, p.y, p.z);
    const c = this.pigment.setHex(hex);
    this.rgb.push(c.r, c.g, c.b);
  }

  tube(rings: Ring[], paint: Pigment, sides: number, axis?: Point, across = X) {
    const start = this.xyz.length / 3;
    const U = v(across);
    for (let i = 0; i < rings.length; i++) {
      const [x, y, z, w, h] = rings[i]!;
      const a = rings[Math.max(0, i - 1)]!, b = rings[Math.min(i + 1, rings.length - 1)]!;
      const dir = (axis ? v(axis) : new THREE.Vector3(b[0] - a[0], b[1] - a[1], b[2] - a[2])).normalize();
      // Transport one axis along the curve to avoid twists near a vertical fork.
      const V = new THREE.Vector3().crossVectors(dir, U).normalize();
      U.crossVectors(V, dir);
      const p = new THREE.Vector3();
      for (let j = 0; j < sides; j++) {
        const angle = 2 * Math.PI * j / sides;
        const c = Math.cos(angle), s = Math.sin(angle);
        p.set(x, y, z).addScaledVector(U, c * w).addScaledVector(V, s * h);
        this.vertex(p, typeof paint === 'number' ? paint : paint(i, c, s));
        if (!i) continue;
        const l = start + (i - 1) * sides, u = l + j, t = l + (j + 1) % sides;
        if (a[3] > 0) this.index.push(u, t, u + sides);
        if (w > 0) this.index.push(t, t + sides, u + sides);
      }
    }
  }

  oval(center: Point, radii: Point, paint: number, yaw = 0, sides = 10) {
    const [x, y, z] = center, [rx, ry, rz] = radii;
    const sn = Math.sin(yaw), cs = Math.cos(yaw);
    const rings: Ring[] = [];
    for (let i = 0; i <= 6; i++) {
      const t = Math.PI * i / 6, r = i === 6 ? 0 : Math.sin(t), d = -rz * Math.cos(t);
      rings.push([x + sn * d, y, z + cs * d, rx * r, ry * r]);
    }
    this.tube(rings, paint, sides, [sn, 0, cs], [cs, 0, -sn]);
  }

  finish() {
    const g = new THREE.BufferGeometry(), count = this.xyz.length / 3;
    g.setAttribute('position', new THREE.Float32BufferAttribute(this.xyz, 3));
    g.setAttribute('aPropAlbedo', new THREE.Float32BufferAttribute(this.rgb, 3));
    g.setAttribute('aColor', new THREE.BufferAttribute(new Float32Array(count).fill(color('brown')), 1));
    g.setAttribute('aSurface', new THREE.BufferAttribute(new Float32Array(count).fill(NO_SURFACE), 1));
    g.setIndex(this.index);
    g.computeVertexNormals();
    return g;
  }
}

function torso(stag: boolean) {
  const h = new Hide();
  const ribs: Ring[] = [
    [0, 1.018, -0.674, 0, 0], [0, 1.018, -0.652, 0.086, 0.115],
    [0, 1.02, -0.608, 0.143, 0.186], [0, 1.018, -0.535, 0.196, 0.243],
    [0, 1.017, -0.438, 0.224, 0.276], [0, 1.01, -0.341, 0.225, 0.265],
    [0, 1.004, -0.218, 0.208, 0.231], [0, 0.99, -0.105, 0.21, 0.231],
    [0, 0.989, 0.047, 0.231, 0.259], [0, 0.996, 0.19, 0.234, 0.284],
    [0, 1.004, 0.308, 0.223, 0.296], [0, 1.001, 0.409, 0.202, 0.284],
    [0, 0.994, 0.505, 0.17, 0.231], [0, 0.986, 0.565, 0.115, 0.162],
    [0, 0.989, 0.617, 0, 0],
  ];
  h.tube(ribs, (i, c, s) => {
    if (i < 3 && s < 0.64) return ivory;
    if (s < -0.71) return ivory;
    if (s < -0.45) return 0xedaf75;
    if (s > 0.95) return umber;
    if (s > 0.68 || i > 10) return stag ? 0x81402b : rust;
    return stag ? 0xaf5932 : tawny;
  }, 24, Z);
  // Two irregular rows of pale markings, each tangent to a rib section.
  for (const side of [-1, 1]) {
    for (let i = 3; i <= 10; i++) {
      const [, y, z, w, height] = ribs[i]!;
      const slope = (ribs[i + 1]![3] - ribs[i - 1]![3]) / (ribs[i + 1]![2] - ribs[i - 1]![2]);
      for (const row of [0, 1]) {
        if (row && (i === 6 || i === 10 || (stag && i > 4))) continue;
        const phi = (row ? 0.075 : 0.49) + Math.sin(i * 4.9 + side) * 0.085;
        const r = (stag ? 0.015 : 0.021) * (1 + 0.19 * Math.cos(i * 3 + row));
        h.oval([side * (w * Math.cos(phi) - 0.005), y + height * Math.sin(phi), z],
          [r * 1.24, r * 0.84, 0.0105], stag ? 0xe4a66a : 0xffe3ad, side * (Math.PI / 2 + Math.atan(slope)), 7);
      }
    }
  }
  h.tube([
    [0, 1.18, -0.571, 0, 0], [0, 1.165, -0.615, 0.063, 0.059],
    [0, 1.113, -0.674, 0.072, 0.067], [0, 1.052, -0.705, 0.055, 0.046],
    [0, 0.973, -0.706, 0, 0],
  ], (i, c, s) => i > 2 || s < 0 ? ivory : umber, 12);
  return h.finish();
}

function neck(stag: boolean) {
  const h = new Hide();
  const r = stag ? 1.12 : 1;
  h.tube([
    [0, -0.171, -0.079, 0, 0], [0, -0.096, -0.047, 0.149, 0.17],
    [0, 0.037, 0.016, 0.191, 0.204], [0, 0.189, 0.073, 0.17, 0.194],
    [0, 0.32, 0.132, 0.134 * r, 0.155 * r], [0, 0.452, 0.211, 0.101 * r, 0.132 * r],
    [0, 0.564, 0.282, 0.094 * r, 0.116 * r], [0, 0.64, 0.355, 0.089, 0.097],
    [0, 0.699, 0.409, 0, 0],
  ], (i, c, s) => {
    if (s < -0.78 && i >= 4) return ivory;
    if (s < -0.63) return stag ? 0xc88b54 : 0xeeb478;
    if (s > 0.68) return stag ? 0x552b23 : umber;
    return stag ? 0x87472b : 0xc36e35;
  }, 18, [0, 0.87, 0.49]);
  return h.finish();
}

function antler(h: Hide, side: number) {
  function branch(points: [number, number, number, number][]) {
    const stem: Ring[] = points.map(([x, y, z, r]) => [side * x, y, z, r, 0.87 * r]);
    h.tube(stem, i => i === stem.length - 1 ? ivory : i === stem.length - 2 ? 0xe4b36d : bark, 8);
  }
  branch([
    [0.058, 0.087, 0.077, 0.034], [0.071, 0.149, 0.069, 0.037],
    [0.108, 0.225, 0.038, 0.032], [0.168, 0.31, -0.017, 0.03],
    [0.237, 0.388, -0.099, 0.027], [0.302, 0.48, -0.147, 0.024],
    [0.326, 0.556, -0.16, 0.021], [0.314, 0.624, -0.123, 0.015],
    [0.29, 0.691, -0.065, 0.008], [0.274, 0.72, -0.023, 0],
  ]);
  branch([[0.119, 0.241, 0.03, 0.024], [0.126, 0.282, 0.09, 0.022],
    [0.137, 0.351, 0.149, 0.014], [0.136, 0.416, 0.181, 0]]);
  branch([[0.229, 0.379, -0.084, 0.022], [0.231, 0.435, -0.04, 0.02],
    [0.215, 0.491, 0.006, 0.017], [0.208, 0.544, 0.034, 0.011], [0.212, 0.612, 0.049, 0]]);
  branch([[0.315, 0.523, -0.148, 0.02], [0.359, 0.562, -0.197, 0.015],
    [0.383, 0.616, -0.217, 0.011], [0.38, 0.674, -0.221, 0]]);
}

function face(stag: boolean) {
  const h = new Hide();
  const coat = stag ? 0x99532d : 0xd47b43;
  // From the back of the skull, past the brow and cheek, to the bridge of the nose.
  h.tube([
    [0, 0.013, -0.116, 0, 0], [0, 0.024, -0.081, 0.089, 0.096],
    [0, 0.024, -0.024, 0.12, 0.127], [0, 0.015, 0.038, 0.13, 0.146],
    [0, 0.004, 0.1, 0.119, 0.133], [0, -0.013, 0.146, 0.103, 0.114],
    [0, -0.042, 0.19, 0.085, 0.092], [0, -0.074, 0.231, 0.067, 0.071],
    [0, -0.101, 0.281, 0.063, 0.063], [0, -0.121, 0.32, 0.062, 0.05],
    [0, -0.123, 0.347, 0.041, 0.037], [0, -0.123, 0.364, 0, 0],
  ], (i, c, s) => {
    if (s < -0.59 || (i > 7 && s < 0.31)) return ivory;
    if (i > 4 && s > 0.59) return 0x894022;
    if (i > 5 || s < -0.14) return 0xe9a462;
    return coat;
  }, 20, Z);
  h.oval([0, -0.11, 0.34], [0.058, 0.036, 0.036], dark);
  for (const s of [-1, 1]) {
    h.oval([s * 0.032, -0.112, 0.364], [0.014, 0.009, 0.005], 0x140f13, s * 0.61, 7);
    h.tube([
      [s * 0.062, -0.128, 0.282, 0, 0], [s * 0.057, -0.14, 0.311, 0.004, 0.004],
      [s * 0.042, -0.149, 0.342, 0.004, 0.003], [0, -0.151, 0.358, 0, 0],
    ], espresso, 6, undefined, Y);
    // A fine pale eye ring, dark lid, warm iris and a separate catch light.
    const yaw = s * 1.117;
    h.oval([s * 0.105, 0.018, 0.131], [0.053, 0.039, 0.013], 0xf5c787, yaw);
    h.oval([s * 0.113, 0.022, 0.14], [0.046, 0.031, 0.016], espresso, yaw, 12);
    h.oval([s * 0.12, 0.017, 0.145], [0.031, 0.026, 0.016], 0x270f14, yaw, 12);
    h.oval([s * 0.133, 0.026, 0.155], [0.0084, 0.0084, 0.005], 0xfffcdd, yaw, 8);
    // Broad canted ears with a dark rim and a rose-coloured inner cup.
    h.tube([
      [s * 0.053, 0.079, -0.008, 0, 0], [s * 0.109, 0.107, -0.023, 0.037, 0.032],
      [s * 0.158, 0.139, -0.04, 0.064, 0.039], [s * 0.217, 0.17, -0.058, 0.071, 0.036],
      [s * 0.272, 0.202, -0.076, 0.049, 0.026], [s * 0.309, 0.238, -0.092, 0.02, 0.014],
      [s * 0.334, 0.256, -0.1, 0, 0],
    ], (i, c, sin) => {
      if (i > 4) return umber;
      if (sin * s > 0.82) return 0xc77662;
      if (sin * s > 0.34) return ivory;
      return sin * s < -0.3 ? coat : umber;
    }, 14, undefined, Y);
    if (stag) antler(h, s);
  }
  return h.finish();
}

// Both pairs share the same two meshes. The upper section blends into the
// shoulder or haunch, falling away to a narrow cannon bone and dark cloven foot.
function legs(stag: boolean) {
  const upper = new Hide(), lower = new Hide();
  const coat = stag ? 0x9a502b : 0xc77641;
  upper.tube([
    [0, 0.25, -0.008, 0, 0], [0, 0.193, -0.008, 0.075, 0.107],
    [0, 0.099, 0, 0.104, 0.139], [0, -0.015, 0.015, 0.097, 0.136],
    [0, -0.137, 0.023, 0.078, 0.101], [0, -0.244, 0.012, 0.052, 0.062],
    [0, -0.356, 0.001, 0.038, 0.043], [0, -0.431, 0, 0.046, 0.052],
    [0, -0.479, 0, 0, 0],
  ], (i, c, s) => i > 6 ? umber : s < -0.45 ? 0xf1b778 : coat, 12, [0, -1, 0]);
  lower.tube([
    [0, 0.059, 0, 0, 0], [0, 0.016, 0, 0.045, 0.046],
    [0, -0.045, -0.002, 0.038, 0.039], [0, -0.164, -0.004, 0.026, 0.032],
    [0, -0.284, -0.012, 0.024, 0.03], [0, -0.35, -0.018, 0.031, 0.041],
    [0, -0.39, 0, 0.031, 0.033], [0, -0.446, 0.015, 0, 0],
  ], (i, c, s) => i > 4 ? 0x633327 : i < 2 ? umber : s < -0.55 ? 0xd19465 : coat, 10, [0, -1, 0]);
  for (const s of [-1, 1]) {
    lower.tube([
      [s * 0.01, -0.388, 0.004, 0, 0], [s * 0.015, -0.406, 0.008, 0.024, 0.038],
      [s * 0.022, -0.446, 0.019, 0.026, 0.057], [s * 0.024, -0.472, 0.028, 0.024, 0.064],
      [s * 0.024, -0.475, 0.028, 0, 0],
    ], (i) => i < 2 ? 0x593627 : dark, 9, [0, -1, 0]);
  }
  return { upper: upper.finish(), lower: lower.finish() };
}

export function deerGeometry(stag: boolean) {
  return { body: torso(stag), neck: neck(stag), head: face(stag), ...legs(stag) };
}
