import * as THREE from 'three';
import { expect, it, vi } from 'vitest';
import { color } from '@/content/palette';
import { GeometryBuilder } from '@/engine/render/geometry-builder';
import { shared } from '@/engine/render/ink-material';
import { SunShadows } from '@/engine/render/sun-shadows';
import { appendBankRelief } from '@/systems/wilderness/bank-relief';
import { LakeFlora } from '@/systems/wilderness/lake-flora';
import { appendTree, treeMatrix } from '@/systems/wilderness/tree-geometry';
import { WildTrees } from '@/systems/wilderness/wild-trees';
import { generateWildChunk } from '@/world/wilderness/chunk';
import { WATER_LEVEL, createWilderness } from '@/world/wilderness/generator';
import { pathsOf } from '@/world/wilderness/paths';

it('shares height field vertices without changing the physical split, offset or soil mask', () => {
  const g = new GeometryBuilder();
  const sample = (x: number, z: number) => ({ x, y: x * z, z });
  const normal = () => ({ x: 0, y: 1, z: 0 });
  g.mesh(new THREE.PlaneGeometry(), new THREE.Matrix4(), 1);
  const offset = g.vertexCount;
  g.heightField(32, sample, normal, (x, z) => -1 - (x + z) / 64);
  const mesh = g.build();
  expect(g.vertexCount - offset).toBe(33 * 33);
  expect(mesh.index!.count).toBe(offset + 32 * 32 * 6);
  expect(Array.from(mesh.index!.array.slice(offset, offset + 6))).toEqual(
    [33, 34, 1, 33, 1, 0].map((i) => i + offset),
  );
  expect(mesh.getAttribute('aColor').getX(offset + 34)).toBeCloseTo(-1 - 2 / 64);
  mesh.dispose();
});

it('follows the bank deterministically using the terrain halo and leaves routes and flat meadows clear', () => {
  const w = createWilderness(42);
  const clear = vi.spyOn(pathsOf(w), 'edgeDistance').mockReturnValue(20);
  const build = (flat: boolean) => {
    const g = new GeometryBuilder();
    const H = (i: number, k: number) => {
      if (Math.min(i, k) < -1 || Math.max(i, k) > 33) throw new Error('outside halo');
      return flat ? 4 : WATER_LEVEL + (i - 15.3) * 0.7;
    };
    for (const _ of appendBankRelief(g, w, 0, 0, 32, 4, H)) void _;
    const mesh = g.build();
    const a = mesh.getAttribute('position').array;
    mesh.dispose();
    return a;
  };
  try {
    const stones = build(false);
    expect(stones.length).toBeGreaterThan(100);
    expect(stones.every(Number.isFinite)).toBe(true);
    expect(stones).toEqual(build(false));
    expect(build(true)).toHaveLength(0);
    clear.mockReturnValue(0);
    expect(build(false)).toHaveLength(0);
  } finally {
    clear.mockRestore();
  }
});

it('creates only occupied tree tiers and preserves remote buffers when near trees change tier', () => {
  const root = new THREE.Group(),
    trees = new WildTrees(root);
  const p = new THREE.Vector3(1460970.125, 0, 6577.5);
  const tree = { x: p.x, y: 2, z: p.z, height: 4, crown: 1.6, color: color('yellow') };
  const release = trees.add({ x0: 1460864, z0: 6528, trees: [tree, { ...tree, x: p.x + 230 }] }, p);
  expect(root.children).toHaveLength(2);
  const remote = root.getObjectByName('remote-trees') as THREE.InstancedMesh;
  const version = remote.instanceMatrix.version;
  const near = root.getObjectByName('tree-sprays') as THREE.InstancedMesh;
  const matrix = new THREE.Matrix4();
  near.getMatrixAt(0, matrix);
  expect(near.position.x + matrix.elements[12]).toBe(tree.x);
  trees.update(p.addScalar(45));
  expect(near.visible).toBe(false);
  expect(root.getObjectByName('distant-trees')?.visible).toBe(true);
  expect(remote.instanceMatrix.version).toBe(version);
  release();
  expect(root.children).toHaveLength(0);
  trees.dispose();
});

it('keeps tree templates finite, with repeatable height variation and cheaper distant branches', () => {
  const t = { x: 0, y: 0, z: 0, crown: 1.6, height: 4, color: color('canopy') };
  const heights = Array.from({ length: 24 }, (_, x) => treeMatrix({ ...t, x }).elements[5]);
  expect(Math.max(...heights) - Math.min(...heights)).toBeGreaterThan(1);
  expect(treeMatrix(t)).toEqual(treeMatrix({ ...t }));
  for (const kind of ['willow', undefined] as const) {
    const counts = [false, true].map((distant) => {
      const g = new GeometryBuilder();
      appendTree(g, t.color, new THREE.Matrix4(), distant, kind);
      const mesh = g.build();
      expect(mesh.getAttribute('normal').array.every(Number.isFinite)).toBe(true);
      expect(mesh.index!.array.every((i) => i < g.vertexCount)).toBe(true);
      mesh.dispose();
      return mesh.index!.count;
    });
    expect(counts[1]!).toBeLessThan(counts[0]! / 2);
  }
});

it('switches reed detail without moving the roots and releases all waterside batches', () => {
  const world = createWilderness(42);
  const land = { ...world, heightAt: () => WATER_LEVEL + 0.05, townAt: () => null };
  const chunk = generateWildChunk(world, 0, 0);
  const root = new THREE.Group(),
    plants = new LakeFlora(root);
  const clearance = vi.spyOn(pathsOf(land), 'edgeDistance').mockReturnValue(10);
  const release = plants.add(
    { ...chunk, hasWater: true, heights: new Float32Array(chunk.n ** 2).fill(WATER_LEVEL + 0.05) },
    land,
  );
  try {
    const reed = root.getObjectByName('芦苇荡') as THREE.InstancedMesh;
    const pos = reed.boundingSphere!.center.clone().add(reed.parent!.position);
    plants.update(pos);
    const geo = reed.geometry;
    const original = reed.instanceMatrix.array.slice();
    plants.update(pos.clone().add(new THREE.Vector3(65, 0, 0)));
    expect(reed.geometry.index!.count).toBeLessThan(geo.index!.count);
    expect(reed.instanceMatrix.array).toEqual(original);
    plants.update(pos);
    expect(reed.geometry).toBe(geo);
    expect(root.getObjectByName('岸草')).toBeDefined();
  } finally {
    release();
    plants.dispose();
    clearance.mockRestore();
  }
  expect(root.children).toHaveLength(0);
});

it.each([false, true])('sets hardware shadow comparison for reverse depth %s', (reversed) => {
  const prev = shared.uShadowMap.value;
  const shadows = new SunShadows(reversed);
  try {
    const depth = shared.uShadowMap.value as THREE.DepthTexture;
    expect(depth.compareFunction).toBe(reversed ? THREE.GreaterEqualCompare : THREE.LessEqualCompare);
    expect(depth.magFilter).toBe(THREE.LinearFilter);
    expect(depth.minFilter).toBe(THREE.LinearFilter);
  } finally {
    shadows.dispose();
    shared.uShadowMap.value = prev;
  }
});
