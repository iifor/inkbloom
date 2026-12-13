import { Vector3, CatmullRomCurve3 } from 'three';
import { clamp, mix, blend, PI } from './forms.mjs';
// Surface nets. Weld digits into a palm, and fold the shoulder girdle and hips
// into the torso. All cells sharing a crossing share the same dual vertex.
export function sculpt(g, { box, step, field, paint, bind, tint, longitude, mirror = false }) {
  const first = g.p.length,
    offset = g.tri.length;
  const [x0, y0, z0, x1, y1, z1] = box;
  const [w, h, d] = [x1 - x0, y1 - y0, z1 - z0].map((r) => Math.ceil(r / step) + 1);
  const wh = w * h,
    v = new Float32Array(wh * d),
    ids = new Int32Array(v.length).fill(-1);
  for (let k = 0; k < d; k++)
    for (let j = 0; j < h; j++)
      for (let i = 0; i < w; i++) v[k * wh + j * w + i] = field(x0 + i * step, y0 + j * step, z0 + k * step);
  const corners = [0, 1, w, w + 1, wh, wh + 1, wh + w, wh + w + 1];
  const axes = [1, w, wh],
    edges = [];
  for (let c = 0; c < 8; c++)
    for (let l = 0; l < 3; l++)
      if (!(c & (1 << l))) edges.push([corners[c], corners[c] + axes[l], c & 1, (c & 2) >> 1, c >> 2, l]);
  for (let k = 0; k < d - 1; k++)
    for (let j = 0; j < h - 1; j++)
      for (let i = 0; i < w - 1; i++) {
        const cell = k * wh + j * w + i;
        if (corners.every((o) => v[cell + o] < 0 === v[cell] < 0)) continue;
        let x = 0,
          y = 0,
          z = 0,
          n = 0;
        for (const [a, b, dx, dy, dz, l] of edges) {
          const p = v[cell + a],
            q = v[cell + b];
          if (p < 0 === q < 0) continue;
          const t = p / (p - q);
          n++;
          x += dx + (l === 0 ? t : 0);
          y += dy + (l === 1 ? t : 0);
          z += dz + (l === 2 ? t : 0);
        }
        const pt = new Vector3(x0 + (i + x / n) * step, y0 + (j + y / n) * step, z0 + (k + z / n) * step);
        if (mirror) pt.x *= -1;
        ids[cell] = g.vertex(pt, paint, bind, tint(pt), longitude?.(pt) ?? 0.5 + 0.44 * Math.sin(17 * pt.z));
        for (let l = 0; l < 3; l++) {
          if (v[cell] < 0 === v[cell + axes[l]] < 0) continue;
          const a = axes[(l + 1) % 3],
            b = axes[(l + 2) % 3];
          const q = [ids[cell], ids[cell - a], ids[cell - a - b], ids[cell - b]];
          if (q.some((i) => !(i >= 0))) throw Error('Surface outside sculpt bounds');
          if (v[cell] > 0 !== mirror) q.reverse();
          g.face(q[0], q[1], q[2]);
          g.face(q[0], q[2], q[3]);
        }
      }
  // Relax the surface nets tangentially to remove the stair step highlights.
  const neighbors = g.p.slice(first).map(() => new Set());
  for (let i = offset; i < g.tri.length; i += 3)
    for (let j = 0; j < 3; j++) {
      const id = g.tri[i + j];
      neighbors[id - first].add(g.tri[i + ((j + 1) % 3)]).add(g.tri[i + ((j + 2) % 3)]);
    }
  for (const factor of [0.51, -0.37, 0.46]) {
    const delta = neighbors.map((set, k) => {
      const d = new Vector3();
      for (const i of set) d.add(g.p[i]);
      return set.size ? d.multiplyScalar(1 / set.size).sub(g.p[k + first]) : d;
    });
    for (const [k, v] of delta.entries()) g.p[k + first].addScaledVector(v, factor);
  }
  for (let i = first; i < g.p.length; i++) g.normals[i].set(0, 0, 0);
  for (let i = offset; i < g.tri.length; i += 3) {
    const a = g.tri[i],
      b = g.tri[i + 1],
      c = g.tri[i + 2];
    const n = g.p[b].clone().sub(g.p[a]).cross(g.p[c].clone().sub(g.p[a]));
    for (const k of [a, b, c]) g.normals[k].add(n);
  }
}
const union = (a, b, r) => Math.min(a, b) - r * 0.25 * Math.max(0, 1 - Math.abs(a - b) / r) ** 2;
const oval = (x, y, z, w, h, d) =>
  (Math.sqrt((x / w) ** 2 + (y / h) ** 2 + (z / d) ** 2) - 1) * Math.min(w, h, d);
