import { expect, it } from 'vitest';
import { Matrix4, Vector3, Vector4 } from 'three';
import { color } from '@/content/palette';
import { appendTree } from '@/systems/wilderness/tree-geometry';
import { GeometryBuilder } from '@/engine/render/geometry-builder';
import { Lamps } from '@/engine/render/lamps';

const player = { x: 0, y: 4, z: 0 };

it('keeps the earliest equally near windows and clears the unused tail when moving away', () => {
  const builder = new GeometryBuilder();
  for (const x of [40, 6, -6, 1, 20]) {
    builder.pane(
      { x: x - 1, y: 3, z: 0 }, { x: x + 1, y: 3, z: 0 },
      { x: x + 1, y: 5, z: 0 }, { x: x - 1, y: 5, z: 0 },
      { x: 0, y: 0, z: 1 }, 0, -1, 0,
    );
  }
  const geometry = builder.build();
  const lamps = new Lamps();
  lamps.add(geometry);
  const out = [new Vector4(), new Vector4()];
  const eye = new Vector3(0, 4, 0.6);
  lamps.lampsNear(eye, out);
  expect(out.map(v => v.toArray())).toEqual([[1, 4, 0.6, 1], [6, 4, 0.6, 1]]);
  lamps.lampsNear(eye.setX(79), out);
  expect(out.map(v => v.toArray())).toEqual([[40, 4, 0.6, 0.5], [0, 0, 0, 0]]);
  lamps.lampsNear(eye.setX(86), out);
  expect(out.every(v => v.lengthSq() === 0)).toBe(true);
  geometry.dispose();
});

it('preserves previously returned smoke positions when the next query changes the limit', () => {
  const geometry = chimneys(12);
  const lamps = new Lamps();
  lamps.add(geometry);
  const first = lamps.chimneysNear(player, 2, 12);
  expect(lamps.chimneysNear(player, 0, 12)).toEqual([]);
  const moved = lamps.chimneysNear({ ...player, x: 36 }, 1, 12);
  expect(moved).toMatchObject([{ x: 36, z: 0 }]);
  expect(first.map(({ x, z }) => [Math.round(x), z])).toEqual([[0, 0], [4, 0]]);
  geometry.dispose();
});

it('keeps village foliage out of the smoke slots even at mealtime', () => {
  const builder = new GeometryBuilder();
  appendTree(builder, color('canopy'), new Matrix4().makeScale(2, 5, 2), false);
  const tree = builder.build();
  const roof = chimneys(1, 5);
  const lamps = new Lamps();
  lamps.add(tree);
  lamps.add(roof);
  expect(lamps.chimneysNear(player, 10, 12).map(({ x }) => x)).toEqual([20]);
  tree.dispose();
  roof.dispose();
});

function chimneys(count: number, start = 0) {
  const geometry = new GeometryBuilder();
  for (let i = start; i < start + count; i++) {
    const x = (i % 10) * 4;
    const z = Math.floor(i / 10) * 4;
    geometry.chimney(
      { x: x - 0.2, y: 4, z: z - 0.2 },
      { x: x - 0.2, y: 4, z: z + 0.2 },
      { x: x + 0.2, y: 4, z: z + 0.2 },
      { x: x + 0.2, y: 4, z: z - 0.2 },
      0, -1,
    );
  }
  return geometry.build();
}

it('keeps most chimneys on the three meal windows with a stable all-day minority', () => {
  const lamps = new Lamps();
  const geometry = chimneys(50);
  const release = lamps.add(geometry);
  const allDay = lamps.chimneysNear(player, 50, 2);
  expect(allDay.length).toBeGreaterThan(0);
  expect(allDay.length).toBeLessThan(25);
  for (const hour of [8, 12, 18]) expect(lamps.chimneysNear(player, 50, hour)).toHaveLength(50);
  for (const hour of [0, 10, 15, 22]) expect(lamps.chimneysNear(player, 50, hour)).toEqual(allDay);
  const breakfastStart = lamps.chimneysNear(player, 50, 7.6);
  expect(breakfastStart.some(({ opacity }) => opacity > 0 && opacity < 1)).toBe(true);
  release();
  lamps.add(geometry);
  expect(lamps.chimneysNear(player, 50, 22)).toEqual(allDay);
  geometry.dispose();
});

it('excludes occupied villages before assigning smoke slots and reads liberation live', () => {
  const lamps = new Lamps();
  const occupied = chimneys(50);
  const nearbyFarm = chimneys(1, 50);
  let restored = false;
  lamps.add(occupied, () => restored);
  lamps.add(nearbyFarm);
  expect(lamps.chimneysNear(player, 50, 2).every((source) => source.z === 20)).toBe(true);
  expect(lamps.chimneysNear(player, 1, 12)).toMatchObject([{ x: 0, z: 20 }]);
  restored = true;
  expect(lamps.chimneysNear(player, 1, 12)).toMatchObject([{ x: 0, z: 0 }]);
  restored = false;
  expect(lamps.chimneysNear(player, 50, 12)).toHaveLength(1);
  occupied.dispose();
  nearbyFarm.dispose();
});
