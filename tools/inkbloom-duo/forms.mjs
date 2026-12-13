import { Vector3 as V, CatmullRomCurve3 } from 'three';
export const { cos, sin, PI, sqrt, abs, pow, max, min } = Math,
  tau = 2 * PI;
export const mix = (a, b, t) => a + (b - a) * t,
  clamp = (x) => max(0, min(1, x));
export const blend = (a, b, t) => ({ [a]: 1 - clamp(t), [b]: clamp(t) });
export const sides = [-1, 1];
// Hex wash, nearest in-game palette key index, and optional dye zone.
export const colors = {
  line: ['241d2c', 20],
  white: ['fff6df', 10],
  pupil: ['160f20', 20],
  light: ['ffffff', 19],
  gold: ['f6b547', 3],
  sun: ['ffdc71', 3],
  bronze: ['ad562a', 29],
  saffron: ['f58326', 2],
  red: ['cb382a', 1],
  cream: ['fbe4b3', 10],
  ivory: ['fff2cf', 10, 1],
  teal: ['13757a', 5, 1],
  jade: ['2fa999', 5, 1],
  mint: ['87e2bb', 5],
  tide: ['144656', 21],
  midnight: ['203146', 11, 2],
  trouser: ['334764', 11, 2],
  leather: ['69342b', 18],
  boot: ['633130', 18, 4],
  cuff: ['a05232', 9, 4],
  sole: ['322034', 11],
  russet: ['a95432', 9],
  strap: ['73362a', 18],
  coral: ['ed503c', 1, 1],
  wine: ['912438', 1, 1],
  peach: ['ff8562', 1],
  leaf: ['15887c', 5],
  skirt: ['137174', 5, 2],
  hem: ['164856', 21, 2],
  tan: ['efad84', 27, 5],
  skin: ['ffcfaa', 26, 5],
  blush: ['f07c61', 27],
  warm: ['c55e43', 27],
  umber: ['662e26', 9],
  amber: ['ee852e', 2],
  sea: ['159988', 5],
  hair: ['202337', 11, 3],
  lock: ['35364f', 11, 3],
  shine: ['53526a', 11, 3],
  plum: ['432132', 18, 3],
  cherry: ['662939', 9, 3],
  berry: ['943946', 29, 3],
  soot: ['100f24', 20],
  ink: ['1b1933', 20],
  indigo: ['242649', 11],
  iris: ['42326a', 7],
  deep: ['103650', 21],
  ocean: ['096077', 5],
  wave: ['10b1b3', 5],
  foam: ['79ffef', 6],
  ice: ['d9ffff', 19],
  mulberry: ['46214b', 7],
  damson: ['762953', 7],
  rose: ['e03f69', 1],
  flame: ['ff8691', 8],
  dew: ['ffe3b7', 10],
  honey: ['ce8051', 27, 5],
  sienna: ['a66043', 28, 5],
  umberSkin: ['734438', 28, 5],
  slate: ['8997ac', 11, 3],
  pearl: ['d1dbe6', 19, 3],
};
const point = (a) => new V(...a.slice(0, 3));
export class Form {
  p = [];
  normals = [];
  tri = [];
  uv = [];
  wash = [];
  finish = [];
  // Per-surface overrides let one dye act as thread, crystal or hair.
  surface(kind, build) {
    const old = this.override;
    this.override = kind;
    build();
    this.override = old;
  }
  dye = [];
  pigment = [];
  weights = [];
  bones = [];
  parts = [];
  regions = [];
  part(name) {
    if (!this.parts.includes(name)) this.parts.push(name);
    this.region = this.parts.indexOf(name);
  }
  constructor(names) {
    this.names = names;
  }
  vertex(position, paint, binding, v = 0.43, u = 0.5) {
    const col = colors[paint];
    if (!col) throw Error('Unknown pigment ' + paint);
    this.regions.push(this.region ?? 0);
    this.pigment.push(col[1]);
    this.dye.push(col[2] ?? 0);
    this.wash.push(paint);
    this.finish.push(this.override);
    this.uv.push(clamp(u), clamp(v));
    if (typeof binding === 'function') binding = binding(position);
    const parts = Object.entries(typeof binding === 'string' ? { [binding]: 1 } : binding).filter(
      ([, k]) => k > 0,
    );
    const sum = parts.reduce((t, [, k]) => t + k, 0);
    if (parts.length > 4 || !sum) throw Error('invalid weights');
    for (let i = 0; i < 4; i++) {
      const item = parts[i],
        j = item ? this.names.indexOf(item[0]) : 0;
      if (j < 0) throw Error(item[0]);
      this.bones.push(j);
      this.weights.push(item ? item[1] / sum : 0);
    }
    this.normals.push(new V());
    return this.p.push(position) - 1;
  }
  face(a, b, c) {
    const n = new V().subVectors(this.p[b], this.p[a]).cross(new V().subVectors(this.p[c], this.p[a]));
    if (n.lengthSq() < 1e-20) return;
    this.tri.push(a, b, c);
    for (const i of [a, b, c]) this.normals[i].add(n);
  }
  // Parametric surface. A closed section wraps once around its local axis.
  skin(paint, binding, rows, n, fn, cap = true, wrap = true, reverse = false) {
    const ids = [],
      m = wrap ? n : n + 1;
    const face = (a, b, c) => (reverse ? this.face(a, c, b) : this.face(a, b, c));
    for (let j = 0; j < rows; j++) {
      const ring = [];
      for (let i = 0; i < m; i++) {
        const [x, y, z, v = 0.88 - (0.77 * j) / (rows - 1), u = 0.5 + 0.48 * sin((tau * i) / n)] = fn(
          j,
          (tau * i) / n,
          i,
        );
        ring.push(this.vertex(new V(x, y, z), paint, binding, v, u));
      }
      ids.push(ring);
      if (j)
        for (let i = 0; i < n; i++) {
          const k = (i + 1) % m,
            prev = ids[j - 1];
          face(prev[i], prev[k], ring[i]);
          face(ring[i], prev[k], ring[k]);
        }
    }
    // Do not let an end cap's long fan triangles skew the normals of
    // a narrow cuff, belt or metallic inset. Tiny tips need no extra seam.
    if (cap) {
      // The silhouette of a lock is much finer than a garment seam.
      // Separate even small flat roots from their curved sides.
      const capLimit = /^(HairUp|HairBase|Fringe|Locks)$/.test(this.parts[this.region]) ? 0.006 : 0.046;
      const capLoop = (ring) =>
        this.p[ring[0]].distanceTo(this.p[ring[Math.floor(n / 2)]]) < capLimit
          ? ring
          : ring.map((i) =>
              this.vertex(this.p[i].clone(), paint, binding, this.uv[2 * i + 1], this.uv[2 * i]),
            );
      const bottom = capLoop(ids[0].slice(0, n)),
        top = capLoop(ids.at(-1).slice(0, n));
      for (let i = 1; i < n - 1; i++) {
        face(bottom[0], bottom[i + 1], bottom[i]);
        face(top[0], top[i], top[i + 1]);
      }
    }
  }
  // Horizontal cross sections [height, half width, depth, centre z, centre x, wash].
  rings(c, b, rows, n = 16, warp = null, cap = true) {
    this.skin(
      c,
      b,
      rows.length,
      n,
      (j, a) => {
        const [y, w, d = w, z = 0, x = 0, t] = rows[j],
          p = [x + w * sin(a), y, z + d * cos(a), t];
        return warp ? warp(p, a, j) : p;
      },
      cap,
    );
  }
  // Taper a brushstroke along a spatial path, using the projected reference for its wide axis.
  sweep(c, b, path, axis = [1, 0, 0], n = 12, cap = true) {
    if (path.length >= 3 && n >= 8) {
      const strokes = /^(HairUp|HairBase|Fringe|Locks|BrushTail|TwinPlumes|Ears|Crown|Ruff)$/.test(
        this.parts[this.region],
      );
      if (strokes && path.some((p) => p[3] > 0.063)) n = Math.max(n, 16);
      const spline = new CatmullRomCurve3(path.map(point), false, 'centripetal');
      // A continuous tangent through each knot avoids a visible corner
      // where a long lock widens and starts to taper.
      const radius = (j, k) => path[j][k] ?? path[j][3];
      const curve = (i, k, t) => {
        const a = radius(i, k),
          b = radius(i + 1, k);
        if (!strokes) return mix(a, b, t);
        const prev = radius(max(0, i - 1), k),
          next = radius(min(i + 2, path.length - 1), k);
        return max(
          0.001,
          mix(a, b, t * t * (3 - 2 * t)) + 0.5 * t * (1 - t) * ((1 - t) * (b - prev) - t * (next - a)),
        );
      };
      const portrait = /^(HairUp|HairBase|Fringe)$/.test(this.parts[this.region]);
      const step = portrait ? 0.044 : strokes ? 0.066 : 0.085;
      const samples = [];
      for (let j = 0; j < path.length; j++) {
        const shade = (k) => path[k][5] ?? 0.88 - (0.77 * k) / (path.length - 1);
        const row = path[j];
        samples.push([...row.slice(0, 4), row[4] ?? row[3], shade(j)]);
        if (j === path.length - 1) continue;
        const a = path[j],
          b = path[j + 1];
        const count = Math.min(portrait ? 8 : 6, Math.ceil(point(a).distanceTo(point(b)) / step));
        for (let k = 1; k < count; k++) {
          const t = k / count;
          samples.push([
            ...spline.getPoint((j + t) / (path.length - 1)).toArray(),
            curve(j, 3, t),
            curve(j, 4, t),
            mix(shade(j), shade(j + 1), t),
          ]);
        }
      }
      path = samples;
    }
    const locks =
      /^(HairUp|HairBase|Fringe|Locks)$/.test(this.parts[this.region]) &&
      /^(hair|lock|shine|plum|cherry|berry)$/.test(c);
    const centers = path.map(point),
      ref = point(axis);
    // Transport the broad axis through tight bends. A projection of the
    // reference alone flips by 180° when a tip curls back past that axis.
    let previous;
    const frames = centers.map((p, i) => {
      const d = new V().subVectors(centers[min(i + 1, path.length - 1)], centers[max(i - 1, 0)]).normalize();
      const w = ref.clone().addScaledVector(d, -ref.dot(d));
      if (locks && previous) {
        const carry = previous.clone().addScaledVector(d, -previous.dot(d)).normalize();
        const confidence = w.lengthSq();
        if (w.dot(carry) < 0) w.negate();
        w.copy(carry.lerp(w.clone().normalize(), 0.6 * confidence));
      }
      if (w.lengthSq() < 0.00001) w.crossVectors(d, new V(0, 1, 0));
      if (locks) previous = w;
      w.normalize();
      return [w, new V().crossVectors(w, d)];
    });
    this.skin(
      c,
      b,
      path.length,
      n,
      (i, a) => {
        const [, , , w, d = w, t] = path[i];
        const [l, k] = frames[i];
        return [
          ...centers[i]
            .clone()
            .addScaledVector(l, w * sin(a))
            .addScaledVector(k, d * cos(a) * (locks ? 0.9 - 0.18 * sin(a) ** 2 : 1))
            .toArray(),
          t,
        ];
      },
      cap,
    );
  }
  ball(c, b, x, y, z, w, h = w, d = w, roll = 0, n = 16, r = 9, yaw = 0) {
    if (n >= 9 && w > 0.055) {
      n += 4;
      r += 2;
    }
    this.skin(c, b, r + 1, n, (j, a) => {
      const t = (j / r - 0.5) * (PI - 0.1),
        u = w * sin(a) * cos(t),
        v = h * sin(t),
        q = d * cos(t) * cos(a);
      const tx = u * cos(roll) - v * sin(roll);
      return [
        x + tx * cos(yaw) + q * sin(yaw),
        y + v * cos(roll) + u * sin(roll),
        z + q * cos(yaw) - tx * sin(yaw),
      ];
    });
  }
  gem(b, x, y, z, r, c = 'jade', frame = 'gold', yaw = 0) {
    // A concentric bevel and a cut stone share the local frame, including
    // at the back of the map case. Project the cut lines onto its front.
    const cut = (paint, profile) =>
      this.skin(paint, b, profile.length, 4, (j, a) => {
        const [w, d] = profile[j],
          u = cos(a) * w,
          v = sin(a) * w;
        return [
          x + r * (cos(yaw) * u + sin(yaw) * d),
          y + 1.24 * r * v,
          z + r * (cos(yaw) * d - sin(yaw) * u),
          0.5 - v / (2 * profile[0][0]),
          0.5 + u / (2 * profile[0][0]),
        ];
      });
    cut(frame, [
      [1, -0.27],
      [1, 0.11],
      [0.9, 0.24],
      [0.68, 0.26],
    ]);
    this.surface('crystal', () =>
      cut(c, [
        [0.705, 0.24],
        [0.643, 0.36],
        [0.37, 0.56],
        [0.16, 0.59],
      ]),
    );
  }
  flower(b, x, y, z, r, yaw = 0, paint = 'coral') {
    const pos = (u, v, d) => [x + u * cos(yaw) + d * sin(yaw), y + v, z - u * sin(yaw) + d * cos(yaw)];
    for (let i = 0; i < 5; i++) {
      const a = (i * tau) / 5 + 0.24;
      this.ball(
        paint,
        b,
        ...pos(0.56 * r * sin(a), 0.56 * r * cos(a), 0),
        0.365 * r,
        0.54 * r,
        0.21 * r,
        -a,
        9,
        5,
        yaw,
      );
      this.ball(
        'sun',
        b,
        ...pos(0.345 * r * sin(a), 0.345 * r * cos(a), r * 0.18),
        0.054 * r,
        0.175 * r,
        0.05 * r,
        -a,
        6,
        4,
        yaw,
      );
    }
    this.ball('gold', b, ...pos(0, 0, 0.2 * r), r * 0.28, r * 0.28, r * 0.18, 0, 9, 5, yaw);
    this.ball(
      'white',
      b,
      ...pos(-0.05 * r, 0.07 * r, 0.345 * r),
      r * 0.099,
      r * 0.099,
      r * 0.08,
      0,
      7,
      4,
      yaw,
    );
  }
}
