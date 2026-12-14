import { expect, it } from 'vitest';
import { pondWaves, seaWaves, windWaves } from '@/engine/render/water-spectrum';

it('keeps the broad swells faster than the ripples and normalises each wave band', () => {
  for (const waves of [pondWaves, windWaves, seaWaves]) {
    expect(waves.reduce((sum, wave) => sum + wave.weight, 0)).toBeCloseTo(1);
    let previousSpeed = Infinity;
    for (const wave of waves) {
      const k = Math.hypot(wave.kx, wave.kz);
      expect(wave.omega ** 2).toBeCloseTo(9.81 * k, 8);
      expect(Math.hypot(wave.dx, wave.dz)).toBeCloseTo(1, 8);
      expect(wave.omega / k).toBeLessThan(previousSpeed);
      previousSpeed = wave.omega / k;
    }
  }
});

it('limits pond fetch and keeps the slope response similar for all wind bearings', () => {
  expect(pondWaves.every(wave => wave.wavelength < 3)).toBe(true);
  for (let i = 0; i < 24; i++) {
    const angle = i * Math.PI / 12;
    const response = pondWaves.reduce((sum, { dx, dz, weight }) =>
      sum + weight * (dx * Math.cos(angle) + dz * Math.sin(angle)) ** 2, 0);
    expect(response).toBeGreaterThan(0.4);
    expect(response).toBeLessThan(0.6);
  }
});

it('preserves wave height and reflected slope across a floating-origin shift', () => {
  for (const wave of [...pondWaves, ...seaWaves, ...windWaves]) {
    // The GLSL coefficients are packed to nine decimal places on the CPU.
    const phase = (x: number, z: number) =>
      x * +wave.kx.toFixed(9) + z * +wave.kz.toFixed(9) - 47.5 * wave.omega;
    const at = phase(503.625, -500.75);
    for (const [x, z] of [[512, 0], [0, -512], [512, -512]] as const) {
      const after = phase(503.625 - x, -500.75 - z);
      expect(Math.sin(after)).toBeCloseTo(Math.sin(at), 5);
      expect(Math.cos(after)).toBeCloseTo(Math.cos(at), 5);
    }
  }
});
