import { sculptSpirit } from './faces.mjs';
import { Form, colors, blend, sides, cos, sin, mix, clamp } from './forms.mjs';
import { saveModel } from './rig.mjs';
import { haunches, paws } from './sculpt.mjs';
import { animalRig } from './gait.mjs';
function sculpt(f) {
  const rig = animalRig(f),
    g = new Form(rig.names);
  const head = 'Head',
    chest = 'Chest';
  const dark = f ? 'mulberry' : 'deep',
    mid = f ? 'damson' : 'ocean',
    bright = f ? 'rose' : 'wave',
    glow = f ? 'flame' : 'foam',
    white = f ? 'dew' : 'ice',
    coat = f ? 'ink' : 'indigo';
  const tuft = (c, b, p, a = [1, 0, 0], n = 10) => g.sweep(c, b, p, a, n);
  haunches(g, f);
  g.part('Neck');
  tuft(
    coat,
    ({ y }) => blend(chest, 'Neck', (y - 1.2) / 0.42),
    [
      [0, 1.039, 0.48, 0.296],
      [0, 1.305, 0.583, 0.396],
      [0, 1.53, 0.693, 0.373],
      [0, 1.744, 0.9, 0.326],
    ],
    undefined,
    16,
  );
  g.part('Legs');
  for (const leg of rig.legs) paws(g, rig, leg, coat, dark, bright, glow);
  g.part('Ruff');
  for (const s of sides) {
    const flip = (p) => p.map(([x, ...a]) => [x * s, ...a]);
    for (let i = 0; i < (f ? 3 : 5); i++) {
      const y = 1.682 - 0.121 * i,
        x = 0.248 + 0.051 * sin(i * 0.75);
      tuft(
        i % 2 ? dark : coat,
        chest,
        flip([
          [x, y, 0.737, 0.1],
          [x + 0.099, y + 0.04, 0.539, 0.198, 0.109],
          [x + 0.11, y + 0.101, 0.234, 0.136, 0.127],
          [x + 0.099, y + 0.142, 0.063, 0.071, 0.073],
          [x + 0.01, y + 0.287, -0.17 + 0.033 * i, 0.003],
        ]),
        [0, 1, 0],
      );
      if (i % 2 === 0)
        tuft(
          i ? mid : bright,
          chest,
          flip([
            [x + 0.183, y + 0.089, 0.545, 0.008],
            [x + 0.235, y + 0.07, 0.367, 0.041, 0.021],
            [x + 0.213, y + 0.128, 0.195, 0.027, 0.021],
            [x + 0.139, y + 0.199, 0.032, 0.004],
          ]),
          [0, 1, 0],
        );
    }
  }
  for (let i = -2; i <= 2; i++) {
    const a = Math.abs(i);
    tuft(a === 0 ? dark : coat, chest, [
      [0.078 * i, 1.573, 0.904, 0.095],
      [0.121 * i, 1.318, 0.965 - 0.054 * a, 0.142, 0.108],
      [0.142 * i, 1.066 + 0.043 * a, 0.923 - 0.044 * a, 0.116, 0.093],
      [0.105 * i, 0.708 + 0.132 * a, 0.971 - 0.068 * a, 0.006],
    ]);
  }
  for (const s of sides) {
    tuft(mid, chest, [
      [s * 0.22, 1.283, 0.993, 0.006],
      [s * 0.136, 1.114, 1.036, 0.043, 0.017],
      [s * 0.062, 0.99, 1.031, 0.026, 0.018],
      [0, 0.903, 1.017, 0.002],
    ]);
  }
  g.part('Seal');
  for (const s of sides)
    tuft(
      f ? 'rose' : 'saffron',
      chest,
      [
        [0, 1.314, 1.063, 0.044],
        [s * 0.219, 1.395, 0.95, 0.061],
        [s * 0.364, 1.498, 0.78, 0.049],
        [s * 0.393, 1.529, 0.561, 0.038],
        [s * 0.23, 1.584, 0.343, 0.021],
      ],
      [0, 1, 0],
    );
  g.gem(chest, 0, 1.249, 1.083, 0.113, glow, 'gold');
  g.gem(chest, 0, 1.051, 1.036, 0.049, bright, glow);
  const brows = new Map();
  g.part('Face');
  // Broad ridge over the brows, tapering into the muzzle.
  g.rings(
    coat,
    head,
    [
      [1.322, 0.162, 0.24, 1.019],
      [1.39, 0.336, 0.377, 0.98],
      [1.501, 0.483, 0.447, 0.941],
      [1.703, 0.541, 0.498, 0.906],
      [1.87, 0.504, 0.46, 0.868],
      [2.032, 0.391, 0.375, 0.852],
      [2.128, 0.254, 0.265, 0.857],
      [2.169, 0.107, 0.123, 0.866],
    ],
    28,
  );
  const nose = f ? 1.572 : 1.676;
  // A single surface from the bridge of the nose to the chin. Paint the
  // mouth and cheek stripe in local coordinates so they stay on the muzzle.
  const muzzle = [
    [1.319, 0.094, nose - 0.156],
    [1.334, 0.169, nose - 0.087],
    [1.361, 0.249, nose - 0.051],
    [1.396, 0.324, nose - 0.028],
    [1.436, 0.391, nose - 0.006],
    [1.487, 0.428, nose + 0.004],
    [1.533, 0.422, nose - 0.008],
    [1.573, 0.358, nose - 0.049],
    [1.616, 0.267, nose - 0.104],
    [1.669, 0.169, 1.407],
    [1.724, 0.091, 1.366],
  ];
  g.surface('muzzle', () =>
    g.skin(dark, head, muzzle.length, 60, (j, a) => {
      const [y, w, front] = muzzle[j];
      const x = w * sin(a),
        d = cos(a);
      const z =
        1.067 +
        (d > 0 ? front - 1.067 : 0.114) * d -
        0.063 * Math.exp(-(((y - 1.547) / 0.11) ** 2)) * sin(a) ** 2;
      const h =
        y +
        0.065 * sin(a) ** 2 -
        0.009 * Math.exp(-((x * x) / 0.0021)) * Math.exp(-(((y - 1.463) / 0.039) ** 2));
      return [x, h, z, (1.757 - h) / 0.452, 0.5 + x / 0.94];
    }),
  );
  g.ball('soot', head, 0, 1.555, nose, 0.107, 0.064, 0.069, 0, 20, 9);
  g.ball(mid, head, 0, 1.592, nose + 0.045, 0.053, 0.012, 0.017, 0, 9, 4);
  for (const s of sides) {
    const flip = (p) => p.map(([x, ...a]) => [x * s, ...a]);
    const edge = (color, p, b = head, n = 10) => tuft(color, b, flip(p), [0, 1, 0], n);
    // Eyelids and narrow pupils on a separate animated blink joint.
    const yaw = s * 0.514;
    const orb = (color, r, t, z, x, y, d) =>
      g.ball(color, 'Eyes', s * r, t, z, x, y, d, s * (f ? 0.38 : 0.26), 18, 8, yaw);
    orb('soot', 0.253, 1.716, 1.34, 0.193, 0.117, 0.049);
    g.surface('spiritEye', () => orb(glow, 0.251, 1.724, 1.37, 0.157, 0.083, 0.045));
    const lashStart = g.p.length;
    edge('soot', [
      [0.085, 1.717, 1.414, 0.006],
      [0.18, 1.792, 1.405, 0.023],
      [0.323, 1.823, 1.326, 0.036],
      [0.453, 1.881, 1.198, 0.008],
    ]);
    const browStart = g.p.length;
    edge(bright, [
      [0.139, 1.845, 1.362, 0.003],
      [0.208, 1.906, 1.303, 0.036, 0.02],
      [0.362, 1.96, 1.161, 0.009],
    ]);
    for (let j = lashStart; j < g.p.length; j++) brows.set(j, j < browStart ? 'brow' : 'lash');
    for (let j = 0; j < 2; j++) {
      edge(j ? mid : glow, [
        [0.267, 1.588 - j * 0.062, 1.342, 0.004],
        [0.387, 1.616 - j * 0.059, 1.269, 0.022],
        [0.491, 1.708 - j * 0.067, 1.131, 0.022],
        [0.565, 1.768 - j * 0.083, 1.069, 0.002],
      ]);
    }
    for (let j = 0; j < 3; j++) {
      const y = 1.738 - j * 0.119;
      edge(j === 0 ? dark : coat, [
        [0.371, y, 1.114, 0.112, 0.11],
        [0.527, y - 0.002, 1.021, 0.122, 0.116],
        [0.647, y + 0.065, 0.852, 0.081, 0.071],
        [0.705 - j * 0.021, y + 0.194, 0.672, 0.003],
      ]);
      edge(j === 1 ? bright : mid, [
        [0.46, y - 0.03, 1.183, 0.004],
        [0.56, y + 0.009, 1.142, 0.041, 0.031],
        [0.625, y + 0.042, 1.05, 0.039, 0.026],
        [0.695, y + 0.094, 0.895, 0.031, 0.019],
        [0.711, y + 0.148, 0.77, 0.003],
      ]);
    }
  }
  g.part('Brow');
  // Seat the sockets tangent to the forehead, including the top facet.
  const crownStone = (y, z, r, c, rim, pitch) => {
    const i = g.p.length;
    g.gem(head, 0, y, z, r, c, rim);
    for (let j = i; j < g.p.length; j++) {
      const p = g.p[j],
        h = p.y - y,
        d = p.z - z;
      p.y = y + h * cos(pitch) + d * sin(pitch);
      p.z = z + d * cos(pitch) - h * sin(pitch);
      const n = g.normals[j],
        v = n.y;
      n.y = v * cos(pitch) + n.z * sin(pitch);
      n.z = n.z * cos(pitch) - v * sin(pitch);
    }
  };
  crownStone(1.979, 1.26, 0.106, glow, bright, 0.665);
  crownStone(1.835, 1.341, 0.041, white, mid, 0.462);
  for (const s of sides) {
    g.part('Ears');
    const ear = 'Ear' + (s === 1 ? 'L' : 'R');
    const flip = (path) => path.map(([x, ...a]) => [s * x, ...a]);
    const etip = f ? [0.791, 2.843, 0.478] : [0.937, 2.197, 0.646];
    tuft(
      coat,
      ear,
      flip([
        [0.31, 1.889, 0.847, 0.212, 0.135],
        [0.469, 2.042, 0.883, 0.196, 0.125],
        f ? [0.602, 2.333, 0.802, 0.169, 0.109] : [0.66, 2.13, 0.81, 0.147, 0.092],
        f ? [0.713, 2.599, 0.663, 0.111, 0.071] : [0.811, 2.165, 0.726, 0.081, 0.056],
        [...etip, 0.004],
      ]),
      [s, -0.78, 0.14],
      15,
    );
    tuft(
      mid,
      ear,
      flip([
        [0.397, 1.976, 0.973, 0.088, 0.037],
        [0.496, 2.1, 0.997, 0.118, 0.043],
        f ? [0.593, 2.341, 0.909, 0.109, 0.035] : [0.671, 2.147, 0.897, 0.093, 0.03],
        f ? [0.714, 2.659, 0.645, 0.004] : [0.884, 2.177, 0.715, 0.004],
      ]),
      [s, -0.78, 0.14],
    );
    tuft(
      glow,
      ear,
      flip([
        [0.463, 2.072, 1.032, 0.004],
        [0.546, 2.179, 1.026, 0.042, 0.03],
        f ? [0.581, 2.328, 0.955, 0.047, 0.022] : [0.667, 2.156, 0.94, 0.033, 0.021],
        f ? [0.691, 2.512, 0.809, 0.004] : [0.774, 2.163, 0.813, 0.004],
      ]),
      [s, -0.78, 0.14],
    );
    if (!f) {
      g.part('Crown');
      const antler = (c, p) => tuft(c, head, flip(p), [s, -0.5, 0.25], 12);
      g.surface('tip', () => {
        antler(bright, [
          [0.22, 2.004, 0.837, 0.113],
          [0.299, 2.262, 0.774, 0.104],
          [0.456, 2.378, 0.602, 0.083],
          [0.526, 2.524, 0.458, 0.067],
          [0.515, 2.636, 0.375, 0.056],
          [0.49, 2.731, 0.333, 0.039],
          [0.423, 2.822, 0.296, 0.003],
        ]);
        antler(glow, [
          [0.431, 2.375, 0.611, 0.068],
          [0.565, 2.395, 0.579, 0.067],
          [0.67, 2.466, 0.516, 0.056],
          [0.726, 2.575, 0.429, 0.041],
          [0.746, 2.716, 0.402, 0.003],
        ]);
        antler(bright, [
          [0.306, 2.273, 0.773, 0.072],
          [0.322, 2.355, 0.818, 0.065],
          [0.315, 2.418, 0.832, 0.055],
          [0.269, 2.57, 0.81, 0.004],
        ]);
      });
      antler('gold', [
        [0.254, 2.132, 0.801, 0.123],
        [0.264, 2.156, 0.799, 0.131],
        [0.278, 2.195, 0.794, 0.129],
        [0.283, 2.209, 0.791, 0.122],
      ]);
      g.gem(head, s * 0.277, 2.175, 0.925, 0.052, 'foam');
    } else if (s > 0) {
      g.part('Crown');
      g.flower(ear, 0.482, 2.085, 1.058, 0.179, 0.28, 'rose');
      for (let k = 0; k < 2; k++) {
        const x = 0.617 + k * 0.052;
        tuft(
          'gold',
          ear,
          [
            [0.561, 2.094, 1.058, 0.011],
            [x, 1.949, 0.979, 0.009],
            [x + 0.014, 1.864 - k * 0.084, 1.142, 0.008],
          ],
          undefined,
          7,
        );
        g.gem(ear, x + 0.014, 1.837 - k * 0.084, 1.142, 0.042, 'flame');
      }
    }
  }
  g.part('BrushTail');
  const coatTail = (k) => {
    const path = rig.tail.map(([x, y, z], i) => [
      x + k * [0, 0.22, 0.51, 0.784, 0.981, 1.261][i],
      y - (k ? i * 0.097 : 0),
      z + (k ? i * 0.071 : 0),
    ]);
    const at = (u, w, d = w) => [
      ...path[Math.floor(u)].map((x, i) => mix(x, path[Math.min(5, Math.floor(u) + 1)][i], u % 1)),
      w,
      d,
    ];
    const tailBind = (p) => {
      let t = 0,
        best = Infinity;
      for (let j = 0; j < 5; j++) {
        const a = path[j],
          b = path[j + 1],
          dir = a.map((v, i) => b[i] - v),
          q = p.toArray();
        const r = clamp(
          dir.reduce((v, d, i) => v + d * (q[i] - a[i]), 0) / dir.reduce((s, v) => s + v * v, 0),
        );
        const dist = dir.reduce((v, d, i) => v + (q[i] - a[i] - d * r) ** 2, 0);
        if (dist < best) {
          best = dist;
          t = j + r;
        }
      }
      const i = Math.min(4, Math.floor(t));
      return blend('Tail' + i, 'Tail' + (i + 1), t - i);
    };
    const r = f ? 0.226 : 0.312;
    // Keep the plume's dark root, colour break and pale tip on one
    // uninterrupted skin. The three smaller brushes fan out over that core.
    g.surface('tip', () =>
      tuft(
        bright,
        tailBind,
        [
          at(0, 0.113),
          at(0.55, r * 0.641),
          at(1.28, r * 0.872),
          at(1.95, r),
          at(2.65, 1.023 * r),
          at(3.14, r),
          at(3.625, r * 0.891),
          at(4.23, r * 0.596),
          at(4.633, r * 0.304),
          at(5, 0.005),
        ],
        undefined,
        24,
      ),
    );
    for (const s of [-1, 0, 1]) {
      const curl = (t, w, dx, dy, dz) => {
        const [x, y, z] = at(t);
        return [x + s * dx * r, y + dy * r, z + dz * r, w * r, w * r * 0.67];
      };
      tuft(
        s ? dark : mid,
        tailBind,
        [
          curl(0.45, 0.15, 0.29, 0.43, 0),
          curl(1.61, 0.57, 0.765, 0.39, 0.28),
          curl(2.45, 0.607, 0.825, 0.31, 0.687),
          curl(3.161, 0.522, 0.788, 0.411, 0.652),
          curl(4.11, 0.253, 0.612, 0.456, 0.412),
          curl(4.701 + s * 0.112, 0.005, 0.938, 0.854, 0.309),
        ],
        [1, 0, 0],
        12,
      );
      tuft(s ? bright : glow, tailBind, [
        curl(2.181, 0.009, 0.731, 0.478, 1.112),
        curl(3.05, 0.245, 0.898, 0.596, 0.951),
        curl(3.915, 0.218, 0.801, 0.597, 0.674),
        curl(4.701 + s * 0.112, 0.002, 0.938, 0.85, 0.315),
      ]);
    }
  };
  coatTail(0);
  if (f) {
    g.part('TwinPlumes');
    coatTail(-1);
    coatTail(1);
  }
  sculptSpirit(g, brows);
  saveModel(f ? 'Zhutang-Ink' : 'Yanzhou-Ink', g, colors, rig);
}
sculpt(false);
sculpt(true);
