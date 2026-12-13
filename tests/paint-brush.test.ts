import * as THREE from 'three';
import { expect, it } from 'vitest';
import { makeNoise } from '@/engine/render/paint-pass';
import { NOISE_SIZE } from '@/engine/render/paint-shader';

it('bakes continuous brush marks without changing the noise used by weather, water or terrain', () => {
  const texture = makeNoise();
  try {
    expect(texture.format).toBe(THREE.RGFormat);
    expect([texture.wrapS, texture.wrapT]).toEqual([THREE.RepeatWrapping, THREE.RepeatWrapping]);
    const data = texture.image.data as Uint8Array;
    const n = NOISE_SIZE;
    expect(data.length).toBe(2 * n * n);
    let seed = 0x9e3779b9, mismatch = 0;
    for (let i = 0; i < data.length; i += 2) {
      seed ^= seed << 13;
      seed ^= seed >>> 17;
      seed ^= seed << 5;
      if (data[i] !== (seed & 255)) mismatch++;
    }
    expect(mismatch).toBe(0);
    const dab = (x: number, y: number) => data[2 * (x + y * n) + 1]!;
    let edge = 0, interior = 0, contrast = 0;
    for (let k = 0; k < n; k++) {
      edge += Math.abs(dab(n - 1, k) - dab(0, k)) + Math.abs(dab(k, n - 1) - dab(k, 0));
      interior += Math.abs(dab(0, k) - dab(1, k)) + Math.abs(dab(k, 0) - dab(k, 1));
      contrast += Math.abs(dab(0, k) - dab(n / 2, k)) + Math.abs(dab(k, 0) - dab(k, n / 2));
    }
    expect(contrast).toBeGreaterThan(n * 50);
    expect(edge).toBeLessThan(contrast / 2);
    expect(interior).toBeLessThan(contrast / 2);
  } finally {
    texture.dispose();
  }
});
