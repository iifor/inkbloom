import { expect, it } from 'vitest';
import { TUNING } from '@/content/tuning';
import { landscapeGeometry } from '@/systems/wilderness/distant-terrain';
import { createWilderness } from '@/world/wilderness/generator';

it('yields inside long distant-tile borders without changing their full-detail edge samples', () => {
  const world = createWilderness(42);
  let reads = 0;
  const terrainHeightAt = (x: number, z: number) => {
    reads++;
    return x * 0.01 + z * 0.02;
  };
  const work = landscapeGeometry(
    { ...world, terrainHeightAt },
    {
      x: 0,
      z: 0,
      size: TUNING.world.landscape.rootSize,
      key: 'remote',
    },
  );
  let next;
  do {
    reads = 0;
    next = work.next();
    // Each vertex reads height and four neighbours for its normal. No long
    // perimeter side is allowed to monopolise one generator step.
    expect(reads).toBeLessThanOrEqual(25);
  } while (!next.done);
  const geometry = next.value;
  try {
    const position = geometry.getAttribute('position'),
      normals = geometry.getAttribute('normal');
    const edge = new Set<number>();
    for (let i = 0; i < position.count; i++) {
      expect(position.getY(i)).toBeCloseTo(terrainHeightAt(position.getX(i), position.getZ(i)), 4);
      expect(normals.getY(i)).toBeGreaterThan(0);
      if (position.getX(i) === 0) edge.add(position.getZ(i));
    }
    for (let z = 0; z <= TUNING.world.landscape.rootSize; z += TUNING.world.cellSize)
      expect(edge.has(z)).toBe(true);
  } finally {
    geometry.dispose();
  }
});
