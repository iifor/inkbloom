import { Matrix4 } from 'three';
import { expect, it } from 'vitest';
import { color } from '@/content/palette';
import { GeometryBuilder } from '@/engine/render/geometry-builder';
import { appendTree } from '@/systems/wilderness/tree-geometry';
import { appendLandmarks, lookoutFlag } from '@/systems/wilderness/build-landmarks';
import type { Wilderness } from '@/world/wilderness/generator';
import type { WildChunk } from '@/world/wilderness/chunk';

it('keeps root foliage local, finite and out of the distant tree batch', () => {
  for (const pigment of [color('leaf'), color('canopy'), color('grass')]) {
    for (const distant of [false, true]) {
      const builder = new GeometryBuilder();
      appendTree(builder, pigment, new Matrix4(), distant, pigment === color('grass') ? 'willow' : undefined);
      const tree = builder.build();
      const positions = tree.getAttribute('position');
      const codes = tree.getAttribute('aColor');
      let roots = 0;
      for (let i = 0; i < positions.count; i++) {
        if (codes.getX(i) !== color('forest')) continue;
        expect(Math.hypot(positions.getX(i), positions.getZ(i))).toBeLessThan(0.8);
        expect(positions.getY(i)).toBeLessThan(0.23);
        roots++;
      }
      expect(roots > 0).toBe(!distant);
      expect(tree.getAttribute('normal').array.every(Number.isFinite)).toBe(true);
      tree.dispose();
    }
  }
});

it('keeps the summit ties below the animated flag and leaves the pole aligned on sloping terrain', () => {
  const w = { heightAt: (x: number, z: number) => 17 + x * 0.12 - z * 0.09 } as Wilderness;
  const l = { id: 'l1_2', x: 3, y: 17, z: 4, seed: 170034376, flag: color('red') };
  const flag = lookoutFlag(l, w);
  const builder = new GeometryBuilder();
  appendLandmarks({ springs: [], lookouts: [l] } as unknown as WildChunk, w, builder);
  const g = builder.build();
  const p = g.getAttribute('position'), codes = g.getAttribute('aColor');
  let knots = 0;
  for (let i = 0; i < p.count; i++) {
    if (codes.getX(i) === l.flag) {
      expect(p.getY(i)).toBeLessThan(flag.y - flag.height);
      knots++;
    }
    if (p.getY(i) > flag.y) {
      expect(Math.abs(p.getX(i) - flag.x)).toBeLessThan(0.06);
      expect(Math.abs(p.getZ(i) - flag.z)).toBeLessThan(0.06);
    }
  }
  expect(knots).toBeGreaterThan(0);
  expect(g.boundingBox!.max.y).toBeCloseTo(flag.y + 0.05);
  g.dispose();
});
