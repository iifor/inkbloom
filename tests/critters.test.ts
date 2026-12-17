import * as THREE from 'three';
import { describe, expect, it } from 'vitest';
import { Critters } from '@/engine/render/critters';
import { fireflyHabitat } from '@/systems/atmosphere/atmosphere';
import { WATER_LEVEL } from '@/world/wilderness/water-level';

/** The critters' point attributes (positions, glow, wing beat), read back for the test. */
const points = (
  c: Critters,
): { glow: Float32Array; flap: Float32Array; fly: Float32Array; bfly: Float32Array } => {
  const inner = c as unknown as {
    flyGlow: Float32Array;
    bflyFlap: Float32Array;
    flyPos: Float32Array;
    bflyPos: Float32Array;
  };
  return { glow: inner.flyGlow, flap: inner.bflyFlap, fly: inner.flyPos, bfly: inner.bflyPos };
};
const flat = (): number => 0;

describe('critters', () => {
  it('keeps insects out of water and cold patches even when nearby lowlands are active', () => {
    for (const height of [WATER_LEVEL - 1, 30]) {
      const c = new Critters(new THREE.Texture());
      c.update(1, 0, 0, () => height, { butterflies: 1, fireflies: 1, windX: 2, windZ: 1, warmCeiling: 20 });
      expect(points(c).flap.every(f => f < 0)).toBe(true);
      expect(points(c).glow.every(g => g === 0)).toBe(true);
      c.dispose();
    }
  });
  it('thins fireflies on the climb and removes them at mountain height', () => {
    expect([0, 12, 18, 24, 60].map(h => fireflyHabitat(WATER_LEVEL + h))).toEqual([1, 1, 0.5, 0, 0]);
  });
  it('none are out when the levels are zero, some when they are up', () => {
    const c = new Critters(new THREE.Texture());
    const calm = { windX: 0, windZ: 0 };
    for (let i = 0; i < 60; i++) c.update(1 / 30, 0, 0, flat, { fireflies: 0, butterflies: 0, ...calm });
    expect(points(c).glow.every((g) => g === 0)).toBe(true);
    expect(c['bflyGeom'].drawRange.count).toBe(0);
    expect(c['flyGeom'].drawRange.count).toBe(0);
    for (let i = 0; i < 120; i++) c.update(1 / 30, 0, 0, flat, { fireflies: 1, butterflies: 0.5, ...calm });
    expect(points(c).glow.some((g) => g > 0.5)).toBe(true);
    const out = c['bflyGeom'].drawRange.count;
    expect(out).toBeGreaterThan(5);
    expect(out).toBeLessThan(points(c).flap.length);
  });

  it('keep up with a walker: none are left far behind', () => {
    const c = new Critters(new THREE.Texture());
    const levels = { fireflies: 1, butterflies: 1, windX: 2, windZ: 0 };
    let x = 0;
    for (let i = 0; i < 30 * 40; i++) {
      x += 5 / 30;
      c.update(1 / 30, x, 0, flat, levels);
    }
    // Point positions are offsets from the player, not world coordinates.
    const { fly, bfly } = points(c);
    for (const pos of [fly, bfly])
      for (let i = 0; i < pos.length; i += 3) expect(Math.hypot(pos[i]!, pos[i + 2]!)).toBeLessThan(40);
  });

  it('float above the ground they are over', () => {
    const c = new Critters(new THREE.Texture());
    const hill = (): number => 12;
    c.update(1 / 30, 0, 0, hill, { fireflies: 1, butterflies: 1, windX: 0, windZ: 0 });
    const { fly, bfly } = points(c);
    for (const pos of [fly, bfly])
      for (let i = 1; i < pos.length; i += 3) {
        expect(pos[i]).toBeGreaterThan(12.1);
        expect(pos[i]).toBeLessThan(15);
      }
  });
});
