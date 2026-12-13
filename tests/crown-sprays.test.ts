import { Matrix4 } from 'three';
import { expect, it } from 'vitest';
import { color } from '@/content/palette';
import { GeometryBuilder, TREE_FOLIAGE } from '@/engine/render/geometry-builder';
import { appendTree, appendRemoteTree } from '@/systems/wilderness/tree-geometry';

it('keeps painted sprays inside their own tiles and off the wood and distant meshes', () => {
  for (const [palette, kind] of [
    [color('leaf'), undefined], [color('canopy'), undefined], [color('yellow'), 'blossom'],
    [color('grass'), 'willow'], [color('leaf'), 'great'],
  ] as const) {
    for (const tier of [0, 1, 2]) {
      const builder = new GeometryBuilder();
      if (tier === 2) appendRemoteTree(builder, palette, new Matrix4(), kind);
      else appendTree(builder, palette, new Matrix4(), tier === 1, kind);
      const g = builder.build();
      const uv = g.getAttribute('aPane');
      try {
        if (tier !== 0) {
          expect(uv).toBeUndefined();
          continue;
        }
        const p = g.getAttribute('position'), tags = g.getAttribute('aSurface');
        expect(uv.count).toBe(p.count);
        if (!kind) {
          // Above the undergrowth, a solid foliage hull would close all the
          // gaps even if every outer spray had a correct cutout texture.
          let painted = 0;
          for (let v = 0; v < p.count; v++) {
            if (tags.getX(v) !== TREE_FOLIAGE || p.getY(v) <= 0.35) continue;
            if (uv.getX(v) === 0) throw new Error('opaque leaf above the trunk');
            painted++;
          }
          expect(painted).toBeGreaterThan(0);
        }
        const tiles = new Set<number>();
        const index = g.index!;
        let coveredArea = 0, tileArea = 0;
        for (let i = 0; i < index.count; i += 3) {
          const a = index.getX(i);
          if (uv.getX(a) === 0) continue;
          const us: number[] = [], vs: number[] = [];
          for (let j = 0; j < 3; j++) {
            const v = index.getX(i + j);
            expect(tags.getX(v)).toBe(TREE_FOLIAGE);
            us.push(uv.getX(v) + 2.25);
            vs.push(uv.getY(v));
          }
          const u = Math.floor(Math.min(...us) * 2), v = Math.floor(Math.min(...vs) * 2);
          expect([0, 1]).toContain(u);
          expect([0, 1]).toContain(v);
          expect(Math.max(...us)).toBeLessThanOrEqual((u + 1) / 2);
          expect(Math.max(...vs)).toBeLessThanOrEqual((v + 1) / 2);
          if (!kind) {
            // Compare the tapered spray with its full rectangular UV
            // footprint. Folded halves share the same full tile height.
            const [ax, bx, cx] = us as [number, number, number];
            const [ay, by, cy] = vs as [number, number, number];
            coveredArea += Math.abs((bx - ax) * (cy - ay) - (by - ay) * (cx - ax)) / 2;
            if (ay === v / 2 && by === ay) tileArea += Math.abs(bx - ax) * 0.5;
            if (by === v / 2 && cy === by) tileArea += Math.abs(cx - bx) * 0.5;
            if (cy === v / 2 && ay === cy) tileArea += Math.abs(ax - cx) * 0.5;
          }
          tiles.add(v * 2 + u);
        }
        expect(tiles.size).toBe(4);
        if (!kind) {
          expect(index.count / 3).toBeLessThan(2400);
          expect(coveredArea / tileArea).toBeGreaterThan(0.65);
          expect(coveredArea / tileArea).toBeLessThan(0.8);
        }
      } finally {
        g.dispose();
      }
    }
  }
});
