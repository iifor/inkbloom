import { clamp, mix, PI, sin, cos } from './forms.mjs';
// Dimensions before fitting the head. The two ends of the brows are
// independent, as are the lift and aperture of the eye and mouth.
const neutral = { width: 0.085, gap: 0.00007, smile: 0.012, skew: 0.002 };
const poses = {
  Joy: {
    width: 0.113,
    gap: 0.072,
    smile: 0.032,
    skew: 0,
    eye: 0.794,
    tilt: -0.014,
    arc: 0.014,
    inner: 0.012,
    outer: -0.018,
    arch: 0.011,
    ear: -0.15,
  },
  Smirk: {
    width: 0.102,
    gap: 0.006,
    smile: 0.022,
    skew: 0.023,
    eye: 0.83,
    tilt: 0.006,
    arc: -0.003,
    inner: -0.02,
    outer: -0.022,
    arch: 0.001,
    ear: 0.067,
  },
  Focus: {
    width: 0.074,
    gap: 0.00007,
    smile: -0.008,
    skew: 0,
    eye: 0.77,
    tilt: 0.018,
    arc: 0,
    inner: -0.032,
    outer: -0.013,
    arch: -0.016,
    ear: -0.18,
  },
  Angry: {
    width: 0.095,
    gap: 0.025,
    smile: -0.023,
    skew: -0.004,
    eye: 0.72,
    tilt: 0.034,
    arc: -0.009,
    inner: -0.064,
    outer: 0.002,
    arch: -0.031,
    ear: 0.41,
  },
  Surprise: {
    width: 0.048,
    gap: 0.091,
    smile: 0,
    skew: 0,
    eye: 1.226,
    tilt: -0.012,
    arc: 0.004,
    inner: 0.041,
    outer: 0.009,
    arch: 0.015,
    ear: -0.31,
  },
  Sad: {
    width: 0.079,
    gap: 0.003,
    smile: -0.031,
    skew: 0.001,
    eye: 0.91,
    tilt: -0.032,
    arc: -0.003,
    inner: 0.054,
    outer: -0.089,
    arch: -0.023,
    ear: 0.715,
  },
  Shy: {
    width: 0.059,
    gap: 0.0001,
    smile: 0.016,
    skew: -0.003,
    eye: 0.68,
    tilt: -0.025,
    arc: -0.012,
    inner: 0.018,
    outer: -0.055,
    arch: -0.009,
    ear: 0.24,
  },
  Sleepy: {
    width: 0.048,
    gap: 0.015,
    smile: 0.004,
    skew: 0.002,
    eye: 0.464,
    tilt: -0.01,
    arc: -0.014,
    inner: -0.018,
    outer: -0.059,
    arch: -0.013,
    ear: 0.53,
  },
};

export function headPoint(x, y, z, f) {
  const chin = clamp((2.453 - y) / 0.37);
  return [
    x * (f ? 0.551 : 0.581) * (1 - (f ? 0.292 : 0.262) * chin ** 1.83),
    1.0143 * 1.68 + 1.316 + 0.619 * (y - 2.134),
    0.604 * z,
  ];
}
function sculpt(g, indices, project, delta) {
  g.expressions = Object.entries(poses).map(([name, pose]) => {
    const changed = [],
      values = [];
    for (const i of indices) {
      const { x, y, z } = g.p[i];
      const dst = delta(i, name, pose, x, y, z);
      if (!dst) continue;
      const original = project(x, y, z),
        shift = project(...dst).map((v, k) => v - original[k]);
      if (shift.every((n) => Math.abs(n) < 1e-6)) continue;
      changed.push(i);
      values.push(...shift);
    }
    return { name, changed, values };
  });
}

