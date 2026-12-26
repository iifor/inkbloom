import { Vector3 } from 'three';
import { blend, sin, cos, clamp, mix } from './forms.mjs';
const bell = (x) => Math.exp(-x * x);
const smooth = (x) => clamp(x) ** 2 * (3 - 2 * clamp(x));
const spot = (x, y, w, h) => bell(x / w) * bell(y / h);

import { angles, headWeight } from './jaw.mjs';

// Preserve the temple and sideburn. Tuck the rest of the hair behind
// the pinna instead of allowing a sharp lock across the ear canal.
export function tuck(p, tag) {
  if (tag !== 'HairBase' && tag !== 'Fringe') return;
  const x = Math.abs(p.x);
  const w = smooth((x - 0.307) / 0.142) * smooth((2.666 - p.y) / 0.218) * smooth((p.y - 2.119) / 0.175);
  const rear = smooth((0.218 - p.z) / 0.154);
  p.z -= 0.128 * w * rear * smooth((p.z + 0.385) / 0.341);
  p.x *= 1 - w * (0.066 * rear + 0.207 * (1 - rear));
  // Keep the temple clear even where the front and back locks meet.
  const tuckIn = spot(p.y - 2.489, p.z - 0.123, 0.098, 0.091);
  p.x *= 1 - 0.266 * tuckIn * smooth((Math.abs(p.x) - 0.303) / 0.112);
}

// Interpolate the unevenly spaced section measurements without rounding
// away the armpit or the inner elbow.
function section(profile, u) {
  const i = Math.max(
    0,
    Math.min(
      profile.length - 2,
      profile.findLastIndex((p) => p[0] <= u),
    ),
  );
  const a = profile[i],
    b = profile[i + 1],
    p = profile[Math.max(0, i - 1)],
    q = profile[Math.min(profile.length - 1, i + 2)];
  const span = b[0] - a[0],
    t = clamp((u - a[0]) / span);
  return a.map(
    (v, k) =>
      mix(v, b[k], smooth(t)) +
      span * t * (1 - t) * (((1 - t) * (b[k] - p[k])) / (b[0] - p[0]) - (t * (q[k] - v)) / (q[0] - a[0])),
  );
}
function dense(profile, n) {
  return Array.from({ length: n }, (_, i) =>
    section(profile, mix(profile[0][0], profile.at(-1)[0], i / (n - 1))),
  );
}

