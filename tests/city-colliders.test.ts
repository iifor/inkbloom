import { expect, it } from 'vitest';
import type { CityCollider } from '@/game/types';
import { cityColliders, packCityColliders } from '@/systems/city/city-colliders';
import { buildCity } from '@/systems/city/build-city';
import { generateCity } from '@/world/city/layout';
import { PhysicsWorld, surfaceAt } from '@/engine/physics/world';

it('transfers exact large-world coordinates, rotation, groups and every hit-data field', () => {
  const boxes: CityCollider[] = [
    {
      group: 'city:large',
      min: { x: 2000000.123456789, y: -0.00000000013, z: -1999999.987654321 },
      max: { x: 2000000.123456799, y: 37.131415926, z: -1999999.9876543 },
      yaw: Math.PI / 7,
      data: {
        faces: { px: 0, ny: -1, nz: 42 },
        decals: [{ face: 'pz', min: { x: 1, y: 2, z: 3 }, max: { x: 4, y: 5, z: 6 }, surface: 0 }],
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
    const packed = packCityColliders(boxes);
    const received = structuredClone(packed, { transfer: [packed.coordinates.buffer] });
    expect([...cityColliders(received)]).toEqual(boxes);
  }
});

it('keeps painted door hits and rotated collision geometry identical after transfer', () => {
  const box: CityCollider = {
    group: 'house',
    min: { x: 0, y: 0, z: 0 },
    max: { x: 8, y: 6, z: 8 },
    yaw: 0,
    data: {
      faces: { pz: 1 },
      decals: [{ face: 'pz', min: { x: 3, y: 0, z: 8 }, max: { x: 5, y: 2.4, z: 8 }, surface: 9 }],
    },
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
    [4, 1, 9],
    [1, 4, 1],
  ]) {
    const hit = received.raycast({ x: x!, y: y!, z: 20 }, { x: 0, y: 0, z: -1 }, 30)!;
    expect(surfaceAt(hit)).toBe(expected);
  }
});
