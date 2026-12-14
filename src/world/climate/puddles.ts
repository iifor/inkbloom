import { smoothstep } from '@/world/math/noise';

// Integer harmonics wrap on the 512 m floating-origin grid. Both the contact
// sampler and the paint pass see the same hollows, even far from the spawn.
const SCALE = 2 * Math.PI / 512;
const WAVES = [
  [63, 29, 0.39], [-37, 96, 0.31], [108, -85, 0.19], [186, 139, 0.11],
] as const;

export function rainPool(x: number, z: number, wet: number): number {
  if (wet <= 0.14) return 0;
  const u = (x % 512) * SCALE, v = (z % 512) * SCALE;
  const warp = Math.sin(43 * u - 37 * v);
  let hollow = 0;
  for (const [i, j, gain] of WAVES) hollow += gain * Math.sin(i * u + j * v + warp);
  return smoothstep(0.37, 0.51, hollow - (1 - wet) * 0.48) * smoothstep(0.14, 0.67, wet);
}

export const rainPoolGLSL = /* glsl */ `
float rainPool(vec2 local, float wet) {
  vec2 p = local * ${SCALE};
  float warp = sin(dot(p, vec2(43.0, -37.0)));
  float hollow = ${WAVES.map(([i, j, g]) =>
    `${g} * sin(dot(p, vec2(${i}.0, ${j}.0)) + warp)`).join(' + ')};
  return smoothstep(0.37, 0.51, hollow - (1.0 - wet) * 0.48) * smoothstep(0.14, 0.67, wet);
}`;
