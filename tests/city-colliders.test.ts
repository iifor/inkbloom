import { expect, it } from 'vitest';
import type { CityCollider } from '@/game/types';
import { cityColliders, packCityColliders } from '@/systems/city/city-colliders';
import { buildCity } from '@/systems/city/build-city';
import { generateCity } from '@/world/city/layout';
import { PhysicsWorld } from '@/engine/physics/world';

it('transfers exact large-world coordinates, rotation, groups and every hit-data field', () => {
  const boxes: CityCollider[] = [
    {
      group: 'city:large',
      min: { x: 2000000.123456789, y: -0.00000000013, z: -1999999.987654321 },
      max: { x: 2000000.123456799, y: 37.131415926, z: -1999999.9876543 },
      yaw: Math.PI / 7,
      data: {
        seeThrough: false,
        noAutoStep: true,
        tag: 'bed',
        bedYaw: -Math.PI / 6,
        benchYaw: 0,
      },
    },
    { group: 'other', min: { x: 0, y: 0, z: 0 }, max: { x: 1, y: 1, z: 1 }, yaw: 0, data: {} },
  ];
  boxes.push({ ...boxes[1]!, group: 'city:large', data: {} });
  const packed = packCityColliders(boxes);
  expect(packed.groups).toEqual(['city:large', 'other']);
  expect(packed.data[1]).toBe(packed.data[2]);
  const received = structuredClone(packed, { transfer: [packed.coordinates.buffer] });
  expect(packed.coordinates.byteLength).toBe(0);
  expect([...cityColliders(received)]).toEqual(boxes);
});

it('decodes only the colliders consumed by the scene and supports a fresh traversal', () => {
  const box: CityCollider = {
    group: 'city',
    min: { x: 0, y: 0, z: 0 },
    max: { x: 1, y: 1, z: 1 },
    yaw: 0,
    data: {},
  };
  const packed = packCityColliders(Array.from({ length: 1024 }, () => box));
  let reads = 0;
  const data = new Proxy(packed.data, {
    get(target, key, receiver) {
      if (typeof key === 'string' && /^\d+$/.test(key)) reads++;
      return Reflect.get(target, key, receiver);
    },
  });
  const colliders = cityColliders({ ...packed, data });
  const iterator = colliders[Symbol.iterator]();
  expect(reads).toBe(0);
  for (let i = 0; i < 128; i++) expect(iterator.next().done).toBe(false);
  expect(reads).toBe(128);
  iterator.return?.();
  expect([...colliders]).toHaveLength(1024);
  expect([...cityColliders(packCityColliders([]))]).toEqual([]);
});

it('preserves all generated village colliders, including walls, fields, trees and rotated houses', () => {
  for (const chunks of [1, 3]) {
    const layout = generateCity('collider-parity', 77, chunks);
    const boxes: CityCollider[] = [];
    buildCity(layout, {
      addBox: (group, min, max, data = {}, yaw = 0) =>
        boxes.push({ group, min: { ...min }, max: { ...max }, data, yaw }),
    });
    expect(boxes.length).toBeGreaterThan(100);
    expect(boxes.every(({ data }) => !('faces' in data) && !('decals' in data))).toBe(true);
    const packed = packCityColliders(boxes);
    const received = structuredClone(packed, { transfer: [packed.coordinates.buffer] });
    expect([...cityColliders(received)]).toEqual(boxes);
  }
});

it('keeps facade and rotated ray hits identical after worker transfer', () => {
  const box: CityCollider = {
    group: 'house',
    min: { x: 0, y: 0, z: 0 },
    max: { x: 8, y: 6, z: 8 },
    yaw: 0,
    data: {},
  };
  const original = new PhysicsWorld(),
    received = new PhysicsWorld();
  const boxes = [
    box,
    { ...box, group: 'rotated', min: { x: 20, y: 0, z: 20 }, max: { x: 24, y: 5, z: 25 }, yaw: Math.PI / 7 },
  ];
  const oldBoxes = boxes.map((b) => original.addBox(b.group, b.min, b.max, b.data, b.yaw));
  const newBoxes = [...cityColliders(structuredClone(packCityColliders(boxes)))].map((b) =>
    received.addBox(b.group, b.min, b.max, b.data, b.yaw),
  );
  expect(newBoxes).toEqual(oldBoxes);
  for (const [x, y, expected] of [
    [4, 1, 'house'],
    [1, 4, 'house'],
    [22, 3, 'rotated'],
  ] as const) {
    const from = { x, y, z: 32 };
    const direction = { x: 0, y: 0, z: -1 };
    const before = original.raycast(from, direction, 30)!;
    const after = received.raycast(from, direction, 30)!;
    expect(after.box.group).toBe(expected);
    expect(after.dist).toBe(before.dist);
    expect(after.point).toEqual(before.point);
    expect(after.normal).toEqual(before.normal);
    if (expected === 'rotated') expect(after.normal.x).toBeCloseTo(Math.sin(Math.PI / 7));
    else expect(after.point.z).toBe(8);
  }
});
