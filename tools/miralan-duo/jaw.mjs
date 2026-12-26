import { CubicBezierCurve3 } from 'three';
import { sin, cos, PI, mix, clamp, blend } from './forms.mjs';
import { headPoint } from './faces.mjs';
export const ease = (t) => clamp(t) ** 2 * (3 - 2 * clamp(t));
const bell = (x) => Math.exp(-x * x);
// Keep the facial sampling coordinates. Subdivide only the two ears.
// The duplicate at the nape separates the two ends of the portrait atlas.
const meridian = (i) => {
  const t = (2 * PI * i) / 132 - PI;
  return t - 0.59 * sin(t) - 0.066 * sin(2 * t);
};
export const angles = Array.from({ length: 132 }, (_, i) => {
  const a = Math.abs(meridian(i + 0.5));
  const n = a > 1.07 && a < 1.78 ? 5 : 1;
  return Array.from({ length: n }, (_, k) => meridian(i + k / n));
})
  .flat()
  .concat(PI);

export function pinna(a, x, y, z, f) {
  const l = Math.abs(a),
    s = Math.sign(a);
  const v = (y - 2.431) / (f ? 0.116 : 0.122);
  const u = (l - 1.397 - 0.048 * v - 0.022 * v * v) / (0.208 * (1 + 0.186 * (ease(0.5 + 0.5 * v) * 2 - 1)));
  const r = Math.hypot(u, v);
  const rim =
    bell((r - 0.788) / 0.147) *
    (0.46 + 0.54 * ease((v + 0.78) / 0.51)) *
    (0.71 + 0.29 * ease((u + 0.75) / 0.455));
  const bowl = bell((u + 0.113) / 0.323) * bell((v + 0.142) / 0.304);
  const stem = bell((u - 0.255 + 0.54 * (v + 0.075) ** 2) / 0.148) * bell(v / 0.533);
  const fork = bell((u + 0.85 * v - 0.322) / 0.117) * bell((v - 0.345) / 0.227);
  const tragus = bell((u + 0.49) / 0.156) * bell((v + 0.158) / 0.253);
  const lobe = bell((u - 0.01) / 0.491) * bell((v + 0.737) / 0.237);
  const height =
    (1 - ease((r - 0.726) / 0.459)) *
    (0.046 +
      0.024 * rim -
      0.019 * bowl +
      0.032 * stem +
      0.022 * fork +
      0.026 * tragus +
      0.025 * lobe +
      0.011 * u -
      0.009 * v) *
    (f ? 0.81 : 0.865);
  const pigment = mix(
    Math.abs(x),
    Math.min(0.499, Math.max(0.361, 0.4285 + 0.052 * u)),
    ease((l - 0.939) / 0.178),
  );
  return [
    l === PI ? 0 : x + s * height,
    y - 0.009 * lobe,
    z - 0.12 * height,
    (2.858 - y) / 0.78,
    0.5 + s * pigment,
  ];
}
// Constant twist per unit length through the middle of the neck, with
// quadratic ramps at either end to match the adjacent rigid sections.
export function headWeight(y) {
  const t = clamp((y - 1.978) / 0.146),
    h = 0.142;
  const ramp = t < h ? (t * t) / (2 * h) : t > 1 - h ? 1 - h - (1 - t) ** 2 / (2 * h) : t - h * 0.5;
  return ramp / (1 - h);
}
export function joinJaw(g, f, head, scale) {
  const n = angles.length,
    rows = 30;
  g.part('Face');
  const paths = angles.map((a, i) => {
    const b = g.neckTop + (i % (n - 1)),
      e = g.portraitStart + i,
      base = g.p[b],
      end = g.p[e];
    const front = clamp(cos(a)) ** 2;
    const ridge = base.clone().lerp(end, 0.558 + 0.135 * front);
    const h = 2.081 + 0.068 * (1 - cos(a)) + 0.071 * sin(a) ** 2 + 0.047 * front * (1 - front);
    ridge.y = head + (headPoint(0, h, 0, f)[1] - 3.048) * scale[1];
    ridge.z = mix(ridge.z, 0.006 + (0.604 * 0.321 - 0.006) * scale[2], front);
    ridge.x *= 1 - (f ? 0.209 : 0.17) * front;
    // Ease the upper neck into a shallow submental hollow. Continue
    // along the underside of the mandible before turning up into the lip.
    const recess = base.clone().lerp(ridge, 0.107 + 0.069 * front);
    recess.y = mix(base.y, ridge.y, 0.52) + 0.036 * front;
    const up = base
      .clone()
      .sub(g.p[b - n + 1])
      .normalize();
    const tangent = ridge.clone().sub(base);
    tangent.y *= 1.14 * (1 - front * front);
    tangent.normalize();
    const under = ridge.clone().sub(base);
    under.y *= 1.02 - 1.172 * front;
    under.normalize();
    const upper = g.p[e + n].clone().sub(end).normalize();
    const low = base.distanceTo(recess),
      mid = recess.distanceTo(ridge),
      high = ridge.distanceTo(end);
    return [
      new CubicBezierCurve3(
        base,
        base.clone().addScaledVector(up, low * 0.52),
        recess.clone().addScaledVector(under, -low * (0.275 - 0.159 * front)),
        recess,
      ),
      new CubicBezierCurve3(
        recess,
        recess.clone().addScaledVector(under, mid * 0.334),
        ridge.clone().addScaledVector(tangent, -mid * 0.347),
        ridge,
      ),
      new CubicBezierCurve3(
        ridge,
        ridge.clone().addScaledVector(tangent, high * 0.356),
        end.clone().addScaledVector(upper, -high * 0.331),
        end,
      ),
    ];
  });
  const morphs = g.expressions.map(({ changed, values }) => {
    const delta = Array(n);
    for (const [k, id] of changed.entries()) {
      const i = id - g.portraitStart;
      if (i >= 0 && i < n) delta[i] = values.slice(k * 3, k * 3 + 3);
    }
    return delta;
  });
  const first = g.p.length;
  g.jawFirst = first;
  g.jawRows = rows;
  g.jawShade = [];
  g.jawSeams = [];
  // The first ring is split for the wardrobe slot and the two UV islands.
  // Its positions, joint weights, normals and occlusion are identical.
  g.surface('portrait', () => {
    for (let j = 0; j < rows; j++) {
      const t = j / rows,
        amount = headWeight(2.082);
      const bind = blend('Neck', 'Head', mix(amount, 1, ease(t / 0.85)));
      for (const [i, segments] of paths.entries()) {
        const path = j / 10;
        const p = segments[Math.floor(path)].getPoint(path % 1);
        const e = g.portraitStart + i;
        const id = g.vertex(p, f ? 'skin' : 'tan', bind, mix(1, g.uv[2 * e + 1], ease(t)), g.uv[2 * e]);
        // A soft, warm reflected shadow follows the jaw into the neck.
        // Fade out before both boundaries and underneath the hairline.
        const front = ease((cos(angles[i]) + 0.48) / 0.859);
        const edge = 0.692 + 0.084 * (1 - clamp(cos(angles[i])));
        const contour = ease((edge - t) / 0.157) * ease(t / 0.243);
        g.jawShade[id] = contour * (0.16 + 0.84 * front);
        if (!j && i < n - 1) g.jawSeams.push([g.neckTop + (i % (n - 1)), id]);
        else
          for (const [k, delta] of morphs.entries())
            if (delta[i]) {
              const exp = g.expressions[k];
              exp.changed.push(id);
              exp.values.push(...delta[i].map((d) => d * ease(t)));
            }
      }
    }
    for (let j = 0; j < rows; j++) {
      const from = first + j * n,
        to = j === rows - 1 ? g.portraitStart : from + n;
      for (let i = 0; i < n - 1; i++) {
        g.face(from + i, from + i + 1, to + i);
        g.face(to + i, from + i + 1, to + i + 1);
      }
    }
  });
  g.jawSeams[0].push(first + n - 1);
  for (const [base, count] of [
    [g.portraitStart, g.portraitRows],
    [first + n, rows - 1],
  ]) {
    for (let j = 0; j < count; j++) g.jawSeams.push([base + j * n, base + (j + 1) * n - 1]);
  }
}
