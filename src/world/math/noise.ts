// Seeded 2D simplex noise plus the usual combinators. Pure arithmetic, so browser and Node
// produce identical values for the same seed.
import { Rng } from './rng';

export type Noise2D = (x: number, y: number) => number;

const F2 = 0.5 * (Math.sqrt(3) - 1);
const G2 = (3 - Math.sqrt(3)) / 6;
const G2_2 = 2 * G2;
const GRAD_X = new Int8Array([1, -1, 1, -1, 1, -1, 0, 0]);
const GRAD_Y = new Int8Array([1, 1, -1, -1, 0, 0, 1, -1]);

/** Simplex noise in roughly [-1, 1]. */
export function createNoise2D(seed: number): Noise2D {
  const rng = new Rng(seed);
  const p = new Uint8Array(256);
  for (let i = 0; i < 256; i++) p[i] = i;
  for (let i = 255; i > 0; i--) {
    const j = Math.floor(rng.next() * (i + 1));
    const t = p[i]!;
    p[i] = p[j]!;
    p[j] = t;
  }
  const perm = new Uint8Array(512);
  const permMod8 = new Uint8Array(512);
  for (let i = 0; i < 512; i++) {
    const v = p[i & 255]!;
    perm[i] = v;
    permMod8[i] = v & 7;
  }

  return (xin, yin) => {
    const s = (xin + yin) * F2;
    const i = Math.floor(xin + s);
    const j = Math.floor(yin + s);
    const t = (i + j) * G2;
    const x0 = xin - (i - t);
    const y0 = yin - (j - t);
    const i1 = x0 > y0 ? 1 : 0;
    const j1 = 1 - i1;
    const x1 = x0 - i1 + G2;
    const y1 = y0 - j1 + G2;
    const x2 = x0 - 1 + G2_2;
    const y2 = y0 - 1 + G2_2;
    const ii = i & 255;
    const jj = j & 255;

    let n0 = 0;
    let t0 = 0.5 - x0 * x0 - y0 * y0;
    if (t0 >= 0) {
      const g = permMod8[ii + perm[jj]!]!;
      t0 *= t0;
      n0 = t0 * t0 * (GRAD_X[g]! * x0 + GRAD_Y[g]! * y0);
    }

    let n1 = 0;
    let t1 = 0.5 - x1 * x1 - y1 * y1;
    if (t1 >= 0) {
      const g = permMod8[ii + i1 + perm[jj + j1]!]!;
      t1 *= t1;
      n1 = t1 * t1 * (GRAD_X[g]! * x1 + GRAD_Y[g]! * y1);
    }

    let n2 = 0;
    let t2 = 0.5 - x2 * x2 - y2 * y2;
    if (t2 >= 0) {
      const g = permMod8[ii + 1 + perm[jj + 1]!]!;
      t2 *= t2;
      n2 = t2 * t2 * (GRAD_X[g]! * x2 + GRAD_Y[g]! * y2);
    }

    return 70 * (n0 + n1 + n2);
  };
}

/** Fractal sum of octaves, normalised back to roughly [-1, 1]. */
export function fbm(noise: Noise2D, x: number, y: number, octaves = 4, lacunarity = 2, gain = 0.5): number {
  if (lacunarity === 2 && gain === 0.5) {
    if (octaves === 2) return (noise(x, y) + 0.5 * noise(x * 2, y * 2)) / 1.5;
    if (octaves === 3) return (noise(x, y) + 0.5 * noise(x * 2, y * 2) + 0.25 * noise(x * 4, y * 4)) / 1.75;
  }
  let sum = 0;
  let amp = 1;
  let freq = 1;
  let norm = 0;
  for (let o = 0; o < octaves; o++) {
    sum += amp * noise(x * freq, y * freq);
    norm += amp;
    amp *= gain;
    freq *= lacunarity;
  }
  return sum / norm;
}

/** 0 along ridges/valleys, rising to 1 away from them. Good for rivers. */
export const ridged = (noise: Noise2D, x: number, y: number): number => Math.abs(noise(x, y));

export const clamp = (v: number, lo: number, hi: number): number => (v < lo ? lo : v > hi ? hi : v);

export function smoothstep(edge0: number, edge1: number, x: number): number {
  const t = clamp((x - edge0) / (edge1 - edge0), 0, 1);
  return t * t * (3 - 2 * t);
}

export const lerp = (a: number, b: number, t: number): number => a + (b - a) * t;
