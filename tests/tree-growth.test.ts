import * as THREE from 'three';
import { expect, it } from 'vitest';
import { color } from '@/content/palette';
import { growTree } from '@/systems/wilderness/tree-growth';
import { WildTrees } from '@/systems/wilderness/wild-trees';

for (const habit of ['oak', 'spire', 'maple', 'blossom'] as const) {
  it(`connects four orders of ${habit} branches to real joints and terminal foliage`, () => {
    const { branches, leaves } = growTree(habit);
    expect(new Set(branches.map(b => b.order))).toEqual(new Set([0, 1, 2, 3, 4]));
    for (const { order, parent, knots } of branches.slice(1)) {
      const base = branches[parent]!;
      expect(base.order).toBe(order - 1);
      const [x, y, z] = knots[0]!;
      expect(base.knots.some(([a, b, c]) => x === a && y === b && z === c)).toBe(true);
      if (order === 4) {
        const [tx, ty, tz] = knots[knots.length - 1]!;
        expect(leaves.some(([a, b, c]) => tx === a && Math.abs(ty - 1 - b * 2 / 3) < 1e-6 && tz === c)).toBe(true);
      }
    }
  });
}

it('moves only changed instances and preserves every tree during repeated LOD swaps', () => {
  const group = new THREE.Group();
  const forest = new WildTrees(group);
  const trees = Array.from({ length: 64 }, (_, i) =>
    ({ x: 1024 + i * 4, y: 0, z: 128, height: 5, crown: 2, color: color('red') }));
  const player = new THREE.Vector3(1024, 0, 128);
  const release = forest.add({ trees, x0: 1024, z0: 128 }, player);
  const meshes = group.children as THREE.InstancedMesh[];
  for (const m of meshes) m.instanceMatrix.clearUpdateRanges();
  const tiers = trees.map(({ x }) => x <= 1055 ? 0 : x >= 1150 ? 2 : 1);
  for (const offset of [4, 8, 12, 160, 400, 96, 48, -500, 0]) {
    player.x = 1024 + offset;
    forest.update(player);
    const actual = new Map<number, number>();
    for (const m of meshes) {
      const tier = ['tree-sprays', 'distant-trees', 'remote-trees'].indexOf(m.name);
      for (let j = 0; j < m.count; j++) {
        actual.set(m.position.x + m.instanceMatrix.array[j * 16 + 12]!, tier);
      }
      if (offset === 4 && tier === 0) expect(m.instanceMatrix.updateRanges).toEqual([{ start: 128, count: 16 }]);
    }
    expect(actual.size).toBe(trees.length);
    trees.forEach(({ x }, i) => {
      const d = Math.abs(x - player.x);
      tiers[i] = d <= (tiers[i] === 0 ? 39 : 31) ? 0 : d >= (tiers[i] === 2 ? 114 : 126) ? 2 : 1;
      expect(actual.get(x)).toBe(tiers[i]);
    });
  }
  release();
  forest.dispose();
});
