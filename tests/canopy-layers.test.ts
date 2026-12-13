import { Matrix4 } from 'three';
import { expect, it } from 'vitest';
import { color } from '@/content/palette';
import { GeometryBuilder, TREE_FOLIAGE } from '@/engine/render/geometry-builder';
import { appendTree, appendRemoteTree } from '@/systems/wilderness/tree-geometry';
import { growTree } from '@/systems/wilderness/tree-growth';

it('keeps interior, mantle and tip labels aligned with their banks', () => {
  for (const habit of ['oak', 'spire', 'maple', 'blossom'] as const) {
    const { leaves, layers } = growTree(habit);
    expect(layers.length).toBe(leaves.length);
    expect([0, 1, 2].map(n => layers.filter(k => k === n).length)).toEqual([6, 17, 8]);
  }
});

it('pins each leaf fan, never flexes bark and leaves distant batches untouched', () => {
  const id = new Matrix4();
  for (const tier of [0, 1, 2]) {
    const tree = new GeometryBuilder(), batch = new GeometryBuilder();
    if (tier === 2) appendRemoteTree(tree, color('leaf'), id);
    else appendTree(tree, color('leaf'), id, tier === 1);
    batch.append(tree, id);
    batch.append(tree, new Matrix4().makeTranslation(6, 0, 0));
    const geometry = batch.build();
    try {
      const flex = geometry.getAttribute('aCrownFlex');
      if (tier) {
        expect(flex).toBeUndefined();
        continue;
      }
      const tags = geometry.getAttribute('aSurface');
      expect(flex.array).toBeInstanceOf(Uint8Array);
      expect(flex.count).toBe(tags.count);
      const counts = Array<number>(7).fill(0);
      for (let i = 0; i < flex.count; i++) {
        const code = flex.getX(i);
        if (code && tags.getX(i) !== TREE_FOLIAGE) throw new Error('bending non-leaf vertex');
        counts[code] = counts[code]! + 1;
      }
      for (const code of [1, 3, 5]) {
        expect(counts[code]).toBeGreaterThan(0);
        expect(counts[code]).toBe(counts[code + 1]);
      }
      const indices = geometry.index!.array;
      for (let i = 0; i < indices.length; i += 3) {
        const a = flex.getX(indices[i]!);
        if (!a) continue;
        const b = flex.getX(indices[i + 1]!), c = flex.getX(indices[i + 2]!);
        if (Math.min(a, b, c) % 2 !== 1 || Math.max(a, b, c) - Math.min(a, b, c) !== 1)
          throw new Error('unanchored or mixed-layer triangle');
      }
      expect(indices.length / 6).toBeLessThan(2216);
    } finally {
      geometry.dispose();
    }
  }
});
