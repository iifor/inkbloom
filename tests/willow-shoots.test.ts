import { Matrix4, Vector3 } from 'three';
import { expect, it } from 'vitest';
import { color } from '@/content/palette';
import { GeometryBuilder } from '@/engine/render/geometry-builder';
import { appendTree } from '@/systems/wilderness/tree-geometry';

it('maps short willow shoots to fresh leaves along the full drop, with no stretched tail', () => {
  const b = new GeometryBuilder();
  appendTree(b, color('grass'), new Matrix4().makeScale(1.7, 4.8, 1.7), false, 'willow');
  const g = b.build();
  try {
    const p = g.getAttribute('position'), uv = g.getAttribute('aPane'), flex = g.getAttribute('aCrownFlex');
    const a = new Vector3(), b = new Vector3();
    let shoots = 0, span = 0;
    const idx = g.index!;
    for (let i = 0; i < idx.count; i += 3) {
      for (let j = 0; j < 3; j++) {
        const u = idx.getX(i + j), v = idx.getX(i + (j + 1) % 3);
        if (flex.getX(u) !== 4 || flex.getX(v) !== 6) continue;
        // Only trail tips transition between these two flex levels.
        expect(Math.abs(uv.getY(v) - uv.getY(u))).toBeCloseTo(0.5, 5);
        span = Math.max(span, a.fromBufferAttribute(p, u).distanceTo(b.fromBufferAttribute(p, v)));
        shoots++;
      }
    }
    expect(shoots).toBeGreaterThan(0);
    expect(span).toBeLessThan(1.85);
  } finally {
    g.dispose();
  }
});

// A branch layout is independent of its leaf species. A maple must never
// pick an oval blossom or a willow leaf when the fan pattern changes.
it('keeps every close-up leaf UV in its own species strip', () => {
  for (const [pigment, kind, profile] of [
    [color('red'), undefined, 1], [color('orange'), undefined, 1],
    [color('leaf'), undefined, 0], [color('grass'), 'willow', 2], [color('green'), 'bamboo', 2],
    [color('pink'), 'blossom', 3],
  ] as const) {
    const mesh = new GeometryBuilder();
    appendTree(mesh, pigment, new Matrix4(), false, kind);
    const g = mesh.build();
    try {
      const pane = g.getAttribute('aPane'), index = g.index!;
      let count = 0;
      for (let i = 0; i < index.count; i += 3) {
        if (pane.getX(index.getX(i)) === 0) continue;
        const u = [0, 1, 2].map(j => (pane.getX(index.getX(i + j)) + 2.25) * 8);
        const column = Math.floor((u[0]! + u[1]! + u[2]!) / 3);
        if (column % 4 !== profile || Math.min(...u) < column || Math.max(...u) > column + 1)
          throw Error('triangle crosses the leaf atlas boundary');
        count++;
      }
      expect(count).toBeGreaterThan(0);
    } finally {
      g.dispose();
    }
  }
});