export function sculptPortrait(g, f, cheek) {
  // Separate inner mouth, upper and lower vermilion. Their UV bands stay
  // fixed while the inner aperture closes to a fine seam.
  g.part('Features');
  const lips = g.p.length;
  const mouth = (spec, t, row) => {
    const s = Math.max(0.008, 1 - t * t);
    const base = spec === neutral;
    const x = (base ? (f ? 0.093 : 0.098) : spec.width * (f ? 0.968 : 1)) * t,
      arch = s ** 0.74;
    const curve =
      (f ? 2.243 : 2.236) +
      (base ? (f ? 0.022 : 0.016) : spec.smile) * t * t +
      spec.skew * t +
      (base && !f ? 0.004 * t : 0);
    const gap = (base && f ? 0.016 : spec.gap) * s ** (spec === poses.Surprise ? 0.56 : 0.816);
    const lip = arch * (f ? 0.0054 : 0.005);
    // Taper the tooth line toward both corners of the default smile.
    const ratio = clamp((row - 1) / 12);
    const h = base && f ? (ratio <= 0.833 ? 0.46 * ratio : 0.3833 + 3.7 * (ratio - 0.83333)) : ratio;
    const y = curve + gap * (h - 0.548) + (row === 0 ? -lip : row === 14 ? lip : 0);
    return [x, y, cheek(x, y) + 0.0062 + 0.0021 * arch];
  };
  g.surface('mouth', () =>
    g.skin(
      'umber',
      'Head',
      15,
      32,
      (j, a, i) => [...mouth(neutral, i / 16 - 1, j), 1 - j / 14, i / 32],
      false,
      false,
    ),
  );
  const landmarks = [];
  for (let i = 0; i < g.p.length; i++)
    if (g.parts[g.regions[i]] === 'Features' || g.finish[i] === 'portrait') landmarks.push(i);
  sculpt(
    g,
    landmarks,
    (x, y, z) => headPoint(x, y, z, f),
    (i, name, s, x, y, z) => {
      if (i >= lips) return mouth(s, ((i - lips) % 33) / 16 - 1, Math.floor((i - lips) / 33));
      const joint = g.names[g.bones[i * 4]],
        a = Math.abs(x),
        side = Math.sign(x);
      if (g.finish[i] === 'portrait') {
        if (z < 0.195 || y > 2.485) return;
        const mask = clamp((z - 0.195) / 0.113) * clamp((2.485 - y) / 0.078);
        const cheekLift =
          mask * mask * (3 - 2 * mask) * Math.exp(-(((a - 0.224) / 0.113) ** 2 + ((y - 2.344) / 0.06) ** 2));
        const chin = ((0.012 * s.gap) / 0.09) * Math.exp(-((x * x) / 0.016 + ((y - 2.157) / 0.05) ** 2));
        return [x, y + s.smile * 0.34 * cheekLift - chin, z + cheekLift * s.smile * 0.224];
      }
      if (joint === 'Blink') return;
      let h = y;
      if (joint === 'Lids') {
        const t = (a - 0.188) / (f ? 0.132 : 0.133);
        const squeeze = name === 'Smirk' && side < 0 ? -0.19 : 0;
        const aperture = s.eye + squeeze;
        h = 2.471 + (y - 2.471) * aperture + s.tilt * t + s.arc * (1 - clamp(t * t));
        // Concentrate compression at the lid margins. Keep the central
        // glints round even in offline tools with no runtime eye projection.
        if (g.finish[i] === 'lagoon' || g.finish[i] === 'citrine') {
          const center = 2.471 + (f ? 0.013 : 0.02) * t;
          const half =
            (y >= center
              ? (f ? 0.075 : 0.056) * (1 + 0.153 * t - 0.079 * t * t)
              : (f ? 0.066 : 0.051) * (1 - 0.041 * t)) *
            Math.max(0.0002, 1 - t * t) ** (f ? 0.675 : 0.754);
          const v = clamp(Math.abs(y - center) / half);
          h += (1 - aperture) * (y - center) * (1 - v * v) * 0.37;
        }
      } else {
        const t = clamp((a - 0.067) / 0.26);
        h += mix(s.inner, s.outer, t) + s.arch * sin(PI * t) + (name === 'Smirk' ? side * 0.041 : 0);
      }
      return [x, h, z + cheek(x, h) - cheek(x, y)];
    },
  );
}

