import { expect, it } from 'vitest';
import { Matrix4 } from 'three';
import { color } from '@/content/palette';
import { appendTree } from '@/systems/wilderness/tree-geometry';
import { GeometryBuilder } from '@/engine/render/geometry-builder';
import { Lamps } from '@/engine/render/lamps';

const player = { x: 0, y: 4, z: 0 };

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
