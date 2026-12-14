import { DataUtils } from 'three';
import { expect, it } from 'vitest';
import { MAX_COLORS } from '@/content/palette';
import { SCENERY_TYPES } from '@/content/scenery';
import { buildScenery } from '@/systems/wilderness/build-scenery';

it.each(['flowers', 'berries'] as const)(
  'keeps the %s wash within its palette entry after half-float G-buffer quantization',
  (key) => {
    const kind = SCENERY_TYPES.findIndex((def) => def.key === key);
    for (const color of SCENERY_TYPES[kind]!.colors) {
      const geometry = buildScenery(
        { id: '-1,0:0', kind, x: 0, y: 0, z: 0, color },
        () => 0,
      );
      const codes = Array.from(geometry.getAttribute('aColor').array).filter((value) => value >= MAX_COLORS);
      const stored = codes.map((value) => DataUtils.fromHalfFloat(DataUtils.toHalfFloat(value)));
      expect(new Set(stored.map((value) => Math.floor(value) - MAX_COLORS))).toEqual(new Set([color]));
      expect(Math.max(...stored) - Math.min(...stored)).toBeGreaterThan(0.5);
      geometry.dispose();
    }
  },
);
