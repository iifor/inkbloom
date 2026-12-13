import { Matrix4, Vector3 } from 'three';
import { expect, it } from 'vitest';
import { color } from '@/content/palette';
import { GeometryBuilder, TREE_FOLIAGE } from '@/engine/render/geometry-builder';
import { makeBladeClump } from '@/systems/wilderness/grass-card';
import { appendRemoteTree, appendTree } from '@/systems/wilderness/tree-geometry';

it('retains the crown outline when a nearby broadleaf becomes a distant silhouette', () => {
  for (const [tint, kind] of [
    [color('leaf'), undefined],
    [color('canopy'), undefined],
    [color('red'), undefined],
    [color('pink'), 'blossom'],
  ] as const) {
    const sizes = [0, 1, 2].map((tier) => {
      const b = new GeometryBuilder();
      if (tier === 2) appendRemoteTree(b, tint, new Matrix4(), kind);
      else appendTree(b, tint, new Matrix4(), tier === 1, kind);
      const g = b.build();
      try {
        const surface = g.getAttribute('aSurface');
        const pigments = g.getAttribute('aColor');
        for (let i = 0; i < surface.count; i++) {
          if (pigments.getX(i) === tint && surface.getX(i) !== TREE_FOLIAGE)
            throw new Error('lost leaf shading across LOD boundary');
        }
        expect(g.index!.count / 3).toBeLessThan([2216, 360, 100][tier]!);
        return g.boundingBox!.getSize(new Vector3());
      } finally {
        g.dispose();
      }
    });
    for (const s of sizes.slice(1)) {
      const relative = s.clone().divide(sizes[0]!);
      expect(Math.abs(1 - relative.y)).toBeLessThan(0.18);
      for (const width of [relative.x, relative.z]) {
        expect(width).toBeGreaterThan(0.67);
        expect(width).toBeLessThan(1.22);
      }
    }
  }
});

it('pins hanging willow shoots at their shoulders and releases their tips without moving wood', () => {
  const b = new GeometryBuilder();
  appendTree(b, color('grass'), new Matrix4(), false, 'willow');
  const g = b.build();
  try {
    const p = g.getAttribute('position');
    const flex = g.getAttribute('aCrownFlex');
    const tint = g.getAttribute('aColor');
    const pane = g.getAttribute('aPane');
    let loose = 0,
      pinned = 0,
      movingWood = 0;
    for (let i = 0; i < p.count; i++) {
      const tag = flex.getX(i);
      if (tint.getX(i) === color('bark') && tag !== 0) movingWood++;
      if (pane.getX(i) === 0 || tint.getX(i) !== color('grass')) continue;
      if (p.getY(i) < 0.4 && tag === 6) loose++;
      if (p.getY(i) > 0.6 && tag === 1) pinned++;
    }
    expect(movingWood).toBe(0);
    expect(loose).toBeGreaterThan(0);
    expect(pinned).toBeGreaterThan(0);
    expect(g.index!.count / 3).toBeLessThan(2216);
  } finally {
    g.dispose();
  }
});

it('keeps seed heads connected to a single wind phase within the original fine grass budget', () => {
  const g = makeBladeClump(true);
  const phase = g.getAttribute('aBladePhase');
  const p = g.getAttribute('position');
  const index = g.index!;
  try {
    const stems = new Map<number, number[]>();
    for (let i = 0; i < index.count; i += 3) {
      const tag = phase.getX(index.getX(i));
      if (tag < 2) continue;
      const heights = stems.get(tag) ?? [];
      for (let j = 0; j < 3; j++) {
        const v = index.getX(i + j);
        expect(phase.getX(v)).toBe(tag);
        heights.push(p.getY(v));
      }
      stems.set(tag, heights);
    }
    expect(stems.size).toBe(2);
    for (const heights of stems.values()) {
      expect(Math.min(...heights)).toBe(0);
      expect(Math.max(...heights)).toBeGreaterThan(0.6);
    }
    expect(index.count / 3).toBeLessThanOrEqual(196);
  } finally {
    g.dispose();
  }
});