export function sculptSpirit(g, brows) {
  const ids = [];
  for (let i = 0; i < g.p.length; i++) {
    const joint = g.names[g.bones[i * 4]];
    if (/^(Eyes|Ear[LR])$/.test(joint) || g.finish[i] === 'muzzle' || brows.has(i)) ids.push(i);
  }
  sculpt(
    g,
    ids,
    (...p) => p,
    (i, name, s, x, y, z) => {
      const a = Math.abs(x),
        sign = Math.sign(x),
        bone = g.names[g.bones[i * 4]];
      if (bone.startsWith('Ear')) {
        // Includes the flower and jewellery bound to the ear.
        const angle = -sign * (s.ear + (name === 'Smirk' ? sign * 0.318 : 0));
        const dx = x - sign * 0.39,
          dy = y - 1.99;
        return [
          sign * 0.39 + dx * cos(angle) - dy * sin(angle),
          1.99 + dy * cos(angle) + dx * sin(angle),
          z - 0.09 * s.ear * dy,
        ];
      }
      if (g.finish[i] === 'muzzle') {
        if (z < 1.35 || a > 0.266) return;
        const lift = 1.36 * (s.smile - 0.012) * (a / 0.17) ** 2 + (s.skew * x) / 0.12;
        const mask = Math.exp(-(((y - 1.455) / 0.071) ** 2 + (a / 0.194) ** 4));
        return [x, y + lift * mask - 0.21 * s.gap * mask, z + 0.31 * lift * mask];
      }
      const t = (a - 0.252) / 0.172;
      const tilt = s.tilt * 1.65 * t;
      if (bone === 'Eyes') {
        const asym = name === 'Smirk' && sign < 0 ? 0.25 : 0;
        const h =
          1.718 + (y - 1.718) * (0.19 + 0.81 * s.eye - asym) + tilt + 1.67 * s.arc * (1 - clamp(t * t));
        return [x, h, z - 0.23 * (h - y)];
      }
      const m = brows.get(i);
      const d =
        m === 'lash'
          ? (s.eye - 1) * 0.098 + tilt + 1.65 * s.arc * (1 - clamp(t * t))
          : mix(s.inner, s.outer, clamp(0.5 + t * 0.5)) * 0.97 + (name === 'Smirk' ? 0.05 * sign : 0);
      return [x, y + d, z - d * (m === 'lash' ? 0.22 : 0.64)];
    },
  );
}

// Only a small fraction of a full-body mesh changes with a facial pose.
// glTF sparse accessors leave every other delta at exactly zero.
export function morphTargets(g, mesh, add, accessors) {
  mesh.weights = g.expressions.map(() => 0);
  mesh.extras = { targetNames: g.expressions.map((t) => t.name) };
  mesh.primitives[0].targets = g.expressions.map(({ name, changed, values }) => {
    if (!changed.length || !values.every(Number.isFinite)) throw Error('Bad expression ' + name);
    const data = new Float32Array(values);
    const low = [0, 0, 0],
      high = [0, 0, 0];
    data.forEach((v, k) => {
      low[k % 3] = Math.min(low[k % 3], v);
      high[k % 3] = Math.max(high[k % 3], v);
    });
    const wide = changed.at(-1) > 65535;
    const sparse = {
      count: changed.length,
      indices: {
        bufferView: add(wide ? new Uint32Array(changed) : new Uint16Array(changed)),
        componentType: wide ? 5125 : 5123,
      },
      values: { bufferView: add(data) },
    };
    return {
      POSITION:
        accessors.push({
          type: 'VEC3',
          componentType: 5126,
          count: g.p.length,
          min: low,
          max: high,
          sparse,
        }) - 1,
    };
  });
}