function segment(x, y, z, a, b) {
  const u = b[0] - a[0],
    v = b[1] - a[1],
    w = b[2] - a[2];
  const dx = x - a[0],
    dy = y - a[1],
    dz = z - a[2],
    t = clamp((dx * u + dy * v + dz * w) / (u * u + v * v + w * w));
  return Math.sqrt((dx - t * u) ** 2 + (dy - t * v) ** 2 + (dz - t * w) ** 2) - mix(a[3], b[3], t);
}
export function hand(g, f, s, skin, forearm, wrist, arm) {
  const paths = [];
  for (const [i, len] of [0.163, 0.181, 0.165, 0.133].entries()) {
    const offset = 0.053 - i * 0.0475;
    const r = i === 3 ? 0.0186 : 0.02065,
      u = 1.429 - (i === 3 ? 0.023 : 0);
    paths.push([
      [u, 1.858, offset, r * 1.2],
      [u + 0.026, 1.866, offset, r],
      [u + len * 0.57, 1.852 - i * 0.005, offset + (1.3 - i) * 0.006, r * 0.98],
      [u + len * 0.84, 1.831 - i * 0.009, offset + (1.3 - i) * 0.008, r * 0.85],
      [u + len, 1.812 - i * 0.012, offset + (1.3 - i) * 0.009, r * 0.77],
    ]);
  }
  paths.push([
    [1.327, 1.853, 0.016, 0.051],
    [1.372, 1.836, 0.065, 0.041],
    [1.404, 1.812, 0.099, 0.031],
    [1.444, 1.793, 0.116, 0.026],
    [1.479, 1.783, 0.12, 0.022],
  ]);
  const field = (x, y, z) => {
    let a = oval(x - 1.378, y - 1.86, z + 0.018, 0.105, 0.046, 0.098);
    a = union(a, oval(x - 1.307, y - 1.86, z + 0.021, 0.108, 0.052, 0.067), 0.021);
    // The wrist narrows from the forearm continuously, even with the
    // bracer hidden. Join above the thumb pad while the hand is in bind pose.
    const t = clamp((x - 0.968) / 0.29),
      w = mix(0.109, 0.058, t),
      r = mix(0.109, 0.068, t);
    const limb =
      (Math.hypot((y - 1.87 + 0.01 * t) / w, (z + 0.024) / r, Math.max(0, 0.919 - x, x - 1.264) / w) - 1) * w;
    a = union(a, limb, 0.022);
    for (const path of paths) {
      if (z < path[0][2] - 0.103 || z > path.at(-1)[2] + 0.099) continue;
      for (let j = 0; j < 4; j++)
        a = union(a, segment(x, y, z, path[j], path[j + 1]), j === 0 ? 0.022 : 0.0035);
    }
    return a;
  };
  g.part('Hands');
  const side = s > 0 ? 'L' : 'R';
  const joint = (j, k) => ['Index', 'Middle', 'Ring', 'Little', 'Thumb'][j] + 'Finger' + k + '_' + side;
  g.controls ??= [];
  for (const [j, path] of paths.entries()) {
    for (let k = 1; k < 4; k++) {
      const [x, y, z] = path[k];
      g.controls.push({
        name: joint(j, k),
        parent: k === 1 ? wrist : joint(j, k - 1),
        at: [
          s * (0.319 + 0.953 * 1.245 + (x - 1.272) * (f ? 0.94 : 1.02)),
          1.0143 * 1.68 + 0.856 * 1.175 - 0.056 + y - 1.87,
          z,
        ],
        s,
        j,
        k,
      });
    }
  }
  function bindFinger(p) {
    const u = Math.abs(p.x);
    if (u < 1.17) return arm(p);
    if (u < 1.343) return blend(forearm, wrist, (u - 1.228) / 0.083);
    const j = p.z > 0.08 && p.y < 1.845 ? 4 : Math.max(0, Math.min(3, Math.round((0.053 - p.z) / 0.0475)));
    const path = paths[j];
    for (let k = 1; k <= 3; k++) {
      const r = k === 1 ? 0.023 : 0.013;
      const t = (u - path[k][0] + r) / (2 * r);
      if (t < 1) return blend(k === 1 ? wrist : joint(j, k - 1), joint(j, k), t);
    }
    return joint(j, 3);
  }
  g.names.push(...g.controls.slice(-15).map((c) => c.name));
  const first = g.p.length,
    begin = g.tri.length;
  sculpt(g, {
    box: [0.779, 1.719, -0.167, 1.651, 2.01, 0.165],
    step: 0.0075,
    field,
    paint: skin,
    mirror: s < 0,
    bind: bindFinger,
    tint: (p) => 0.38 + 0.203 * clamp((1.876 - p.y) * 18) + 0.277 * clamp((Math.abs(p.x) - 1.435) * 6),
  });
  // Split along one loop in the common surface for the editable source.
  const end = g.p.length,
    map = new Map(),
    sides = new Uint8Array(end - first);
  const boundary = (i) =>
    Math.abs(g.p[g.tri[i]].x) + Math.abs(g.p[g.tri[i + 1]].x) + Math.abs(g.p[g.tri[i + 2]].x) < 3 * 1.153;
  for (let i = begin; i < g.tri.length; i += 3) {
    const side = boundary(i) ? 1 : 2;
    for (let j = 0; j < 3; j++) sides[g.tri[i + j] - first] |= side;
  }
  g.wristSeams ??= [];
  g.part('Arms');
  for (let i = first; i < end; i++) {
    if (sides[i - first] === 1) g.regions[i] = g.region;
    if (sides[i - first] === 3) {
      const dup = g.vertex(g.p[i].clone(), skin, bindFinger, g.uv[2 * i + 1], g.uv[2 * i]);
      map.set(i, dup);
      g.wristSeams.push([i, dup]);
    }
  }
  for (let i = begin; i < g.tri.length; i += 3)
    if (boundary(i)) for (let j = 0; j < 3; j++) g.tri[i + j] = map.get(g.tri[i + j]) ?? g.tri[i + j];
  g.part('Hands');
  g.surface('nail', () => {
    for (const [j, path] of paths.entries()) {
      const [a, b] = path.slice(-2);
      // A thin bevel follows the actual curvature of the distal phalanx.
      // T is along the finger, N is the dorsal normal, B spans the nail.
      const begin = new Vector3(...a.slice(0, 3)),
        end = new Vector3(...b.slice(0, 3));
      const T = end.clone().sub(begin).normalize(),
        N = new Vector3(-T.y, T.x, 0).normalize();
      if (j === 4) N.applyAxisAngle(T, 0.47);
      const B = T.clone().cross(N);
      g.skin(
        skin,
        joint(j, 3),
        9,
        10,
        (row, angle, k) => {
          const v = row / 8,
            u = k / 5 - 1;
          const t = 0.133 + 0.901 * v;
          const r = mix(a[3], b[3], clamp(t));
          const w =
            (j === 4 ? 0.0154 : j === 3 ? 0.0102 : 0.0121) * (0.74 + 0.26 * Math.sin(Math.PI * v) ** 0.58);
          const across = u * w;
          const bevel = Math.min(1, (1 - Math.abs(u)) * 6, v * 10, (1 - v) * 10);
          const height = Math.sqrt(Math.max(0, r * r - across * across)) - 0.0013 + 0.0023 * bevel;
          const p = begin.clone().lerp(end, t).addScaledVector(B, across).addScaledVector(N, height);
          return [s * p.x, p.y, p.z, v, 0.5 + 0.47 * u];
        },
        false,
        false,
        s < 0,
      );
    }
  });
  if (!f) {
    g.part('Gloves');
    const cuff = ({ x }) => blend(forearm, wrist, (Math.abs(x) - 1.23) / 0.08);
    const sleeve = (c, rows) =>
      g.sweep(
        c,
        cuff,
        rows.map(([x, r, d, y = 1.859, z = -0.018]) => [s * x, y, z, r, d]),
        [0, 1, 0],
        20,
      );
    sleeve('leather', [
      [1.231, 0.072, 0.084],
      [1.299, 0.066, 0.095, 1.859, -0.013],
      [1.334, 0.066, 0.104, 1.857, -0.009],
      [1.353, 0.064, 0.108, 1.857, -0.009],
      [1.399, 0.058, 0.111],
      [1.433, 0.053, 0.109],
    ]);
    sleeve('russet', [
      [1.409, 0.059, 0.115],
      [1.435, 0.055, 0.111],
    ]);
    const thumb = (paint, rows) =>
      g.sweep(
        paint,
        bindFinger,
        rows.map(([x, y, z, r]) => [s * x, y, z, r]),
        [0, 1, 0],
        18,
      );
    thumb('leather', [
      [1.326, 1.859, 0.009, 0.061],
      [1.346, 1.848, 0.047, 0.061],
      [1.365, 1.839, 0.067, 0.054],
      [1.396, 1.819, 0.097, 0.039],
      [1.41, 1.809, 0.103, 0.032],
    ]);
    thumb('russet', [
      [1.391, 1.824, 0.09, 0.043],
      [1.402, 1.815, 0.1, 0.041],
      [1.411, 1.808, 0.105, 0.034],
    ]);
    thumb('gold', [
      [1.395, 1.821, 0.094, 0.044],
      [1.4, 1.817, 0.098, 0.043],
    ]);
    g.ball('tide', wrist, s * 1.354, 1.92, -0.02, 0.055, 0.009, 0.064, 0, 10, 5);
    g.ball('gold', wrist, s * 1.354, 1.931, -0.02, 0.031, 0.006, 0.033, 0, 4, 3);
  }
}
// The heel, metacarpus, pads and three toes are a single implicit
// surface. Place the only leg overlap inside the rigid ankle binding.
export function paws(g, rig, leg, coat, dark, bright, glow) {
  const { c, d, x, fore } = leg;
  const ankle = rig.rest[c],
    paw = rig.rest[d],
    z = paw[2];
  const point = (t) => ankle.map((v, k) => mix(v, paw[k], t));
  const joint = point(0.164);
  const toes = [-1, 0, 1].map((j) => ({
    j,
    x: j * 0.103,
    reach: j === 0 ? 0.221 : 0.191,
    width: j === 0 ? 0.067 : 0.061,
  }));
  // Use the same contact outlines for the recesses of the sole and
  // the warmer material at the centre of each weight-bearing pad.
  const pads = (u, w) => {
    const heel = Math.hypot(u / 0.108, (w - 0.046 - 0.034 * Math.cos(29 * u)) / 0.079);
    let r = heel;
    for (const t of toes) r = Math.min(r, Math.hypot((u - t.x) / 0.044, (w - t.reach + 0.008) / 0.062));
    return clamp((1.167 - r) / 0.539);
  };
  const field = (X, y, Z) => {
    const u = X - x,
      w = Z - z;
    let a = segment(X, y, Z, [...joint, 0.089], [x, 0.165, z - 0.006, 0.094]);
    a = union(a, oval(u, y - 0.131, w - 0.027, 0.134, 0.116, 0.161), 0.053);
    a = union(a, oval(u, y - 0.083, w - 0.054, 0.154, 0.087, 0.163), 0.042);
    for (const t of toes) {
      const tilt = t.j * 0.16,
        dx = u - t.x - tilt * (w - t.reach);
      const toe = oval(dx, y - (t.j ? 0.075 : 0.082), w - t.reach, t.width, t.j ? 0.083 : 0.092, 0.102);
      a = union(a, toe, 0.019 + 0.039 * clamp((0.26 - w) / 0.134));
    }
    // Rounded sole with distinct bearing surfaces at heel and pads.
    const floor = 0.001 + 0.018 * (1 - pads(u, w)) + 0.022 * clamp((w - 0.251) / 0.064);
    return -union(-a, y - floor, 0.012);
  };
  g.surface('paw', () =>
    sculpt(g, {
      box: [x - 0.194, -0.027, z - 0.179, x + 0.195, ankle[1] + 0.113, z + 0.361],
      step: 0.0108,
      field,
      paint: coat,
      bind: (p) =>
        blend(
          d,
          c,
          clamp((p.y - 0.12) / (0.137 + (fore ? 0 : 0.035))) ** 2 * clamp((z + 0.19 - p.z) / 0.131),
        ),
      tint: (p) =>
        mix(
          0.787 - 1.87 * p.y - 0.341 * (p.z - z),
          0.792 + 0.201 * pads(p.x - x, p.z - z),
          clamp((0.041 - p.y) / 0.025),
        ),
      longitude: (p) => 0.5 + (p.x - x) * 2.69,
    }),
  );
  // Roll the binding over the shaft. Place its bands edge to edge.
  const band = (paint, l, h, r0, r1) => {
    g.surface(paint === 'gold' ? 'gilt' : paint === bright ? 'anklet' : 'claw', () =>
      g.skin(
        paint,
        c,
        2,
        40,
        (j, a) => {
          const t = mix(l, h, j),
            r = mix(r0, r1, j);
          const [X, Y, Z] = point(t);
          const slope = (paw[2] - ankle[2]) / (ankle[1] - paw[1]);
          return [
            X + r * Math.sin(a),
            Y + slope * r * Math.cos(a),
            Z + r * Math.cos(a),
            paint === bright ? (t - 0.147) / 0.164 : 0.8 - t,
            0.5 + 0.47 * Math.sin(a),
          ];
        },
        false,
        true,
        true,
      ),
    );
  };
  for (const [key, l, h, w, r] of [
    [dark, 0.019, 0.063, 0.079, 0.116],
    [dark, 0.063, 0.109, 0.116, 0.122],
    ['gold', 0.109, 0.147, 0.122, 0.124],
    [bright, 0.147, 0.188, 0.124, 0.12],
    [bright, 0.188, 0.311, 0.12, 0.116],
    [glow, 0.311, 0.344, 0.116, 0.117],
    [dark, 0.344, 0.402, 0.117, 0.112],
    [dark, 0.402, 0.437, 0.112, 0.084],
  ])
    band(key, l, h, w, r);
  for (const { j, x: u, reach } of toes) {
    // Inset the claw in a raised nail fold. The tips follow the toe fan
    // and end above the pad plane, even as the paw rocks forward.
    const rows = [
      [0.066, 0.103, 0.017, 0.015],
      [0.086, 0.104, 0.031, 0.025],
      [0.105, 0.102, 0.032, 0.024],
      [0.119, 0.095, 0.027, 0.021],
      [0.137, 0.082, 0.02, 0.016],
      [0.149, 0.067, 0.011, 0.01],
      [0.157, 0.051, 0.004, 0.004],
      [0.159, 0.042, 0.0004, 0.0004],
    ];
    g.surface('claw', () =>
      g.skin(
        j ? bright : glow,
        d,
        rows.length,
        20,
        (k, a) => {
          const [q, y, width, height] = rows[k],
            u1 = Math.sin(a);
          return [
            x + u + j * q * 0.158 + width * u1,
            y - (j ? 0.008 : 0) + height * Math.cos(a),
            z + reach + q + (height * Math.cos(a) * k) / 5,
            1 - k / 7,
            0.5 + 0.484 * u1,
          ];
        },
        true,
        true,
        true,
      ),
    );
  }
}
export function haunches(g, f) {
  const surface = (vx, y, z) => {
    const x = Math.abs(vx);
    let a = oval(x, y - 1.111, z + 0.007, 0.341, 0.336, 0.942);
    a = union(a, oval(x, y - 1.14, z - 0.451, 0.408, 0.443, 0.419), 0.093);
    a = union(a, oval(x, y - 1.132, z + 0.624, 0.349, 0.341, 0.398), 0.13);
    a = union(a, oval(x - 0.264, y - 1.068, z - 0.492, 0.19, 0.353, 0.228), 0.116);
    a = union(a, oval(x - 0.263, y - 1.044, z + 0.617, 0.221, 0.393, 0.273), 0.139);
    for (const fore of [true, false]) {
      const X = fore ? 0.286 : 0.272;
      const knee = [X, fore ? 0.653 : 0.714, fore ? 0.337 : -0.362, 0.126];
      const hock = [X, fore ? 0.344 : 0.421, fore ? 0.549 : -0.755, 0.095];
      a = union(a, segment(x, y, z, [X, 1.07, fore ? 0.511 : -0.616, fore ? 0.163 : 0.201], knee), 0.098);
      a = union(a, segment(x, y, z, knee, hock), 0.062);
    }
    return a;
  };
  const bind = ({ x, y, z }) => {
    const side = x > 0 ? 'L' : 'R',
      fore = z > 0,
      limb = (fore ? 'Fore' : 'Hind') + side;
    const knee = fore ? 0.653 : 0.714,
      hock = fore ? 0.344 : 0.421;
    const limbW =
      clamp((1.376 - y) / 0.527) *
      clamp((Math.abs(x) - 0.043) / 0.136) *
      clamp((Math.abs(z) - 0.078) / 0.163);
    if (y < knee + 0.132)
      return y < (hock + knee) / 2
        ? blend(limb + 'Knee', limb + 'Hock', (hock + 0.112 - y) / 0.202)
        : blend(limb, limb + 'Knee', (knee + 0.132 - y) / 0.253);
    const back = blend('Spine', 'Chest', (z + 0.53) / 0.95);
    return { Spine: back.Spine * (1 - limbW), Chest: back.Chest * (1 - limbW), [limb]: limbW };
  };
  g.part('Body');
  sculpt(g, {
    box: [-0.561, 0.192, -1.129, 0.561, 1.686, 1.026],
    step: 0.026,
    field: surface,
    paint: 'ink',
    bind,
    tint: ({ y }) => (1.623 - y) / 1.41,
    longitude: ({ z }) => (z + 1.08) / 2.068,
  });
  // Project each ink stroke onto the same field and weights as the flank.
  // Use the tangent in the yz plane for tapered turns, even in the curl.
  g.part('Markings');
  for (const s of [-1, 1])
    for (const fore of [true, false]) {
      const z0 = fore ? 0.646 : -0.407;
      const bright = f ? 'rose' : 'wave',
        mid = f ? 'damson' : 'ocean',
        light = f ? 'flame' : 'foam';
      const brush = (color, path, lift = 0) => {
        const curve = new CatmullRomCurve3(path.map(([t, y, r]) => new Vector3(t, y, r)));
        const n = path.length * 5;
        g.skin(
          color,
          bind,
          5,
          n,
          (j, a, k) => {
            const q = k / n,
              p = curve.getPoint(q),
              d = curve.getTangent(q);
            const h = ((0.5 - j / 4) * 2 * Math.max(0.0006, p.z)) / Math.hypot(d.x, d.y);
            const z = z0 - (p.x - d.y * h),
              y = p.y + d.x * h;
            let lo = 0.116,
              hi = 0.536;
            for (let i = 0; i < 14; i++) {
              const mid = (lo + hi) * 0.5;
              if (surface(mid, y, z) > 0) hi = mid;
              else lo = mid;
            }
            return [s * (hi + 0.005 + lift), y, z, 0.88 - 0.76 * q, 0.09 + (0.82 * j) / 4];
          },
          false,
          false,
          s > 0,
        );
      };
      brush(mid, [
        [0.008, 1.246, 0.001],
        [0.102, 1.147, 0.023],
        [0.238, 1.127, 0.039],
        [0.338, 1.191, 0.019],
        [0.382, 1.264, 0.001],
      ]);
      brush(
        bright,
        f
          ? [
              [0.012, 1.156, 0.001],
              [0.123, 1.053, 0.026],
              [0.211, 1.032, 0.039],
              [0.309, 1.067, 0.031],
              [0.419, 1.161, 0.001],
            ]
          : [
              [0.013, 1.105, 0.001],
              [0.121, 1.017, 0.024],
              [0.245, 1.025, 0.038],
              [0.348, 1.097, 0.022],
              [0.411, 1.119, 0.001],
            ],
      );
      brush(
        light,
        [
          [0.118, 1.052, 0.001],
          [0.217, 1.037, 0.009],
          [0.28, 1.052, 0.001],
        ],
        0.005,
      );
      brush(
        bright,
        [
          [0.107, 1.233, 0.002],
          [0.193, 1.19, 0.019],
          [0.252, 1.224, 0.021],
          [0.277, 1.299, 0.001],
        ],
        0.001,
      );
      brush(
        light,
        [
          [0.146, 1.27, 0.001],
          [0.171, 1.261, 0.024],
          [0.194, 1.268, 0.001],
        ],
        0.002,
      );
      brush(mid, [
        [0.025, 0.972, 0.001],
        [0.095, 0.922, 0.019],
        [0.168, 0.915, 0.026],
        [0.271, 0.95, 0.001],
      ]);
    }
}