// Draw two leg tubes up to a shared inseam. Continue each outer arc
// around one half of the waist instead of capping the hips across the thighs.
export function trousers(g, f) {
  g.part('Trousers');
  const cloth = f ? 'midnight' : 'trouser';
  const profile = [
    [0.382, 0.105, 0.109, -0.018, 0.264],
    [0.461, 0.122, 0.129, -0.011, 0.264],
    [0.492, 0.132, 0.143, 0.003, 0.264],
    [0.524, 0.139, 0.15, 0.015, 0.264],
    [0.545, 0.14, 0.151, 0.016, 0.264],
    [0.566, 0.138, 0.146, 0.011, 0.264],
    [0.593, 0.142, 0.152, 0.005, 0.264],
    [0.649, f ? 0.145 : 0.178, 0.177, 0.002, 0.264],
    [0.752, f ? 0.153 : 0.173, 0.169, -0.022, 0.242],
    [0.831, f ? 0.149 : 0.158, 0.142, -0.034, 0.222],
    [0.88, 0.154, 0.135, -0.038, 0.202],
  ];
  const insert = (x, y, z) => {
    const side = x > 0 ? '_L' : '_R';
    const pelvis = smooth((y - 0.841) / 0.28);
    const left = smooth((x + 0.086) / 0.172);
    const bind =
      y < 0.841
        ? blend('LowerLeg' + side, 'UpperLeg' + side, smooth((y - 0.447) / 0.196))
        : { Hips: pelvis, UpperLeg_L: (1 - pelvis) * left, UpperLeg_R: (1 - pelvis) * (1 - left) };
    return g.vertex(new Vector3(x, y, z), cloth, bind, 0.938 - 1.023 * (y - 0.382), 0.5 + 1.16 * x);
  };
  const join = (lo, hi, s, close = false) => {
    const face = (a, b, c) => (s === 1 ? g.face(a, b, c) : g.face(a, c, b));
    for (let i = 0; i < (close ? lo.length : lo.length - 1); i++) {
      const j = (i + 1) % lo.length;
      face(lo[i], lo[j], hi[i]);
      face(hi[i], lo[j], hi[j]);
    }
  };
  const band = [
    [0.978, 0.333, 0.136, -0.039],
    [1.018, 0.304, 0.16, -0.037],
    [1.074, 0.281, 0.156, -0.028],
    [1.12, 0.249, 0.153, -0.024],
  ];
  const front = band.map(([y, w, d, z]) => insert(0, y, z + d));
  const back = band.map(([y, w, d, z]) => insert(0, y, z - d));
  const seam = Array.from({ length: 7 }, (_, i) => {
    const t = (i - 3) / 4;
    return insert(0, 0.936 + 0.042 * t * t, -0.039 + 0.136 * t);
  });
  const lower = dense(profile, 28);
  for (const s of [-1, 1]) {
    let last;
    for (const [y, w, d, z, x] of lower) {
      const ring = Array.from({ length: 40 }, (_, i) => {
        const a = ((i - 4) * Math.PI) / 20;
        return insert(s * (x - w * cos(a)), y, z + d * sin(a));
      });
      if (last) join(last, ring, s, true);
      last = ring;
    }
    for (const [row, [y, w, d, z]] of band.entries()) {
      const ring = Array.from({ length: 33 }, (_, i) => {
        if (i === 0) return front[row];
        if (i === 32) return back[row];
        const a = (i * Math.PI) / 32;
        return insert(s * w * sin(a), y - (row === 0 ? 0.038 * sin(a) ** 2 : 0), z + d * cos(a));
      });
      if (!row) join(last, [...ring, ...seam], s, true);
      else join(last, ring, s);
      last = ring;
    }
  }
}

