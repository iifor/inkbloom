import { expect, it } from 'vitest';
import { AnimationCadence } from '@/systems/figures/animation-cadence';

it('reduces distant pose updates while preserving elapsed animation time', () => {
  for (const [distance, expected] of [[0, 60], [30, 30], [60, 15]]) {
    const cadence = new AnimationCadence();
    let updates = 0, elapsed = 0;
    for (let i = 0; i < 60; i++) {
      const dt = cadence.step(1 / 60, distance! ** 2);
      if (dt) updates++;
      elapsed += dt;
    }
    expect(updates).toBe(expected);
    expect(elapsed).toBeCloseTo(1);
  }
});

it('immediately refreshes on returning nearby and retains pending time', () => {
  const cadence = new AnimationCadence();
  expect(cadence.step(1 / 60, 10000)).toBe(0);
  expect(cadence.step(1 / 60, 0)).toBeCloseTo(2 / 60);
  expect(cadence.step(1 / 60, 0)).toBeCloseTo(1 / 60);
});
