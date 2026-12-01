import { expect, it } from 'vitest';
import { createWilderness } from '@/world/wilderness/generator';

it('preserves ground samples across tile edges, negative coordinates and cache eviction', () => {
  const world = createWilderness(4242);
  const points = [-128.01, -128, -127.99, -0.01, 0, 0.01, 127.99, 128, 128.01];
  const expected = points.flatMap((x) => points.map((z) => [x, z, world.heightAt(x, z)] as const));
  for (let i = 0; i < 140; i++) world.heightAt(20000 + i * 128, 20000);
  for (const [x, z, height] of expected.reverse()) {
    expect(world.heightAt(x, z)).toBe(height);
    expect(world.heightAt(x, z)).toBe(height);
  }
});
