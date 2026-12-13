import { Matrix4, Vector2, Vector3 } from 'three';
import { expect, it } from 'vitest';
import { color } from '@/content/palette';
import { GeometryBuilder, NO_SURFACE, TREE_FOLIAGE } from '@/engine/render/geometry-builder';
import { windOrigin } from '@/engine/render/wind-front';
import { makeWindMap, sampleWindMap } from '@/engine/render/wind-map';
import { appendTree } from '@/systems/wilderness/tree-geometry';

it('keeps grass roots, ground and ripples on the same wind tile across origin snaps', () => {
  const wind = makeWindMap(123);
  const origin = new Vector2(), offset = new Vector2(), expected = new Vector2(), sample = new Vector2();
  const p = new Vector2(1460970.125, -1460900.625);
  try {
    for (const t of [0, 95.99, 96.01, 1461000.01]) {
      const travel = new Vector2(t, -t);
      sampleWindMap(wind, p.x - t, p.y + t, expected);
      for (const shift of [-512, 0, 512]) {
        origin.copy(p).divideScalar(512).round().multiplyScalar(512).addScalar(shift);
        windOrigin(offset, origin, travel);
        expect(Math.max(Math.abs(offset.x), Math.abs(offset.y))).toBeLessThan(96);
        sampleWindMap(wind, p.x - origin.x + offset.x, p.y - origin.y + offset.y, sample);
        expect(sample.distanceTo(expected)).toBeLessThan(1e-7);
      }
    }
  } finally {
    wind.dispose();
  }
});

it('marks seasonal leaves for dappled shadows without opening holes in the trunk or painted walls', () => {
  for (const kind of [undefined, 'willow', 'great', 'bamboo', 'palm', 'blossom'] as const) {
    for (const far of [false, true]) {
      const g = new GeometryBuilder();
      appendTree(g, color('yellow'), new Matrix4(), far, kind);
      const tree = g.build();
      try {
        const pigments = tree.getAttribute('aColor'), surfaces = tree.getAttribute('aSurface');
        let leaves = 0, understory = 0, wrong = 0;
        for (let i = 0; i < pigments.count; i++) {
          const pigment = pigments.getX(i);
          const leaf = pigment === color('yellow');
          const shrub = !far && kind === 'willow' && (pigment === color('forest') || pigment === color('leaf'));
          if (leaf) leaves++;
          if (shrub) understory++;
          if (surfaces.getX(i) !== (leaf || shrub ? TREE_FOLIAGE : NO_SURFACE)) wrong++;
        }
        expect(leaves).toBeGreaterThan(0);
        expect(understory > 0).toBe(!far && kind === 'willow');
        expect(leaves + understory).toBeLessThan(pigments.count);
        expect(wrong).toBe(0);
      } finally {
        tree.dispose();
      }
    }
  }
  const g = new GeometryBuilder();
  g.box(new Vector3(), new Vector3(1, 1, 1), { px: color('yellow') });
  const wall = g.build();
  expect(wall.getAttribute('aSurface').getX(0)).toBe(NO_SURFACE);
  wall.dispose();
});