export function torso(g, f, skin, coat, trunk) {
  g.part('Neck');
  const base = [
    [1.872, 0.247, 0.167, -0.024],
    [1.961, 0.197, 0.148, -0.036],
    [2.005, 0.155, 0.129, -0.027],
    [2.043, 0.127, 0.116, -0.016],
    [2.082, f ? 0.109 : 0.105, 0.101, -0.014],
  ];
  // Start carrying the skull through the whole column. Concentrating the
  // change at the jaw crease inverts short triangles during a forward roll.
  const bind = ({ y }) => {
    const torso = 1 - smooth((y - 1.919) / 0.127);
    const head = headWeight(y);
    return { Torso: torso, Neck: 1 - torso - head, Head: head };
  };
  const sections = dense(base, 29);
  g.neckTop = g.p.length + (sections.length - 1) * (angles.length - 1);
  g.surface('throat', () =>
    g.skin(
      skin,
      bind,
      sections.length,
      angles.length - 1,
      (j, t, i) => {
        const a = angles[i],
          [y, w, d, off] = sections[j],
          x = i ? w * sin(a) : 0,
          z = off + d * cos(a);
        const u = Math.abs(sin(a)),
          v = (y - 1.974) / 0.227;
        const sternomastoid =
          bell((u - 0.148 - 0.926 * v) / 0.164) * bell((v - 0.528) / 0.482) * smooth((cos(a) + 0.16) / 0.57);
        const throat = spot(x, y - 2.079, 0.027, 0.022) * smooth(cos(a));
        const flare = (f ? 0.894 : 1.055) + (f ? 0.036 : 0.061) * sternomastoid;
        const notch = bell(x / 0.034) * bell((y - 2.018) / 0.036) * smooth(cos(a));
        return [
          x * flare,
          y,
          z * flare + 0.004 * sternomastoid + (f ? 0.002 : 0.009) * throat - 0.009 * notch,
          (2.082 - y) / 0.21,
          0.5 + 0.47 * sin(a),
        ];
      },
      false,
    ),
  );
  g.part('Coat');
  const chest = [
    [1.02, 0.323, 0.242, -0.029],
    [1.255, 0.292, 0.213, -0.026],
    [1.41, 0.301, 0.214, -0.021],
    [1.63, f ? 0.334 : 0.36, 0.238, -0.006],
    [1.781, 0.371, 0.247, 0],
    [1.846, 0.376, 0.242, 0],
    [1.931, 0.314, 0.193, 0],
    [1.964, 0.253, 0.165, 0],
  ];
  const collarWeight = ({ y }) => blend('Torso', 'Neck', smooth((y - 1.971) / 0.095));
  g.rings(
    coat,
    ({ x, y, z }) => (y > 1.955 ? collarWeight({ y }) : trunk({ x, y, z })),
    dense(chest, 57),
    72,
    ([x, y, z], a) => {
      const clavicle = bell((y - 1.92 - 0.037 * Math.abs(sin(a))) / 0.022) * smooth(cos(a));
      const slope = smooth((y - 1.855) / 0.149);
      return [x * (1 + 0.049 * slope), y + 0.009 * slope, z + 0.009 * clavicle - 0.004 * slope];
    },
    false,
  );
  // Mandarin stand collar. Lift the back at the nape and let the two
  // fronts dip at the sternal notch. The rolled lip turns back into
  // the shirt so there is no open edge when the mantle is unequipped.
  const edge = f ? 'wine' : 'tide';
  const seam = g.p.length - 72;
  const rows = [
    [1.97, 0.26, 0.165, coat],
    [1.979, 0.229, 0.16, coat],
    [1.987, 0.205, 0.155, edge],
    [1.994, 0.193, 0.15, edge],
    [2.009, 0.176, 0.146, edge],
    [2.031, 0.159, 0.14, edge],
    [2.041, 0.156, 0.139, 'gold'],
    [2.046, 0.155, 0.138, edge],
    [2.054, 0.154, 0.137, edge],
    [2.059, 0.151, 0.133, edge],
    [2.059, 0.14, 0.119, edge],
    [2.048, 0.108, 0.089, edge],
  ];
  const rim = (j, a) => {
    if (!j) {
      const p = g.p[seam + Math.round((72 * a) / (2 * Math.PI))];
      return [p.x, p.y, p.z, 0.11];
    }
    const [y, w, d] = rows[j],
      front = Math.max(0, cos(a));
    const slit = bell(sin(a) / 0.225) * front;
    const top = smooth((y - 1.962) / 0.085);
    return [
      (w - (f ? 0.019 : 0.003) * top) * sin(a),
      y + top * (0.008 - 0.015 * front - 0.016 * slit),
      (d - (f ? 0.008 : 0) * top) * cos(a) - 0.009 * top,
      0.69 - 0.4 * top,
    ];
  };
  g.neckSeams = [];
  for (let i = 0; i < rows.length - 1; i++) {
    const k = g.p.length;
    for (let j = 0; j < 72; j++) g.neckSeams.push([k - 72 + j, k + j]);
    g.skin(rows[i][3], collarWeight, 2, 72, (j, a) => rim(i + j, a), false);
  }
  g.gem(collarWeight, 0, 2.009, 0.148, 0.029, f ? 'coral' : 'jade', 'gold');
}

