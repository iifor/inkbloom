import { Vector3 } from 'three';
import { clamp } from './forms.mjs';

// Bake a short-range visibility term into standard vertex colours. A
// Fibonacci sphere of depth projections is cheaper here than per-vertex
// ray queries. Keep distant limbs and moving ornaments out of the bake.
export function contactTint(mesh, finishes) {
  const { p, normals, tri, regions, parts } = mesh;
  const n = p.length;
  const size = 704,
    scale = (size - 4) / 5.8,
    inv = 1 / scale;
  const x = new Float32Array(n),
    y = new Float32Array(n),
    z = new Float32Array(n);
  const visible = new Float32Array(n),
    weights = new Float32Array(n);
  const depth = new Float32Array(size * size);
  const casts = parts.map(
    (name) =>
      ![
        'Features',
        'Crown',
        'Ornaments',
        'Pigments',
        'Scroll',
        'Locks',
        'Embroidery',
        'Belt',
        'Seal',
        'Markings',
        'Coattails',
        'TwinPlumes',
      ].includes(name),
  );
  const tags = regions.map((i) => parts[i]);
  const center = new Vector3(0, tags.includes('Hands') ? 1.93 : 1.45, 0);
  const passes = 64;
  for (let pass = 0; pass < passes; pass++) {
    const h = ((pass + 0.5) * 2) / passes - 1,
      r = Math.sqrt(1 - h * h),
      a = pass * 2.39996323;
    const view = new Vector3(Math.cos(a) * r, h, Math.sin(a) * r);
    const side = new Vector3(view.z, 0, -view.x).normalize(),
      up = view.clone().cross(side);
    const dx = size * 0.5 - center.dot(side) * scale,
      dy = size * 0.5 - center.dot(up) * scale;
    for (let i = 0; i < n; i++) {
      x[i] = dx + p[i].dot(side) * scale;
      y[i] = dy + p[i].dot(up) * scale;
      z[i] = p[i].dot(view);
    }
    depth.fill(-Infinity);
    for (let k = 0; k < tri.length; k += 3) {
      const i = tri[k],
        j = tri[k + 1],
        l = tri[k + 2];
      if (!casts[regions[i]]) continue;
      const x0 = x[i],
        y0 = y[i],
        x1 = x[j],
        y1 = y[j],
        x2 = x[l],
        y2 = y[l];
      const ax = x1 - x0,
        ay = y1 - y0,
        bx = x2 - x0,
        by = y2 - y0;
      const area = ax * by - ay * bx;
      if (Math.abs(area) < 1e-5) continue;
      const left = Math.max(0, Math.ceil(Math.min(x0, x1, x2))),
        right = Math.min(size - 1, Math.floor(Math.max(x0, x1, x2)));
      const top = Math.max(0, Math.ceil(Math.min(y0, y1, y2))),
        bottom = Math.min(size - 1, Math.floor(Math.max(y0, y1, y2)));
      for (let v = top; v <= bottom; v++)
        for (let u = left; u <= right; u++) {
          const b = ((u - x0) * by - (v - y0) * bx) / area,
            c = ((v - y0) * ax - (u - x0) * ay) / area;
          if (b < 0 || c < 0 || b + c > 1) continue;
          const d = z[i] + (z[j] - z[i]) * b + (z[l] - z[i]) * c,
            idx = v * size + u;
          if (d > depth[idx]) depth[idx] = d;
        }
    }
    for (let i = 0; i < n; i++) {
      const weight = normals[i].dot(view);
      if (weight <= 0.08) continue;
      const dz = depth[Math.round(y[i]) * size + Math.round(x[i])] - z[i];
      const bias = 0.003 + (inv * 0.68) / weight;
      weights[i] += weight;
      if (dz > bias) visible[i] += weight * clamp((dz - bias) * 128) * clamp(1 - dz / 0.31);
    }
  }
  const sum = new Float32Array(n),
    count = new Uint16Array(n);
  for (let i = 0; i < n; i++) visible[i] /= weights[i] || 1;
  // Low-pass across *connected* faces, so a curled finger does not smudge
  // the lighting of the next one, even when their tips touch.
  for (let pass = 0; pass < 2; pass++) {
    count.fill(0);
    sum.fill(0);
    for (let k = 0; k < tri.length; k += 3) {
      const a = tri[k],
        b = tri[k + 1],
        c = tri[k + 2];
      sum[a] += visible[b] + visible[c];
      sum[b] += visible[c] + visible[a];
      sum[c] += visible[a] + visible[b];
      count[a] += 2;
      count[b] += 2;
      count[c] += 2;
    }
    for (let i = 0; i < n; i++) if (count[i]) visible[i] = 0.49 * visible[i] + (0.51 * sum[i]) / count[i];
  }
  const rgba = new Uint8Array(n * 4);
  for (let i = 0; i < n; i++) {
    const kind = finishes[i],
      skin = ['skin', 'portrait', 'muscle', 'throat'].includes(kind);
    let k = clamp(1.45 * visible[i]);
    if (kind === 'portrait' || kind === 'throat') k *= 0.46;
    else if (tags[i] === 'Features' || kind === 'spiritEye') k = 0;
    else if (kind === 'hair' || kind === 'ink') k *= 0.71;
    else if (kind === 'gilt' || kind === 'crystal') k *= 0.5;
    k = Math.min(1, k + 0.416 * (mesh.jawShade?.[i] ?? 0));
    rgba.set(
      [
        Math.round(255 * (1 - (skin ? 0.48 : 0.7) * k)),
        Math.round(255 * (1 - 0.739 * k)),
        Math.round(255 * (1 - 0.623 * k)),
        255,
      ],
      4 * i,
    );
  }
  for (const seam of mesh.jawSeams ?? [])
    for (let c = 0; c < 3; c++) {
      const shade = Math.round(seam.reduce((sum, k) => sum + rgba[4 * k + c], 0) / seam.length);
      for (const k of seam) rgba[4 * k + c] = shade;
    }
  return rgba;
}
