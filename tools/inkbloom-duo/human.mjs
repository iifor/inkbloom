import { saveFitted } from './settle.mjs';
import { angles, pinna, ease, joinJaw } from './jaw.mjs';
import { trousers, torso, cut, tuck, athleticArm } from './anatomy.mjs';
import { addSleeve, addFinery } from './finery.mjs';
import { polishLocks } from './hair-finish.mjs';
import { tresses } from './tresses.mjs';
import { rigGarments } from './drape.mjs';
import { tailor } from './proportion.mjs';
import { sculptPortrait, headPoint } from './faces.mjs';
import { bindSecondary } from './secondary.mjs';
import { Form, colors, sides, sin, cos, PI, abs, sqrt, mix, clamp, blend, min, max } from './forms.mjs';
import { hand as handMesh } from './sculpt.mjs';
import { saveModel, joints } from './rig.mjs';
const head = 'Head',
  chest = 'Torso',
  waist = 'Abdomen',
  pelvis = 'Hips';
function face(g, f) {
  g.part('Face');
  const skin = f ? 'skin' : 'tan',
    hair = f ? 'plum' : 'hair',
    locks = f ? 'cherry' : 'lock',
    gleam = f ? 'berry' : 'shine';
  const m = (...a) => g.ball(a[0], head, ...a.slice(1)),
    lock = (c, p, axis, n) => g.sweep(c, head, p, axis, n);
  // Project the eye artwork and facial washes onto the same sculpted surface.
  // The short nose, lip and cheekbones are part of the uninterrupted face.
  const profile = [
    [2.081, 0.026, 0.029, 0.271],
    [2.094, f ? 0.086 : 0.103, 0.127, 0.234],
    [2.129, f ? 0.152 : 0.192, 0.244, 0.165],
    [2.194, f ? 0.247 : 0.274, 0.319, 0.116],
    [2.284, f ? 0.343 : 0.363, 0.385, 0.071],
    [2.403, f ? 0.42 : 0.434, 0.433, 0.041],
    [2.56, 0.475, 0.459, 0.022],
    [2.722, 0.47, 0.44, 0.014],
    [2.86, 0.431, 0.405, 0],
    [3.014, 0.313, 0.306, 0],
    [3.083, 0.116, 0.155, 0],
  ];
  const cross = (y) => {
    const i = profile.findLastIndex((p) => p[0] <= y),
      a = profile[i],
      b = profile[min(i + 1, profile.length - 1)];
    if (a === b) return a.slice(1);
    const prev = profile[max(0, i - 1)],
      next = profile[min(i + 2, profile.length - 1)],
      d = b[0] - a[0],
      t = (y - a[0]) / d;
    return [1, 2, 3].map(
      (k) =>
        mix(a[k], b[k], t * t * (3 - 2 * t)) +
        d *
          t *
          (1 - t) *
          (((1 - t) * (b[k] - prev[k])) / (b[0] - prev[0]) - (t * (next[k] - a[k])) / (next[0] - a[0])),
    );
  };
  const bell = (x, y) => Math.exp(-x * x - y * y);
  // Separate the glabella, the bridge and the upturned tip in profile.
  // The mouth and eyebrows sample the identical surface on every expression.
  const relief = (x, y) => {
    const a = abs(x),
      bulge = (w, h, cy, cx = 0) => bell((a - cx) / w, (y - cy) / h);
    const brow = (f ? 0.011 : 0.018) * bulge(0.123, 0.057, 2.594, 0.18);
    const orbit = -(f ? 0.011 : 0.015) * bulge(0.138, 0.079, 2.484, 0.174);
    const cheek =
      (f ? 0.019 : 0.015) * bulge(0.141, 0.079, 2.371, 0.254) +
      0.008 * bulge(0.099, 0.068, 2.315, 0.17) -
      (f ? 0.003 : 0.008) * bulge(0.058, 0.084, 2.302, 0.317);
    const nose =
      (f ? 0.046 : 0.057) * bulge(0.035, 0.032, 2.342) +
      (f ? 0.026 : 0.034) * bulge(0.043, 0.098, 2.408) +
      0.008 * bulge(0.018, 0.013, 2.326, 0.033) -
      0.004 * bulge(0.026, 0.016, 2.306);
    const lips =
      0.012 * bulge(0.081, 0.019, 2.25) +
      0.01 * bulge(0.072, 0.013, 2.224) -
      0.006 * bulge(0.069, 0.015, 2.196);
    const chin = 0.01 * bulge(0.095, 0.029, 2.153) - (f ? 0.004 : 0.008) * bulge(0.112, 0.081, 2.273, 0.251);
    return brow + orbit + cheek + nose + lips + chin;
  };
  const cheek = (x, y) => {
    const [w, d, z] = cross(y);
    return z + d * sqrt(max(0, 1 - (x / w) ** 2)) + relief(x, y);
  };
  // Densify just the feature band. UVs reference local x and y before fitting.
  const rows = [
    ...Array.from({ length: 77 }, (_, i) => 2.196 + i * 0.006),
    2.674,
    2.692,
    2.74,
    2.802,
    2.86,
    2.94,
    3.014,
    3.063,
    3.083,
  ];
  g.portraitStart = g.p.length;
  g.portraitRows = rows.length;
  g.surface('portrait', () =>
    g.skin(
      skin,
      head,
      rows.length,
      angles.length - 1,
      (j, t, i) => {
        const a = angles[i],
          l = Math.abs(a);
        const lift =
          (0.067 * ease((l - 0.53) / 1.12) + 0.098 * ease((l - 1.5) / 1.32)) *
          (1 - ease((rows[j] - 2.196) / 0.4));
        const y = rows[j] + lift,
          [w, d, z] = cross(y),
          x = w * sin(a);
        return pinna(a, x, y, z + d * cos(a) + ease(cos(a) / 0.43) * relief(x, y), f);
      },
      false,
      false,
    ),
  );
  const top = g.p.length - angles.length;
  for (let i = 1; i < angles.length - 2; i++) g.face(top, top + i, top + i + 1);
  for (const s of sides) {
    if (f) {
      g.part('Ornaments');
      m('gold', s * 0.435, 2.33, 0.114, 0.025, 0.025, 0.023, 0, 16, 8);
      m('mint', s * 0.454, 2.331, 0.117, 0.011, 0.015, 0.013, 0, 12, 6);
      lock('gold', [
        [s * 0.424, 2.33, 0.113, 0.009],
        [s * 0.458, 2.319, 0.119, 0.009],
        [s * 0.476, 2.301, 0.156, 0.009],
        [s * 0.487, 2.296, 0.192, 0.011],
        [s * 0.504, 2.284, 0.229, 0.008],
        [s * 0.508, 2.222, 0.244, 0.008],
      ]);
      m('gold', s * 0.504, 2.284, 0.229, 0.03, 0.032, 0.025, 0, 12, 6);
      g.gem(head, s * 0.508, 2.199, 0.244, 0.047, 'mint');
      g.part('Face');
    }
    g.part('Features');
    const start = g.p.length;
    // Almond-shaped sclera. The iris and catchlights occupy a single curved
    // patch so blinking cannot expose stacked spheres at grazing angles.
    const eye = (t, r) => {
      const x = s * (0.188 + t * (f ? 0.132 : 0.133));
      const arch = max(0.0002, 1 - t * t) ** (f ? 0.675 : 0.754);
      const top = (f ? 0.075 : 0.056) * (1 + 0.153 * t - 0.079 * t * t),
        bottom = (f ? 0.066 : 0.051) * (1 - 0.041 * t);
      const y = 2.471 + (f ? 0.013 : 0.02) * t + mix(-bottom, top, r) * arch;
      const h = cheek(x, y) + 0.0053 + 0.0108 * arch * (1 - (2 * r - 1) ** 2);
      return [x, y, h];
    };

    g.surface(f ? 'lagoon' : 'citrine', () =>
      g.skin(
        f ? 'sea' : 'amber',
        'Lids',
        15,
        32,
        (j, a, i) => {
          const [x, y, z] = eye(i / 16 - 1, j / 14);
          return [x, y, z, 0.5 - (y - 2.472) / 0.249, 0.5 + (x - s * (f ? 0.181 : 0.177)) / 0.326];
        },
        false,
        false,
        s < 0,
      ),
    );
    const stroke = (points, color = 'line') =>
      lock(
        color,
        points.map(([x, y, w, z]) => [x, y, z ?? cheek(x, y) + 0.0061, w, w * 0.58]),
        [0, 1, 0],
        9,
      );
    const outline = (t, r, w) => {
      const [x, y, z] = eye(t, r);
      return [x, y, w, z + 0.0019];
    };
    stroke([
      ...Array.from({ length: 25 }, (_, i) => {
        const k = i / 24;
        return outline(
          k * 2 - 1,
          1,
          0.001 +
            (f ? 0.007 + 0.009 * k : 0.0056 + 0.0091 * k) * sin(PI * k) ** 0.59 +
            (f ? 0.005 : 0.003) * k,
        );
      }),
      [s * (f ? 0.341 : 0.337), f ? 2.504 : 2.5, f ? 0.004 : 0.003],
      [s * (f ? 0.357 : 0.354), f ? 2.522 : 2.508, 0.0007],
    ]);
    // Taper the outer corner into the lid instead of ending at a blunt rim.
    if (f)
      stroke([
        outline(0.51, 1, 0.0028),
        outline(0.73, 1, 0.006),
        [s * 0.331, 2.54, 0.003],
        [s * 0.355, 2.559, 0.0004],
      ]);
    stroke([outline(-0.94, 0, 0.0007), outline(-0.67, 0, 0.0023), outline(-0.36, 0, 0.0012)], 'umber');
    stroke(
      Array.from({ length: 11 }, (_, i) => outline(0.12 + 0.088 * i, 0, 0.0008 + 0.0036 * (i / 10) ** 1.3)),
      'umber',
    );
    if (f) {
      stroke([
        outline(0.49, 1, 0.009),
        outline(0.79, 1, 0.014),
        [s * 0.324, 2.545, 0.008],
        [s * 0.35, 2.559, 0.004],
        [s * 0.365, 2.576, 0.0004],
      ]);
      stroke([outline(0.78, 1, 0.007), [s * 0.319, 2.53, 0.007], [s * 0.359, 2.542, 0.0005]]);
      stroke([outline(0.533, 1, 0.003), [s * 0.285, 2.573, 0.0035], [s * 0.303, 2.592, 0.00035]]);
      for (const k of [0.61, 0.76])
        stroke([outline(k, 0, 0.002), [s * (0.207 + k * 0.14), 2.391 + k * 0.041, 0.00045]], 'umber');
    }
    for (let i = start; i < g.p.length; i++) g.bones[i * 4] = g.names.indexOf('Lids');
    // A separate closed eyelid comes forward only at the bottom of the blink.
    const last = g.p.length;
    stroke(
      Array.from({ length: 17 }, (_, i) => {
        const u = i / 16,
          x = s * (0.051 + 0.29 * u),
          y = 2.463 + 0.035 * u - 0.024 * sin(PI * u);
        return [x, y, 0.001 + 0.009 * sin(PI * u) ** 0.65, cheek(x, y) + 0.0128];
      }),
    );
    for (let i = last; i < g.p.length; i++) g.bones[i * 4] = g.names.indexOf('Blink');
    // The male brow has a long, straight lower edge and a swept point.
    // The female arch thins from the middle toward the temple.
    const brow = f
      ? [
          [0.074, 2.622, 0.002],
          [0.116, 2.635, 0.008],
          [0.179, 2.648, 0.01],
          [0.237, 2.65, 0.009],
          [0.282, 2.638, 0.005],
          [0.325, 2.615, 0.0006],
        ]
      : [
          [0.063, 2.593, 0.003],
          [0.087, 2.599, 0.009],
          [0.131, 2.604, 0.0108],
          [0.208, 2.624, 0.0123],
          [0.263, 2.641, 0.0095],
          [0.309, 2.65, 0.005],
          [0.357, 2.643, 0.0005],
        ];
    stroke(
      brow.map(([x, y, r]) => [s * x, y, r]),
      hair,
    );
    if (!f)
      stroke(
        [
          [s * 0.217, 2.633, 0.001],
          [s * 0.253, 2.64, 0.003],
          [s * 0.304, 2.654, 0.0004],
        ],
        hair,
      );
    g.part('Face');
  }
  sculptPortrait(g, f, cheek);
  g.part('HairBase');
  // Sculpted cap with a high forehead and a dropped nape.
  const cap = (j, a) => {
    const edge = 0.337 - (f ? 1.34 : 0.954) * clamp((0.82 - cos(a)) / 0.87);
    const tucked = edge + (0.397 + (f ? 0.167 : 0)) * Math.exp(-(((cos(a) - 0.299) / 0.32) ** 2));
    const t = mix(tucked, 1.54, j / 13),
      ripple = 1 + 0.011 * cos(13 * a + t * 2);
    return [
      0.548 * sin(a) * cos(t) * ripple,
      2.609 + 0.573 * sin(t),
      -0.042 + 0.548 * cos(a) * cos(t) * ripple,
    ];
  };
  g.skin(hair, head, 14, 88, cap, false);
  // Turn the lower edge into the scalp instead of showing an open backface.
  g.skin(
    hair,
    head,
    5,
    88,
    (j, a) => {
      const [x, y, z] = cap(0, a),
        t = (4 - j) / 4;
      return [x * (1 - 0.59 * t), y + 0.087 * t, z * (1 - 0.67 * t)];
    },
    false,
  );
  for (const s of sides) {
    for (let i = 0; i < 6; i++) {
      const a = s * (1.354 + i * 0.318),
        r = 0.538;
      const strand = (radius, y, w, d, offset = 0) => [
        radius * sin(a + offset * s),
        y,
        radius * cos(a + offset * s) - 0.056,
        w,
        d,
      ];
      lock(
        i % 3 === 1 ? locks : hair,
        [
          strand(0.21, 3.118, 0.083, 0.06, -0.27),
          strand(0.456, 2.956, 0.138, 0.091, -0.135),
          strand(r, 2.681, 0.141, 0.078, -0.162),
          strand(f ? 0.53 : 0.5, 2.425, 0.122, 0.082, 0.167),
          strand(f ? 0.49 : 0.501, f ? 2.23 : 2.402, 0.084, 0.053, 0.143),
          strand(f ? 0.407 : 0.588, (f ? 2.083 : 2.253) + 0.051 * sin(4 * a), 0.005, 0.005, 0.07),
        ],
        [cos(a), 0, -sin(a)],
        8,
      );
    }
    lock(hair, [
      [s * 0.29, 3.009, 0.237, 0.126, 0.115],
      [s * 0.408, 2.793, 0.313, 0.128, 0.076],
      [s * 0.429, 2.534, 0.257, 0.086, 0.064],
      [s * 0.403, 2.37, 0.253, 0.038, 0.029],
      [s * (f ? 0.367 : 0.401), f ? 2.203 : 2.298, 0.254, 0.003, 0.004],
    ]);
  }
  if (f) {
    for (const s of sides) {
      const side = (a) => a.map(([x, ...t]) => [s * x, ...t]);
      g.part('HairUp');
      m('gold', s * 0.443, 2.994, -0.154, 0.198, 0.182, 0.17);
      m(hair, s * 0.525, 3.034, -0.162, 0.215, 0.232, 0.207, 0.2 * s, 16, 9);
      lock(
        locks,
        side([
          [0.421, 2.9, -0.048, 0.049],
          [0.542, 2.926, 0.037, 0.071],
          [0.637, 3.046, 0.004, 0.076],
          [0.632, 3.183, -0.09, 0.068],
          [0.548, 3.224, -0.206, 0.042],
        ]),
        [1, 0, 1],
      );
      lock(
        'gold',
        side([
          [0.364, 3.033, -0.051, 0.011],
          [0.414, 3.192, -0.037, 0.014],
          [0.573, 3.227, -0.046, 0.012],
          [0.679, 3.123, -0.012, 0.009],
          [0.681, 3.024, 0.003, 0.008],
          [0.614, 2.945, 0.018, 0.007],
        ]),
      );
      g.part('Ornaments');
      lock(
        'jade',
        side([
          [0.447, 3.046, 0.167, 0.059, 0.024],
          [0.594, 2.981, 0.156, 0.07, 0.023],
          [0.69, 2.873, 0.092, 0.04, 0.018],
          [0.719, 2.768, 0.047, 0.004, 0.004],
        ]),
      );
      lock(
        'mint',
        side([
          [0.43, 3.033, 0.154, 0.047, 0.019],
          [0.633, 3.02, 0.129, 0.044, 0.011],
          [0.739, 2.941, 0.076, 0.003, 0.003],
        ]),
      );
      g.part('Locks');
      lock(
        hair,
        side([
          [0.443, 3.044, -0.254, 0.121, 0.106],
          [0.561, 2.861, -0.356, 0.163, 0.126],
          [0.524, 2.501, -0.459, 0.175, 0.135],
          [0.553, 2.118, -0.521, 0.151, 0.127],
          [0.659, 1.748, -0.654, 0.116, 0.095],
          [0.641, 1.456, -0.779, 0.082, 0.057],
          [0.487, 1.23, -0.742, 0.003, 0.002],
        ]),
      );
      lock(
        locks,
        side([
          [0.566, 2.933, -0.265, 0.092, 0.081],
          [0.65, 2.567, -0.336, 0.116, 0.095],
          [0.614, 2.258, -0.417, 0.093, 0.07],
          [0.708, 1.921, -0.535, 0.099, 0.057],
          [0.789, 1.741, -0.648, 0.061, 0.043],
          [0.796, 1.536, -0.693, 0.003, 0.003],
        ]),
      );
      lock(
        gleam,
        side([
          [0.674, 2.56, -0.247, 0.003],
          [0.662, 2.423, -0.272, 0.018, 0.011],
          [0.647, 2.298, -0.34, 0.003],
        ]),
      );
      lock(
        'red',
        side([
          [0.535, 2.88, -0.243, 0.035, 0.019],
          [0.756, 2.44, -0.299, 0.033, 0.019],
          [0.697, 2.12, -0.473, 0.029, 0.023],
          [0.784, 1.741, -0.58, 0.022, 0.013],
          [0.864, 1.598, -0.575, 0.001, 0.002],
        ]),
      );
      lock(
        locks,
        side([
          [0.551, 2.516, -0.37, 0.019],
          [0.49, 2.26, -0.39, 0.029, 0.021],
          [0.521, 1.943, -0.512, 0.036, 0.018],
          [0.589, 1.722, -0.605, 0.023, 0.015],
          [0.522, 1.445, -0.677, 0.009],
          [0.434, 1.32, -0.712, 0.001],
        ]),
      );
      g.part('Fringe');
      lock(
        locks,
        side([
          [0.31, 2.882, 0.319, 0.024],
          [0.391, 2.691, 0.342, 0.032, 0.021],
          [0.397, 2.505, 0.319, 0.028, 0.018],
          [0.388, 2.381, 0.307, 0.013],
          [0.345, 2.285, 0.317, 0.001],
        ]),
      );
      lock(
        locks,
        side([
          [0.055, 3.136, 0.109, 0.081, 0.073],
          [0.162, 3.048, 0.322, 0.152, 0.102],
          [0.263, 2.917, 0.443, 0.16, 0.076],
          [0.351, 2.746, 0.426, 0.108, 0.067],
          [0.445, 2.58, 0.337, 0.006, 0.007],
        ]),
      );
      lock(
        hair,
        side([
          [0.01, 3.17, 0.055, 0.061, 0.05],
          [0.057, 3.068, 0.327, 0.129, 0.084],
          [0.061, 2.9, 0.494, 0.15, 0.067],
          [0.135, 2.765, 0.525, 0.108, 0.037],
          [0.199, 2.734, 0.478, 0.041, 0.021],
          [0.27, 2.709, 0.442, 0.002, 0.003],
        ]),
      );
      lock(
        locks,
        side([
          [0.02, 3.091, 0.295, 0.014],
          [0.054, 2.98, 0.506, 0.023, 0.017],
          [0.089, 2.895, 0.565, 0.022, 0.014],
          [0.13, 2.782, 0.57, 0.015, 0.011],
          [0.196, 2.662, 0.489, 0.001],
        ]),
      );
    }
    lock(locks, [
      [-0.157, 2.962, 0.485, 0.022],
      [-0.088, 2.867, 0.553, 0.039, 0.021],
      [-0.051, 2.775, 0.557, 0.027, 0.016],
      [-0.058, 2.696, 0.529, 0.013, 0.011],
      [-0.091, 2.65, 0.49, 0.0007],
    ]);
    lock(hair, [
      [0.249, 2.947, 0.425, 0.026],
      [0.314, 2.801, 0.51, 0.037, 0.022],
      [0.362, 2.658, 0.427, 0.027, 0.014],
      [0.379, 2.532, 0.365, 0.014],
      [0.354, 2.44, 0.351, 0.0006],
    ]);
    lock(hair, [
      [0.02, 2.988, 0.414, 0.034],
      [0.02, 2.866, 0.49, 0.055, 0.029],
      [0.062, 2.753, 0.507, 0.036, 0.023],
      [0.137, 2.69, 0.484, 0.004],
    ]);
    g.part('Ornaments');
    g.flower(head, 0.477, 2.953, 0.283, 0.174, 0.51);
    g.flower(head, -0.477, 2.955, 0.28, 0.099, -0.51, 'sun');
    for (const s of sides)
      for (let j = 0; j < (s === 1 ? 2 : 1); j++) {
        const x = s * (0.559 + j * 0.04),
          y = 2.675 - j * 0.089;
        lock(
          'gold',
          [
            [s * 0.513, 2.931, 0.266, 0.011],
            [x, y, 0.248, 0.009],
          ],
          undefined,
          6,
        );
        m(j ? 'gold' : 'mint', x, y, 0.249, 0.026, 0.038, 0.028, 0, 8, 4);
        lock(
          'coral',
          [
            [x, y - 0.029, 0.248, 0.016],
            [x, y - 0.121, 0.24, 0.036, 0.022],
            [x, y - 0.139, 0.24, 0.035, 0.022],
          ],
          undefined,
          7,
        );
      }
  } else {
    // A tied, windswept crown and irregular brush-cut fringe.
    g.part('HairUp');
    m(hair, -0.09, 3.174, -0.165, 0.173, 0.131, 0.147, -0.32);
    m('saffron', -0.122, 3.221, -0.16, 0.17, 0.081, 0.172, 0.21);
    // A rolled silk tie with fine piping, on the same spring as the topknot.
    for (const side of sides) {
      g.skin(
        'sun',
        head,
        3,
        40,
        (j, a) => {
          const y = side * (0.034 + j * 0.005);
          const r = 0.157 + 0.004 * sin((j * PI) / 2);
          return [
            -0.122 + r * sin(a) * cos(0.21) - y * sin(0.21),
            3.221 + r * sin(a) * sin(0.21) + y * cos(0.21),
            -0.16 + r * cos(a),
          ];
        },
        false,
      );
    }
    lock(
      hair,
      [
        [-0.11, 3.22, -0.15, 0.102, 0.104],
        [-0.135, 3.328, -0.157, 0.141, 0.156],
        [-0.278, 3.398, -0.138, 0.116, 0.117],
        [-0.403, 3.325, -0.068, 0.081, 0.093],
        [-0.5, 3.223, -0.047, 0.004, 0.005],
      ],
      [0, 0, 1],
    );
    lock(locks, [
      [-0.122, 3.256, -0.067, 0.031],
      [-0.163, 3.373, -0.032, 0.057, 0.044],
      [-0.285, 3.379, -0.019, 0.045, 0.034],
      [-0.394, 3.297, 0.003, 0.03, 0.019],
      [-0.464, 3.169, 0.051, 0.001],
    ]);
    lock(
      hair,
      [
        [-0.212, 3.381, -0.189, 0.043],
        [-0.331, 3.404, -0.223, 0.061],
        [-0.446, 3.358, -0.167, 0.044],
        [-0.562, 3.259, -0.115, 0.002],
      ],
      [0, 0, 1],
    );
    g.part('Fringe');
    lock(
      locks,
      [
        [-0.078, 3.125, 0.056, 0.098],
        [-0.031, 3.26, 0.079, 0.08],
        [0.057, 3.326, 0.113, 0.042],
        [0.171, 3.326, 0.141, 0.003],
      ],
      [0, 0, 1],
    );
    for (const s of sides) {
      lock(locks, [
        [0.215 * s, 3.027, 0.156, 0.092],
        [0.431 * s, 2.921, 0.224, 0.157, 0.122],
        [0.52 * s, 2.738, 0.218, 0.081, 0.082],
        [0.624 * s, 2.711, 0.143, 0.005, 0.006],
      ]);
      lock(hair, [
        [0.33 * s, 2.856, 0.165, 0.088],
        [0.47 * s, 2.617, 0.197, 0.09],
        [0.603 * s, 2.53, 0.122, 0.003],
      ]);
    }
    const bangs = [
      [
        [0.18, 3.095, 0.224, 0.082],
        [0.062, 3.006, 0.413, 0.146, 0.096],
        [-0.092, 2.855, 0.506, 0.143, 0.085],
        [-0.263, 2.769, 0.451, 0.076, 0.064],
        [-0.375, 2.68, 0.376, 0.032, 0.026],
        [-0.43, 2.603, 0.33, 0.002],
      ],
      [
        [0.167, 3.118, 0.215, 0.067],
        [0.197, 2.98, 0.407, 0.121, 0.097],
        [0.282, 2.832, 0.441, 0.129, 0.086],
        [0.427, 2.69, 0.389, 0.078, 0.051],
        [0.487, 2.648, 0.297, 0.003],
      ],
      [
        [0.181, 3.029, 0.408, 0.062],
        [0.1, 2.914, 0.531, 0.103, 0.057],
        [0.031, 2.796, 0.569, 0.071, 0.048],
        [-0.069, 2.671, 0.51, 0.002],
      ],
      [
        [0.182, 2.977, 0.466, 0.071],
        [0.169, 2.847, 0.52, 0.09, 0.07],
        [0.235, 2.726, 0.513, 0.065, 0.041],
        [0.364, 2.717, 0.417, 0.003],
      ],
      [
        [-0.013, 3.091, 0.199, 0.043],
        [-0.183, 2.997, 0.377, 0.128, 0.103],
        [-0.33, 2.893, 0.404, 0.106, 0.076],
        [-0.496, 2.773, 0.317, 0.005],
      ],
    ];
    bangs.forEach((path, i) => lock(i % 2 ? hair : locks, path));
    lock(locks, [
      [0.081, 3.044, 0.355, 0.036, 0.029],
      [-0.107, 2.972, 0.512, 0.043, 0.03],
      [-0.238, 2.864, 0.534, 0.029, 0.016],
      [-0.39, 2.756, 0.434, 0.003],
    ]);
    lock(hair, [
      [0.061, 3.068, 0.267, 0.044],
      [0.236, 2.995, 0.466, 0.038, 0.024],
      [0.362, 2.812, 0.484, 0.023, 0.017],
      [0.441, 2.638, 0.35, 0.003],
    ]);
    lock(hair, [
      [-0.238, 3.021, 0.312, 0.036],
      [-0.366, 2.898, 0.419, 0.041, 0.029],
      [-0.401, 2.771, 0.439, 0.024, 0.014],
      [-0.43, 2.623, 0.338, 0.002],
    ]);
    lock(locks, [
      [0.178, 3.12, 0.251, 0.025],
      [0.079, 3.005, 0.509, 0.042, 0.027],
      [0.004, 2.88, 0.589, 0.034, 0.021],
      [-0.079, 2.736, 0.573, 0.016, 0.009],
      [-0.166, 2.646, 0.492, 0.001],
    ]);
    lock(hair, [
      [0.26, 2.976, 0.364, 0.029],
      [0.356, 2.858, 0.428, 0.031],
      [0.477, 2.752, 0.402, 0.013],
      [0.546, 2.756, 0.307, 0.001],
    ]);
    g.part('Ornaments');
    g.gem(head, 0.471, 2.806, 0.418, 0.078, 'mint', 'gold', 0.5);
  }
  tresses(g, f);
}
function body(g, f) {
  const coat = f ? 'ivory' : 'teal',
    leg = f ? 'skirt' : 'midnight',
    skin = f ? 'skin' : 'tan';
  const trunk = ({ y }) =>
    y < 1.39 ? blend(pelvis, waist, (y - 1.07) / 0.3) : blend(waist, chest, (y - 1.4) / 0.32);
  torso(g, f, skin, coat, trunk);
  trousers(g, f);
  for (const s of sides) {
    const lr = s === 1 ? '_L' : '_R',
      shin = 'LowerLeg' + lr,
      foot = 'Foot' + lr;
    const x = 0.264 * s;
    const stack = (c, b, rows, n = 24) =>
      g.rings(
        c,
        b,
        rows.map(([y, r, d = r, z = -0.034, o = x]) => [y, r, d, z, o]),
        n,
      );
    g.part('Boots');
    const boot = ({ y }) => blend(foot, shin, (y - 0.104) / 0.186);
    // Fitted riding boot. The heel and the ball share a flat contact
    // plane, with a raised arch between them and a lifted toe cap.
    stack('boot', boot, [
      [0.094, 0.144, 0.169],
      [0.138, 0.146, 0.165],
      [0.185, 0.151, 0.166],
      [0.218, 0.149, 0.162],
      [0.244, 0.142, 0.154],
      [0.282, 0.138, 0.148],
      [0.315, 0.142, 0.155],
      [0.367, 0.158, 0.178],
      [0.42, 0.158, 0.18],
      [0.475, 0.149, 0.164],
    ]);
    const shoe = (paint, rows) =>
      g.rings(
        paint,
        foot,
        rows.map(([y, w, d, z]) => [y, w, d, z, x]),
        32,
        ([px, y, z], a) => {
          const toe = clamp((z - 0.19) / 0.14);
          const arch = Math.exp(-(((z + 0.021) / 0.073) ** 2));
          const sole = clamp((0.101 - y) / 0.119);
          const w = 1 - 0.144 * arch - 0.117 * toe + 0.066 * sin(a) * s * cos(a);
          return [
            x + (px - x) * w - 0.014 * s * toe,
            y + 0.029 * toe ** 2 + 0.031 * sole * arch - 0.045 * toe * clamp((y - 0.085) / 0.064),
            z,
          ];
        },
      );
    shoe('sole', [
      [-0.019, 0.151, 0.249, 0.049],
      [-0.01, 0.158, 0.262, 0.052],
      [0.019, 0.164, 0.27, 0.054],
      [0.034, 0.166, 0.27, 0.054],
    ]);
    shoe('cuff', [
      [0.028, 0.167, 0.27, 0.054],
      [0.049, 0.163, 0.265, 0.054],
    ]);
    shoe('bronze', [
      [0.046, 0.165, 0.266, 0.054],
      [0.055, 0.164, 0.265, 0.054],
    ]);
    shoe('boot', [
      [0.052, 0.164, 0.265, 0.054],
      [0.082, 0.166, 0.26, 0.05],
      [0.111, 0.163, 0.25, 0.041],
      [0.132, 0.154, 0.226, 0.022],
      [0.153, 0.148, 0.175, -0.007],
      [0.203, 0.136, 0.157, -0.031],
    ]);
    shoe('cuff', [
      [0.081, 0.168, 0.259, 0.051],
      [0.089, 0.167, 0.257, 0.05],
    ]);
    for (const dir of sides) {
      const path = [
        [0.19, 0.213, 0.099, 0.002],
        [0.087, 0.232, 0.132, 0.005],
        [0.052, 0.118, 0.159, 0.005],
        [0.144, 0.014, 0.158, 0.002],
      ];
      g.sweep(
        'gold',
        foot,
        path.map(([w, z, y, r]) => [x + dir * w * 0.466, y, z, r]),
        [1, 0, 0],
        8,
      );
    }
    stack(f ? 'cream' : 'cuff', shin, [
      [0.385, 0.17, 0.193],
      [0.433, 0.177, 0.197],
      [0.458, 0.174, 0.191],
      [0.487, 0.166, 0.18],
      [0.494, 0.158, 0.172],
      [0.494, 0.134, 0.142],
    ]);
    stack(f ? 'coral' : 'gold', shin, [
      [0.388, 0.173, 0.198],
      [0.417, 0.18, 0.203],
    ]);
    stack('gold', shin, [
      [0.476, 0.174, 0.189],
      [0.484, 0.173, 0.189],
    ]);
    stack('leather', boot, [
      [0.214, 0.153, 0.172],
      [0.268, 0.153, 0.17],
    ]);
    stack('bronze', boot, [
      [0.278, 0.142, 0.16],
      [0.286, 0.143, 0.163],
    ]);
    // Sit the clasp on the shaft; a hard setting follows the shin as a unit.
    g.gem(shin, x, 0.341, 0.154, 0.032, f ? 'coral' : 'teal');
    for (const dir of sides) {
      g.sweep(
        f ? 'cream' : 'russet',
        boot,
        [
          [x + dir * 0.041, 0.273, 0.123, 0.009],
          [x + dir * 0.095, 0.311, 0.095, 0.014],
          [x + dir * 0.091, 0.369, 0.128, 0.015],
          [x + dir * 0.039, 0.402, 0.168, 0.008],
        ],
        [1, 0, 0],
        8,
      );
    }
    for (let j = 0; j < 3; j++)
      g.ball('gold', boot, x, 0.308 + j * 0.026, 0.136 + j * 0.009, 0.011, 0.009, 0.009, 0, 8, 4);
    const upper = 'UpperArm' + lr,
      lower = 'LowerArm' + lr,
      hand = 'Fist' + lr;
    const arm = ({ x }) =>
      abs(x) < 0.58
        ? blend(chest, upper, (abs(x) - 0.185) / 0.283)
        : blend(upper, lower, (abs(x) - 0.736) / 0.207);
    const sleeve = (c, b, rows) =>
      g.sweep(
        c,
        b,
        rows.map(([u, r, h = r, y = 1.87, z = -0.025]) => [u * s, y, z, r, h]),
        [0, 1, 0],
        14,
      );
    if (f) {
      g.part('Sleeves');
      const satinStart = g.p.length;
      sleeve(coat, arm, [
        [0.177, 0.087],
        [0.261, 0.151],
        [0.338, 0.174],
        [0.427, 0.177],
        [0.489, 0.175],
        [0.647, 0.162],
        [0.788, 0.127],
        [0.864, 0.126],
        [0.925, 0.108],
      ]);
      const satinEnd = g.p.length;
      sleeve(f ? 'cream' : 'jade', arm, [
        [0.641, 0.168],
        [0.678, 0.166],
      ]);
      sleeve('gold', arm, [
        [0.654, 0.171],
        [0.664, 0.17],
      ]);
      const puffStart = g.p.length;
      sleeve('cream', arm, [
        [0.737, 0.146],
        [0.764, 0.155],
        [0.793, 0.157],
        [0.833, 0.146],
        [0.871, 0.153],
        [0.914, 0.16],
        [0.95, 0.148],
        [0.964, 0.126],
      ]);
      // Pull the cloth into the band above the elbow and gather the cuff.
      // Keep both sewn edges fixed. The folds survive changes of dye.
      for (let i = satinStart; i < g.p.length; i++) {
        const p = g.p[i],
          u = abs(p.x),
          t = Math.atan2(p.y - 1.87, p.z + 0.025);
        if (i >= satinEnd && i < puffStart) continue;
        const puff = i >= puffStart;
        const row = puff ? (u - 0.739) / 0.14 : (u - 0.415) / 0.233;
        const b = sin(PI * clamp(row));
        const fold = cos(6 * t + 0.96 * s + row * 1.39) + 0.56 * cos(11 * t - row * 2);
        const pinch = Math.exp(-(((row - 0.63 - 0.142 * sin(t * 2)) / 0.118) ** 2));
        const k =
          1 + b * ((puff ? 0.055 : 0.038) * fold - (puff ? 0.102 : 0.071) * pinch + (puff ? 0.079 : 0.016));
        p.y = 1.87 + (p.y - 1.87) * k;
        p.z = -0.025 + (p.z + 0.025) * k;
      }
      sleeve(f ? 'coral' : 'teal', arm, [
        [0.887, 0.167],
        [0.91, 0.17],
      ]);
      sleeve('gold', arm, [
        [0.919, 0.171],
        [0.931, 0.167],
      ]);
      g.part('Arms');
    } else athleticArm(g, s, skin, arm, sleeve);
    g.part('Bracers');
    sleeve(f ? 'wine' : 'tide', lower, [
      [1.021, 0.121],
      [1.064, 0.126],
      [1.147, 0.106],
      [1.223, 0.086],
      [1.253, 0.08],
    ]);
    sleeve('gold', lower, [
      [1.038, 0.129],
      [1.055, 0.13],
    ]);
    sleeve('cuff', lower, [
      [1.181, 0.105],
      [1.209, 0.1],
      [1.232, 0.097],
    ]);
    sleeve('gold', lower, [
      [1.226, 0.099],
      [1.242, 0.098],
    ]);
    sleeve('gold', lower, [
      [1.183, 0.109],
      [1.19, 0.108],
    ]);
    for (const sign of sides)
      g.sweep(
        'sun',
        lower,
        [
          [1.062 * s, 1.87 + 0.06 * sign, 0.089, 0.006],
          [1.117 * s, 1.87, 0.095, 0.01],
          [1.174 * s, 1.87 + 0.053 * sign, 0.069, 0.006],
        ],
        [0, 1, 0],
        6,
      );
    addSleeve(g, f, s, arm);
    handMesh(g, f, s, skin, lower, hand, arm);
  }
  // A split travelling doublet or a pleated bell-shaped overskirt.
  g.part('Hem');
  const skirtWeight = ({ x, y }) =>
    blend(pelvis, x > 0 ? 'UpperLeg_L' : 'UpperLeg_R', clamp((1.139 - y) * 3.381) * clamp(abs(x) * 9.1));
  // Adjacent fabric panels meet on the exact same skinned edge.
  const rim = (h, a, inset = 0) => {
    const k = clamp((1.158 - h) * 2.3);
    const fold = 1 + k * (f ? 0.058 * cos(12 * a) : 0.026 * cos(8 * a));
    const w = f ? 0.337 + 0.421 * (1.141 - h) : 0.354 + 0.312 * (1.141 - h);
    const d = f ? 0.26 + 0.344 * (1.141 - h) : 0.269 + 0.302 * (1.141 - h);
    const wave = f ? 0.029 * cos(5 * a) : 0.022 * cos(a) - 0.019 * cos(2 * a) - 0.069 * cos(a + 0.818);
    return [
      (w - inset) * sin(a) * fold,
      h + k * wave - (f ? 0.088 : 0.071) * k ** 1.6 * clamp(-cos(a) + 0.33),
      (d - inset) * cos(a) * fold - 0.029,
    ];
  };
  const cuts = f
    ? [0.682, 0.718, 0.754, 0.769, 0.809, 0.858, 0.878, 0.914, 0.98, 1.05, 1.115, 1.165]
    : [0.799, 0.857, 0.882, 0.916, 0.963, 1.012, 1.077, 1.165];
  const paints = f
    ? ['hem', leg, 'gold', leg, leg, leg, 'peach', 'ivory', 'ivory', 'ivory', 'ivory']
    : ['tide', 'teal', 'jade', 'teal', 'teal', 'teal', 'teal'];
  for (const [i, paint] of paints.entries()) {
    g.skin(
      paint,
      skirtWeight,
      2,
      60,
      (j, a) => [...rim(cuts[i + j], a), 0.68 - (0.36 * (cuts[i + j] - 0.68)) / 0.485 + 0.096 * cos(a * 10)],
      false,
    );
  }
  g.skin(
    f ? 'hem' : 'tide',
    skirtWeight,
    cuts.length + 1,
    60,
    (j, a) => rim(cuts[Math.max(0, j - 1)], a, j ? 0.009 : 0),
    false,
    true,
    true,
  );
  addFinery(g, f, rim, skirtWeight, trunk);
  g.part('Lapel');
  const trim = (c, path, axis = [1, 0, 0], b = trunk, n = 8) => g.sweep(c, b, path, axis, n);
  trim(f ? 'coral' : 'cream', [
    [-0.208, 1.922, 0.16, 0.041, 0.02],
    [-0.091, 1.754, 0.236, 0.039, 0.019],
    [0.039, 1.624, 0.238, 0.038, 0.018],
    [0.19, 1.498, 0.173, 0.034, 0.013],
    [0.236, 1.283, 0.103, 0.031, 0.016],
  ]);
  trim(f ? 'wine' : 'tide', [
    [0.243, 1.929, 0.125, 0.045, 0.026],
    [0.133, 1.803, 0.23, 0.04, 0.022],
    [0.005, 1.661, 0.25, 0.041, 0.02],
    [-0.154, 1.481, 0.204, 0.04, 0.017],
    [-0.23, 1.283, 0.129, 0.036, 0.019],
  ]);
  // The wave and petal stitching follows the same weights as the cloth beneath it.
  g.part('Embroidery');
  for (let j = 0; j < 10; j++) {
    const a = j * PI * 0.2;
    const line = (da, h, r) => [...rim(h, a + da, -0.007), r, r * 0.71];
    for (const s of sides) {
      const base = f ? 0.791 : 0.948;
      trim(
        f ? 'sun' : 'mint',
        [line(0, base, 0.004), line(s * 0.098, base + 0.027, 0.012), line(s * 0.215, base + 0.043, 0.002)],
        [0, 1, 0],
        skirtWeight,
        6,
      );
    }
    const [x, y, z] = line(0, f ? 0.84 : 1.0, 0);
    g.ball('gold', skirtWeight, x, y, z, 0.013, 0.023, 0.012, 0, 6, 4, a);
  }
  g.part('Coattails');
  for (const s of sides) {
    const leg = s > 0 ? 'UpperLeg_L' : 'UpperLeg_R';
    const b = ({ y }) => blend(pelvis, leg, 0.37 * clamp((1.08 - y) * 2));
    const panel = (paint, offset, w, end) =>
      g.sweep(
        paint,
        b,
        [
          [s * 0.265, 1.21, -0.122 - offset, w * 0.329, 0.026],
          [s * 0.352, 1.028, -0.25 - offset, w * 0.74, 0.028],
          [s * 0.389, 0.864, -0.343 - offset, w, 0.032],
          [s * 0.414, 0.675, -0.387 - offset, w * 0.97, 0.029],
          [s * 0.388, 0.51, -0.471 - offset, w * 0.72, 0.022],
          [s * 0.295, end, -0.509 - offset, 0.004, 0.008],
        ],
        [s, 0, 0.43],
        10,
      );
    panel(f ? 'wine' : 'tide', 0, 0.138, f ? 0.39 : 0.371);
    panel('gold', 0.027, 0.089, f ? 0.43 : 0.401);
    panel(f ? 'coral' : 'teal', 0.035, 0.084, f ? 0.475 : 0.45);
    g.gem(b, s * 0.289, 1.134, -0.212, 0.051, f ? 'jade' : 'saffron', 'gold', s * (PI - 0.574));
  }
  g.part('Belt');
  for (const s of sides) {
    const t = s === 1 ? 0 : 0.057;
    if (s === (f ? 1 : -1)) continue;
    const path = [
      [0.25 * s, 1.19, 0.19, 0.015],
      [0.344 * s, 1.083, 0.24, 0.019],
      [0.411 * s, 0.984, 0.217, 0.023],
      [0.435 * s, 0.841 - t, 0.255, 0.018],
    ];
    trim('gold', path, [1, 0, 0], skirtWeight);
    g.gem(skirtWeight, 0.436 * s, 0.823 - t, 0.262, 0.046, f ? 'coral' : 'mint', 'sun', 0.5 * s);
    for (const j of [-1, 0, 1]) {
      const y = 0.737 - t;
      trim(
        j === 0 ? 'sun' : f ? 'peach' : 'jade',
        [
          [s * (0.441 + 0.006 * j), y + 0.036, 0.292, 0.003],
          [s * (0.455 + 0.019 * j), y - 0.029, 0.305, 0.005],
          [s * (0.458 + 0.021 * j), y - 0.078 - 0.003 * j, 0.302, 0.001],
        ],
        undefined,
        skirtWeight,
        6,
      );
    }
    trim(
      'gold',
      [
        [0.444 * s, 0.78 - t, 0.276, 0.026, 0.021],
        [0.446 * s, 0.766 - t, 0.279, 0.032, 0.024],
      ],
      undefined,
      skirtWeight,
      12,
    );
    trim(
      f ? 'wine' : 'teal',
      [
        [0.436 * s, 0.792 - t, 0.27, 0.019],
        [0.451 * s, 0.727 - t, 0.279, 0.041, 0.022],
        [0.456 * s, 0.668 - t, 0.282, 0.051, 0.024],
        [0.46 * s, 0.641 - t, 0.288, 0.024, 0.017],
      ],
      [1, 0, 0],
      skirtWeight,
    );
  }
  g.part('Belt');
  g.rings(
    f ? 'wine' : 'leather',
    trunk,
    [
      [1.121, 0.37, 0.286, -0.026],
      [1.203, 0.348, 0.268, -0.027],
      [1.332, 0.335, 0.25, -0.026],
    ],
    24,
    null,
    false,
  );
  g.rings(
    f ? 'coral' : 'russet',
    trunk,
    [
      [1.186, 0.365, 0.277, -0.025],
      [1.274, 0.355, 0.271, -0.025],
    ],
    24,
    null,
    false,
  );
  g.rings(
    'gold',
    trunk,
    [
      [1.158, 0.37, 0.287, -0.025],
      [1.18, 0.367, 0.284, -0.025],
    ],
    24,
    null,
    false,
  );
  g.gem(trunk, 0, 1.221, 0.265, 0.094, f ? 'jade' : 'saffron');
  for (const s of sides) {
    for (let i = 1; i < 6; i++) {
      const a = (0.078 * i + 0.224) * s;
      g.ball('gold', trunk, 0.368 * sin(a), 1.229, 0.284 * cos(a) - 0.026, 0.009, 0.009, 0.009, 0, 7, 4);
    }
    g.gem(trunk, s * 0.231, 1.228, 0.201, 0.039, f ? 'cream' : 'teal', 'gold', s * 0.63);
  }
  if (f) {
    g.part('Mantle');
    const profile = [
      [1.599, 0.48, 0.35],
      [1.64, 0.481, 0.35],
      [1.665, 0.489, 0.354],
      [1.684, 0.49, 0.356],
      [1.746, 0.491, 0.354],
      [1.82, 0.477, 0.336],
      [1.927, 0.398, 0.307],
      [2.012, 0.274, 0.244],
    ];
    const mantle = (p, a) => {
      const [y, w, d] = profile[p],
        k = clamp((2.012 - y) * 3.06);
      const pleat = 0.009 * k * (cos(11 * a + 0.37 * p) + 0.451 * cos(19 * a - 0.237 * p));
      return [
        (w + pleat) * sin(a),
        y + k * (0.062 * abs(sin(a)) - 0.035 * cos(6 * a)) + 0.095 * sin(a) ** 6 * sin(((p + 1) * PI) / 8),
        (d + pleat) * cos(a),
      ];
    };
    for (const [i, paint] of ['wine', 'cream', 'gold'].entries())
      g.skin(paint, chest, 2, 60, (j, a) => mantle(i + j, a), false);

    // Roll the neckline over the exact edge of the cape, including the
    // raised portion over the shoulders.
    const neckEdge = (q, a) => {
      const p = mantle(6, a),
        r = mantle(7, a);
      if (q > 1) return [0.219 * sin(a), 2.027, 0.183 * cos(a)];
      return p.map((v, i) => mix(v, r[i], q) * (i === 1 ? 1 : 1.008 + 0.012 * sin(PI * q)));
    };
    g.surface('brocade', () =>
      g.skin(
        'coral',
        chest,
        5,
        60,
        (j, a) => [
          ...(j === 4 ? neckEdge(0.479, a) : mantle(3 + j, a)),
          0.94 - (0.88 * j) / 4,
          0.5 + Math.asin(sin(a)) / PI,
        ],
        false,
      ),
    );
    g.skin('gold', chest, 2, 60, (j, a) => neckEdge(0.479 + j * 0.084, a), false);
    g.skin('peach', chest, 4, 60, (j, a) => neckEdge([0.563, 0.84, 1, 1.1][j], a), false);
    g.skin(
      'wine',
      chest,
      3,
      60,
      (j, a) => mantle([7, 2, 0][j], a).map((v, i) => (i === 1 ? v : v * (j === 2 ? 1 : 0.95))),
      false,
    );
    g.rings(
      'wine',
      chest,
      [
        [1.943, 0.265, 0.233],
        [2.017, 0.24, 0.208],
        [2.05, 0.192, 0.169],
        [2.071, 0.167, 0.147],
        [2.075, 0.141, 0.13],
        [2.05, 0.107, 0.092],
      ],
      36,
      ([x, y, z], a) => [x, y - 0.036 * cos(a + 0.21), z],
    );
    // Embroider two sprays along the mantle, following its actual folds.
    const sprig = (angle, h, r) => {
      const k = Math.floor(h);
      const p = mantle(k, angle),
        q = mantle(k + 1, angle);
      return [...p.map((v, j) => mix(v, q[j], h - k) * (j === 1 ? 1 : 1.017)), r, r * 0.74];
    };
    for (const dir of sides) {
      const stitch = (paint, points) =>
        trim(
          paint,
          points.map(([a, t, r]) => sprig(a * dir, t, r)),
          [0, 1, 0],
          chest,
          7,
        );
      stitch('gold', [
        [0.067, 5.014, 0.002],
        [0.34, 4.113, 0.006],
        [0.63, 3.741, 0.005],
        [0.891, 3.84, 0.004],
        [1.101, 4.18, 0.001],
      ]);
      for (const i of [0, 1]) {
        const a = 0.327 + i * 0.41,
          t = i ? 3.846 : 4.29;
        stitch('sun', [
          [a, t, 0.002],
          [a + 0.022, t + 0.318, 0.013],
          [a + 0.083, t + 0.64, 0.009],
          [a + 0.074, t + 0.934, 0.001],
        ]);
        stitch('gold', [
          [a + 0.037, t, 0.001],
          [a + 0.17, t + 0.23, 0.014],
          [a + 0.302, t + 0.514, 0.001],
        ]);
        const [x, y, z] = sprig((a + 0.071) * dir, t + 1.166, 0.011);
        g.ball('sun', chest, x, y, z, 0.012, 0.017, 0.011, 0, 8, 5);
      }
    }
    g.flower(chest, 0, 1.825, 0.339, 0.091, 0, 'sun');
    for (const s of sides)
      trim(
        'jade',
        [
          [0, 1.812, 0.307, 0.027, 0.014],
          [s * 0.044, 1.686, 0.374, 0.048, 0.016],
          [s * 0.061, 1.57, 0.354, 0.042, 0.014],
          [s * 0.119, 1.417, 0.255, 0.036, 0.015],
        ],
        [1, 0, 0],
        chest,
      );
    g.part('Pigments');
    for (let i = 0; i < 3; i++) {
      const a = -0.927 + 0.382 * i,
        x = 0.387 * sin(a),
        z = 0.321 * cos(a) + 0.093,
        y = 1.083 - 0.037 * (i % 2);
      const jar = (c, h, r, H, R) =>
        g.rings(
          c,
          trunk,
          [
            [y + h, r, r, z, x],
            [y + H, R, R, z, x],
          ],
          20,
        );
      trim('leather', [
        [x * 0.87, 1.236, z - 0.172, 0.012],
        [x, y + 0.126, z - 0.04, 0.012],
        [x, y + 0.078, z, 0.017],
      ]);
      jar('leather', -0.105, 0.042, -0.063, 0.071);
      jar('gold', -0.075, 0.068, -0.061, 0.073);
      g.surface('glaze', () =>
        g.rings(
          ['wave', 'saffron', 'rose'][i],
          trunk,
          [
            [-0.075, 0.056],
            [-0.047, 0.078],
            [0.015, 0.081],
            [0.051, 0.073],
            [0.069, 0.049],
            [0.083, 0.045],
          ].map(([h, r]) => [y + h, r, r, z, x]),
          24,
        ),
      );
      jar('gold', 0.065, 0.057, 0.088, 0.054);
      jar('russet', 0.088, 0.041, 0.117, 0.045);
      jar('cuff', 0.116, 0.045, 0.123, 0.039);
      g.ball('cream', trunk, x - 0.019, y + 0.024, z + 0.076, 0.008, 0.019, 0.005, -0.19, 10, 5);
    }
  } else {
    g.part('Scroll');
    const sling = [
      [-0.276, 1.915, 0.069, 0.072, 0.026],
      [-0.237, 1.831, 0.214, 0.072, 0.027],
      [-0.119, 1.65, 0.273, 0.068, 0.02],
      [0.015, 1.504, 0.272, 0.064, 0.023],
      [0.184, 1.341, 0.225, 0.065, 0.028],
      [0.316, 1.228, 0.12, 0.063, 0.024],
    ];
    trim('strap', sling);
    trim(
      'russet',
      sling.map(([x, y, z, w]) => [x, y, z + 0.02, w * 0.72, 0.012]),
    );
    for (const s of sides)
      trim(
        'bronze',
        sling.map(([x, y, z, w]) => [x + s * w * 0.549, y, z + 0.022, 0.005]),
        [1, 0, 0],
        trunk,
      );
    g.gem(trunk, 0.012, 1.506, 0.307, 0.066, 'mint');
    g.part('Mantle');
    // The two ribbon tails leave the knot on separate paths above the tube.
    trim(
      'saffron',
      [
        [0.264, 1.964, -0.101, 0.074, 0.039],
        [0.451, 1.923, -0.165, 0.094, 0.042],
        [0.6, 1.811, -0.196, 0.096, 0.033],
        [0.755, 1.62, -0.254, 0.109, 0.029],
        [0.853, 1.595, -0.279, 0.091, 0.023],
        [0.965, 1.646, -0.304, 0.003, 0.004],
      ],
      [0, 1, 0],
      chest,
      14,
    );
    g.surface('sash', () =>
      trim(
        'gold',
        [
          [0.287, 1.937, -0.125, 0.043, 0.017],
          [0.446, 1.969, -0.231, 0.054, 0.021],
          [0.59, 1.948, -0.348, 0.063, 0.022],
          [0.771, 1.883, -0.386, 0.072, 0.022],
          [0.87, 1.915, -0.421, 0.058, 0.014],
          [0.97, 1.978, -0.416, 0.002, 0.002],
        ],
        [0, 1, 0],
        chest,
        12,
      ),
    );
    // All colours of the spiral meet along identical vertices. No loose
    // ring underneath the fold when viewed from above or from the side.
    const folds = [
      [1.732, 0.269, 0.227],
      [1.773, 0.348, 0.283],
      [1.817, 0.381, 0.312],
      [1.861, 0.398, 0.323],
      [1.877, 0.41, 0.333],
      [1.888, 0.414, 0.337],
      [1.909, 0.417, 0.339],
      [1.954, 0.398, 0.317],
      [1.966, 0.373, 0.289],
      [2.006, 0.347, 0.268],
      [2.029, 0.324, 0.247],
      [2.046, 0.291, 0.22],
      [2.052, 0.246, 0.19],
      [2.089, 0.209, 0.166],
      [2.098, 0.147, 0.129],
      [2.052, 0.086, 0.076],
    ];
    const collar = (j, a) => {
      const [y, w, d] = folds[j],
        p = j / (folds.length - 1);
      const curl = 0.049 * sin(a - 0.55) + 0.011 * sin(3 * a - 0.131 * j);
      const lift = 0.023 * sin(2 * a - 1.04);
      const y1 =
        y + mix(curl, lift, clamp((p - 0.44) / 0.414)) - 0.049 * cos(a + 0.45) * clamp((0.32 - p) * 4);
      const gathered = 0.009 * sin(p * PI) * cos(6 * a + p * 6);
      return [(w + gathered) * sin(a), y1, (d + gathered) * cos(a), 0.5 + Math.asin(sin(a)) / PI];
    };
    for (const [a, b, color, finish] of [
      [0, 2, 'red', 'sash'],
      [2, 4, 'saffron', 'sash'],
      [4, 5, 'sun', 'gilt'],
      [5, 8, 'gold', 'sash'],
      [8, 12, 'saffron', 'sash'],
      [12, 15, 'red', 'sash'],
    ])
      g.surface(finish, () =>
        g.skin(
          color,
          chest,
          b - a + 1,
          96,
          (j, t) => {
            const [x, y, z, u] = collar(a + j, t);
            // Each fold needs the whole width of the woven band. Mapping all
            // fifteen rows as a single strip stretched the border over the roll.
            return [x, y, z, 0.93 - (0.86 * j) / (b - a), u];
          },
          false,
        ),
      );
    // Bias binding and a pair of couched gold threads around the scarf.
    for (const [row, dy, key] of [
      [5, 0.004, 'sun'],
      [8, 0.004, 'sun'],
      [9, 0.002, 'gold'],
    ]) {
      g.surface('gilt', () =>
        g.skin(
          key,
          chest,
          2,
          96,
          (j, a) => {
            const [x, y, z] = collar(row, a);
            return [x + 0.004 * sin(a), y + dy * (j ? 1 : -1), z + 0.004 * cos(a)];
          },
          false,
        ),
      );
    }
    g.gem(chest, 0.234, 1.866, 0.287, 0.079, 'teal', 'sun', 0.5);
    // Trace a turning wave in raised gold thread around the main fold.
    // The lower line recedes at the clasp so it does not cross the stone.
    for (const s of sides) {
      const thread = (a, row, width) => {
        const j = Math.floor(row);
        const start = collar(j, s * a),
          end = collar(j + 1, s * a);
        const [x, y, z] = start.map((v, k) => mix(v, end[k], row - j));
        return [x + 0.005 * sin(s * a), y, z + 0.005 * cos(a), width, width * 0.68];
      };
      for (let i = 0; i < 4; i++) {
        const a = 0.014 + i * 0.36;
        if (s === 1 && (i === 1 || i === 2)) continue;
        for (const offset of [0, 0.29]) {
          trim(
            'sun',
            Array.from({ length: 11 }, (_, j) => {
              const t = j / 10;
              return thread(
                a + t * 0.347,
                5.94 + offset + 0.872 * sin(PI * t),
                0.0006 + 0.0029 * sin(PI * t),
              );
            }),
            [0, 1, 0],
            chest,
            6,
          );
        }
      }
    }
    // Three winds embroidered beside the clasp.
    for (let i = 0; i < 3; i++) {
      const a = -0.765 + i * 0.213;
      const stitch = (da, h, r) => {
        const j = Math.floor(h),
          p = collar(j, a + da),
          q = collar(j + 1, a + da);
        return [...p.slice(0, 3).map((x, k) => mix(x, q[k], h - j) * (k === 1 ? 1 : 1.018)), r, r * 0.64];
      };
      trim(
        'cream',
        [
          stitch(-0.164, 9.33, 0.001),
          stitch(0.001, 9.736, 0.009),
          stitch(0.141, 10.51, 0.003),
          stitch(0.197, 10.67, 0.001),
        ],
        [0, 1, 0],
        chest,
        8,
      );
    }
    g.part('Scroll'); // Map tube strapped to the back; visible rolled paper at each end.
    const tube = (c, a, r, b, d) =>
      trim(
        c,
        [
          [a, 1.561 + 0.79 * a, -0.348, r],
          [b, 1.561 + 0.79 * b, -0.348, d],
        ],
        [0, 0, 1],
        chest,
        14,
      );
    // The fitted torso curves underneath the case. Terminate the paper
    // inside each cap so its long faces cannot cross the leather mid-span.
    for (const s of sides) tube('cream', s * 0.33, 0.109, s * 0.488, 0.117);
    tube('leather', -0.36, 0.14, 0.351, 0.14);
    for (const s of sides) {
      tube('gold', s * 0.385, 0.12, s * 0.407, 0.12);
      tube('gold', s * 0.298, 0.147, s * 0.348, 0.147);
      tube('russet', s * 0.103, 0.148, s * 0.166, 0.148);
      tube('bronze', s * 0.485, 0.076, s * 0.495, 0.076);
      tube('white', s * 0.496, 0.048, s * 0.5, 0.048);
    }
    g.gem(chest, 0, 1.566, -0.501, 0.109, 'jade', 'gold', PI);
  }
}
function fit(g, f, headStart) {
  const waistY = 1.0143 * 1.68,
    shoulder = waistY + 0.856 * 1.175 - 0.056;
  for (const [i, p] of g.p.entries()) {
    const part = g.parts[g.regions[i]];
    if (i >= headStart) tuck(p, part);
    else cut(p, part, f);
    const { x, y, z } = p,
      s = Math.sign(x);
    if (i >= headStart) {
      p.set(...headPoint(x, y, z, f));
    } else if (['Arms', 'Hands', 'Bracers', 'Sleeves', 'Gloves', 'Epaulet'].includes(part)) {
      const u = abs(x);
      const local = mix(f ? 0.767 : 0.885, 1, clamp((u - 1.14) / 0.149));
      p.x = s * (0.319 + (min(1.272, u) - 0.319) * 1.245 + max(0, u - 1.272) * (f ? 0.94 : 1.02));
      p.y = shoulder + (y - 1.87) * local;
      p.z = (z + 0.023) * local - 0.023;
    } else if (part === 'Boots' || (part === 'Trousers' && y < 1.165)) {
      const w = f ? 0.744 : 0.828;
      p.x = x * w + s * ease(abs(x) / 0.102) * 0.264 * (0.756 - w) * clamp((1.16 - y) / 0.35);
      p.y =
        part === 'Boots' && y < 0.39
          ? 0.015 + y * 1.03 + clamp((y - 0.18) / 0.21) * (0.65 * y - 0.015)
          : y * 1.68;
      p.z = (z + 0.034) * (y < 0.215 ? 0.908 : w) - 0.034;
    } else {
      const taper = 1 - (f ? 0.16 : 0.073) * Math.exp(-(((y - 1.32) / 0.32) ** 2));
      const width = part === 'Neck' ? 0.866 : part === 'Mantle' ? (f ? 0.88 : 1) : f ? 0.904 : 0.98;
      p.x = x * width * taper;
      p.y = waistY + (y - 1.0143) * 1.175 + Math.min(0, y - 1.0143) * 0.48;
      p.z = z * (f ? 0.892 : 0.971) * taper;
    }
  }
  bindSecondary(g, f);
  const { head: headY, face: headScale, hip } = tailor(g, f, headStart);
  joinJaw(g, f, headY, headScale);
  rigGarments(g, hip, f);
  // Recalculate after the non-uniform fitting, preserving the indexed boundaries.
  g.normals.forEach((n) => n.set(0, 0, 0));
  for (let i = 0; i < g.tri.length; i += 3) {
    const a = g.tri[i],
      b = g.tri[i + 1],
      c = g.tri[i + 2];
    const n = g.p[b].clone().sub(g.p[a]).cross(g.p[c].clone().sub(g.p[a]));
    for (const k of [a, b, c]) g.normals[k].add(n);
  }
  polishLocks(g, headY, headScale);
  // Average the normals in the direction of the throat, across the
  // underside of the chin and into the jaw. Do not blur the lips or ears.
  const n = angles.length;
  function jawRow(j) {
    if (j < 0) return g.neckTop + j * (n - 1);
    return j < g.jawRows ? g.jawFirst + j * n : g.portraitStart + (j - g.jawRows) * n;
  }
  const normals = g.normals.map((v) => v.clone().normalize());
  for (let j = 1; j < g.jawRows + 5; j++)
    for (let i = 0; i < n; i++) {
      const weight = ease(j / 7) * ease((g.jawRows + 5 - j) / 10);
      const id = jawRow(j) + i,
        normal = g.normals[id].set(0, 0, 0);
      for (let k = -8; k <= 8; k++)
        normal.addScaledVector(
          normals[jawRow(j + k) + (j + k < 0 ? i % (n - 1) : i)],
          Math.exp(-((k / 4.89) ** 2)),
        );
      normal
        .normalize()
        .lerp(normals[id], 1 - weight)
        .normalize();
    }
  // A softly painted facial plane, preserving the actual nose and cheek
  // silhouette at glancing angles without a ball-shaped specular spot.
  for (let i = headStart; i < g.p.length; i++) {
    const { x, y, z } = g.p[i];
    if (g.finish[i] !== 'portrait') continue;
    const h = (y - headY) / headScale[1] + 3.048;
    const factor = ease((z / headScale[2] - 0.125) / 0.137) * ease((h - 2.989) / 0.097);
    if (!factor) continue;
    const n = g.normals[i].normalize();
    n.x = mix(n.x, (x / headScale[0]) * 2.01, 0.76 * factor);
    n.y = mix(n.y, (h - 3.297) * 1.108, 0.79 * factor);
    n.z = mix(n.z, 0.98, 0.84 * factor);
    n.normalize();
  }
  for (const [a, ...linked] of [...g.wristSeams, ...g.neckSeams, ...g.jawSeams]) {
    for (const k of linked) g.normals[a].add(g.normals[k]);
    for (const k of linked) g.normals[k].copy(g.normals[a]);
  }
}
for (const f of [false, true]) {
  const g = new Form([...joints]);
  g.controls = [];
  g.controls.push({
    name: 'Lids',
    parent: 'Head',
    at: [0, 1.0143 * 1.68 + 1.316 + 0.619 * (2.468 - 2.134), 0.261],
  });
  g.controls.push({ ...g.controls[0], name: 'Blink' });
  g.names.push('Lids', 'Blink');
  body(g, f);
  const count = g.p.length;
  face(g, f);
  fit(g, f, count);
  await saveFitted(saveModel(f ? 'Zhutang' : 'Yanzhou', g, colors));
}