// Displace the fitted shirt and trim together. A shallow sternum, the
// lower pectoral border, ribcage and latissimus give a readable V in profile.
export function cut(p, tag, f) {
  if (!['Coat', 'Scroll', 'Lapel', 'Mantle'].includes(tag) || p.y < 1.244 || p.y > 2.001) return;
  const { y, z } = p,
    x = Math.abs(p.x);
  const w = smooth((y - 1.244) / 0.179) * smooth((2.001 - y) / 0.154);
  const front = smooth((z - 0.005) / 0.146);
  const side = bell((y - 1.716) / 0.199),
    waist = bell((y - 1.368) / 0.124);
  const width = f ? 0.033 * side - 0.037 * waist : 0.091 * side - 0.021 * waist;
  const pec = spot(x - 0.159, y - 1.768, 0.144, 0.095);
  const seam = bell((y - 1.666 - 0.067 * x) / 0.021) * bell((x - 0.164) / 0.146);
  const rib = spot(x - 0.151, y - 1.608, 0.104, 0.088);
  const spine = spot(x, y - 1.723, 0.049, 0.213);
  const depth = f ? 0.018 * pec - 0.004 * seam : 0.046 * pec - 0.011 * seam + 0.015 * rib - 0.012 * spine;
  const k = tag === 'Mantle' ? 0.45 : 1;
  p.x *= 1 + w * width * k;
  p.z += w * k * (front * depth - (1 - front) * smooth(-z / 0.155) * (0.018 * side - 0.014 * spine));
}

// Construct the upper arm on a single radial grid. +Z is anterior, +Y
// points out towards the deltoid in bind pose. The bracer covers the join
// to the implicit hand and wrist mesh.
export function athleticArm(g, s, skin, arm, sleeve) {
  g.part('Sleeves');
  sleeve('teal', arm, [
    [0.17, 0.086],
    [0.26, 0.159],
    [0.329, 0.191],
    [0.387, 0.194],
    [0.425, 0.18],
    [0.473, 0.17],
    [0.491, 0.166],
  ]);
  sleeve('tide', arm, [
    [0.438, 0.18],
    [0.457, 0.182],
    [0.486, 0.176],
    [0.5, 0.168],
  ]);
  sleeve('jade', arm, [
    [0.45, 0.184],
    [0.472, 0.182],
  ]);
  sleeve('gold', arm, [
    [0.472, 0.182],
    [0.481, 0.18],
  ]);
  g.part('Arms');
  const profile = [
    [0.337, 0.106, 0.124],
    [0.453, 0.157, 0.154],
    [0.509, 0.154, 0.152],
    [0.574, 0.137, 0.154],
    [0.666, 0.132, 0.159],
    [0.749, 0.114, 0.128],
    [0.802, 0.108, 0.103],
    [0.841, 0.116, 0.109],
    [0.88, 0.117, 0.114],
    [0.938, 0.124, 0.119],
    [0.987, 0.118, 0.116],
    [1.043, 0.102, 0.102],
    [1.105, 0.083, 0.085],
  ];
  const rows = dense(profile, 62);
  g.surface('muscle', () =>
    g.skin(
      skin,
      arm,
      rows.length,
      44,
      (j, a) => {
        const [u, w, d] = rows[j],
          lateral = sin(a),
          front = cos(a);
        const bulge = (x, width, direction, power = 2) =>
          bell((u - x) / width) * Math.max(0, direction) ** power;
        const deltoid = bulge(0.486 + 0.048 * lateral, 0.071, lateral);
        const biceps = bulge(0.638, 0.109, front);
        const triceps = bulge(0.612, 0.13, -front + 0.25 * lateral);
        const groove = bulge(0.657, 0.124, lateral) * bell((front - 0.29) / 0.27);
        const crease = bulge(0.817 - 0.019 * lateral, 0.019, front);
        const ulna = bulge(0.835, 0.041, -front);
        const radial = bulge(0.921, 0.089, lateral + 0.325 * front);
        const k =
          1 +
          0.092 * deltoid +
          0.179 * biceps +
          0.116 * triceps -
          0.102 * groove -
          0.103 * crease +
          0.092 * ulna +
          0.116 * radial;
        return [
          s * u,
          1.87 + w * lateral * k,
          -0.025 + d * front * k - 0.01 * bell((u - 0.79) / 0.076),
          (u - 0.33) / 0.79,
          0.5 + 0.47 * front,
        ];
      },
      true,
      true,
      s > 0,
    ),
  );
}
