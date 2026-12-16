import { createHash } from 'node:crypto';
import { expect, it } from 'vitest';
import { generateCity, placeCity } from '@/world/city/layout';
import { villageLawnKind } from '@/world/city/lawn';

it('preserves paving, fields and lawn across village sizes and fractional world offsets', () => {
  const hash = createHash('sha256');
  for (const chunks of [1, 2, 3, 5]) for (const seed of [19, 77]) {
    // Preserve the pre-landmark scan as a control. The new footprint has its
    // own checks against this control in cathedral.test.ts.
    const original = { ...generateCity('lawn-parity', seed, chunks), cathedral: null };
    for (const offset of [{ x: 0, z: 0 }, { x: -6100.25, z: 2300.75 }]) {
      const city = placeCity(original, offset), n = city.size + 2, values = new Int8Array(n * n);
      for (let z = -1; z <= city.size; z++) for (let x = -1; x <= city.size; x++)
        values[(z + 1) * n + x + 1] = villageLawnKind(city, city.ox + x + 0.5, city.oz + z + 0.5);
      hash.update(values);
    }
  }
  // Captured from the original square scan: all 2,578,496 classifications match.
  expect(hash.digest('hex')).toBe('8db0b01634a05841b3d309dc3a48545f0b6d67a0a3619cd3477e5e49d1480ca7');
});
