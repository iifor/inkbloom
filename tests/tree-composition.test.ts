import * as THREE from 'three';
import { expect, it, vi } from 'vitest';
import { color } from '@/content/palette';
import { GeometryBuilder } from '@/engine/render/geometry-builder';
import { appendRemoteTree, appendTree, treeMatrix } from '@/systems/wilderness/tree-geometry';
import { WildTrees } from '@/systems/wilderness/wild-trees';
import { WATER_LEVEL } from '@/world/wilderness/water-level';

const tree = { x: 1460970.1, y: 4, z: 6577.5, height: 4.1, crown: 1.6, color: color('leaf') };

it('keeps roots fixed, narrows shoreline crowns and varies mature trees independently of streaming order', () => {
  const first = treeMatrix(tree);
  const bank = treeMatrix({ ...tree, y: WATER_LEVEL });
  const width = (m: THREE.Matrix4) => new THREE.Vector3().setFromMatrixScale(m).x;
  expect(width(bank)).toBeLessThan(width(first));
  const widths = Array.from({length: 120}, (_, i) => {
    const t = { ...tree, x: tree.x + i * 5 };
    const m = treeMatrix(t);
    expect(new THREE.Vector3().setFromMatrixPosition(m).toArray()).toEqual([t.x, t.y, t.z]);
    return width(m);
  });
  expect(Math.max(...widths) / Math.min(...widths)).toBeGreaterThan(1.4);
  expect(treeMatrix(tree).equals(first)).toBe(true);
});

it('carries distinctive silhouettes across detail tiers without invalid normals or an expensive distant willow', () => {
  for (const tier of [0, 1, 2]) {
    const sizes = ['leaf', 'canopy', 'grass'].map((key) => {
      const builder = new GeometryBuilder();
      const kind = key === 'grass' ? 'willow' : undefined;
      const pigment = key === 'grass' ? color('grass') : key === 'leaf' ? color('leaf') : color('canopy');
      if (tier === 2) appendRemoteTree(builder, pigment, new THREE.Matrix4(), kind);
      else appendTree(builder, pigment, new THREE.Matrix4(), tier === 1, kind);
      const g = builder.build();
      const size = g.boundingBox!.getSize(new THREE.Vector3());
      expect(g.getAttribute('normal').array.every(Number.isFinite)).toBe(true);
      if (kind && tier === 2) expect(g.index!.count / 3).toBeLessThan(100);
      g.dispose();
      return size;
    });
    expect(sizes[1]!.y).toBeGreaterThan(sizes[0]!.y);
    expect(sizes[1]!.x).toBeLessThan(sizes[0]!.x);
  }
});

it('retains the widest boughs and top shoots when switching to cheaper silhouettes', () => {
  for (const [pigment, kind, limits] of [
    [color('cedar'), undefined, [4100, 260, 60]],
    [color('leaf'), 'great', [2200, 900, 900]],
    [color('grass'), 'willow', [2000, 250, 75]],
    [color('green'), 'bamboo', [2100, 430, 95]],
  ] as const) {
    const sizes = limits.map((limit, level) => {
      const builder = new GeometryBuilder();
      if (level === 2) appendRemoteTree(builder, pigment, new THREE.Matrix4(), kind);
      else appendTree(builder, pigment, new THREE.Matrix4(), level === 1, kind);
      const geometry = builder.build();
      try {
        expect(geometry.index!.count / 3).toBeLessThanOrEqual(limit);
        expect(geometry.getAttribute('normal').array.every(Number.isFinite)).toBe(true);
        return geometry.boundingBox!.getSize(new THREE.Vector3());
      } finally {
        geometry.dispose();
      }
    });
    for (const size of sizes.slice(1)) {
      const ratio = size.clone().divide(sizes[0]!);
      expect(Math.min(ratio.x, ratio.z)).toBeGreaterThan(0.70);
      expect(Math.abs(ratio.y - 1)).toBeLessThan(0.15);
    }
  }
});

it('allocates just the requested geometry and reuses it until the grove is disposed', () => {
  const root = new THREE.Group();
  const forest = new WildTrees(root);
  const build = vi.spyOn(GeometryBuilder.prototype, 'build');
  const player = new THREE.Vector3(tree.x - 300, tree.y, tree.z);
  const add = () => forest.add({ x0: tree.x, z0: tree.z, trees: [tree] }, player);
  try {
    const release = add();
    expect(build).toHaveBeenCalledTimes(1);
    const dispose = vi.spyOn((root.children[0] as THREE.InstancedMesh).geometry, 'dispose');
    release();
    add();
    expect(build).toHaveBeenCalledTimes(1);
    forest.update(player.set(tree.x, tree.y, tree.z));
    expect(build).toHaveBeenCalledTimes(2);
    expect(dispose).not.toHaveBeenCalled();
    forest.dispose();
    expect(dispose).toHaveBeenCalledTimes(1);
  } finally {
    build.mockRestore();
    forest.dispose();
  }
});
