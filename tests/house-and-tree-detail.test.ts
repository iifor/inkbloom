import { DoubleSide, Group, Mesh, MeshBasicMaterial, Raycaster, Vector3 } from 'three';
import { expect, it } from 'vitest';
import { color } from '@/content/palette';
import { GeometryBuilder } from '@/engine/render/geometry-builder';
import { buildCountryHouse, DOOR_HEIGHT, DOOR_WIDTH, type House } from '@/systems/city/country-house';
import { WildTrees } from '@/systems/wilderness/wild-trees';

function house(style: House['style'], appearanceSeed: number, detail: boolean) {
  const builder = new GeometryBuilder();
  const collisions: unknown[] = [];
  buildCountryHouse(
    builder,
    {
      x0: -4,
      x1: 4,
      z0: -3,
      z1: 3,
      base: 0,
      height: style === 'barn' ? 4.1 : 3.6,
      front: 'pz',
      doorAt: 0,
      style,
      appearanceSeed,
      plaster: color('cream'),
      doorColor: color('teal'),
      tile: color('slateTile'),
    },
    (...box) => collisions.push(box),
    detail,
  );
  const g = builder.build();
  const p = g.getAttribute('position'),
    pane = g.getAttribute('aPane');
  const rooms = [];
  for (let i = 0; i < p.count; i++) {
    if (pane.getX(i) >= 1 && p.getY(i) < 3)
      rooms.push([p.getX(i), p.getY(i), p.getZ(i), pane.getX(i), pane.getY(i)]);
  }
  const count = g.index!.count / 3;
  g.dispose();
  return { rooms, collisions, count };
}

it.each(['cottage', 'shop', 'barn'] as const)('retains %s windows and collision at distance', (style) => {
  const near = house(style, 13, true),
    far = house(style, 13, false);
  expect(far.rooms.length).toBeGreaterThan(4);
  expect(far.rooms).toEqual(near.rooms);
  expect(far.collisions).toEqual(near.collisions);
  expect(far.count).toBeLessThan(near.count / 2);
  const neighbour = house(style, 16, true);
  expect(neighbour.rooms).not.toEqual(near.rooms);
  expect(neighbour.collisions).toEqual(near.collisions);
  expect(house(style, 13, true)).toEqual(near);
});

it.each(['cottage', 'shop', 'barn'] as const)('tiles a %s roof of any colour without marking windows or smoke', (style) => {
  for (const tint of ['slateTile', 'blue', 'teal', 'pink'] as const) {
    for (const detail of [true, false]) {
      const builder = new GeometryBuilder();
      buildCountryHouse(
        builder,
        { x0: -4, x1: 4, z0: -3, z1: 3, base: 0, height: 3.6, front: 'pz', doorAt: 0, style, appearanceSeed: 13,
          plaster: color('cream'), doorColor: color('brown'), tile: color(tint) },
        () => {},
        detail,
      );
      const g = builder.build();
      const pane = g.getAttribute('aPane');
      let tiles = 0;
      for (let i = 0; i < pane.count; i++) {
        // Windows and the chimney mouth; everything lower on a house must be roof.
        if (pane.getX(i) >= -1) continue;
        tiles++;
        // The shader takes anything below -32 for tiles; paths, leaves and chimneys lie above it.
        expect(pane.getX(i)).toBeLessThan(-32);
        expect(pane.getX(i)).toBeGreaterThan(-128);
      }
      expect(tiles).toBeGreaterThan(40);
      g.dispose();
    }
  }
});

it.each(['px', 'nx', 'pz', 'nz'] as const)('leaves the working farm doorway clear facing %s', (front) => {
  const alongX = front === 'px' || front === 'nx';
  const sign = front === 'px' || front === 'pz' ? 1 : -1;
  const normal = alongX ? new Vector3(sign, 0, 0) : new Vector3(0, 0, sign);
  const outside = new Vector3(3, 5, 7).addScaledVector(normal, 6);
  for (const style of ['cottage', 'barn'] as const) {
    const builder = new GeometryBuilder();
    buildCountryHouse(
      builder,
      {
        x0: -1,
        x1: 7,
        z0: 3,
        z1: 11,
        base: 5,
        front,
        doorAt: alongX ? 7 : 3,
        height: style === 'barn' ? 4.1 : 3.3,
        style,
        enterable: true,
        appearanceSeed: 13,
        plaster: color('cream'),
        tile: color('slateTile'),
        doorColor: color('teal'),
      },
      () => {},
    );
    const mesh = new Mesh(builder.build(), new MeshBasicMaterial({ side: DoubleSide }));
    try {
      const ray = new Raycaster(outside.clone(), normal.clone().negate(), 0, 3);
      for (const dx of [-DOOR_WIDTH / 2 + 0.01, 0, DOOR_WIDTH / 2 - 0.01]) {
        for (const y of [0.2, 1.1, 2.05, DOOR_HEIGHT - 0.01]) {
          ray.ray.origin.copy(outside);
          ray.ray.origin[alongX ? 'z' : 'x'] += dx;
          ray.ray.origin.y += y;
          expect(ray.intersectObject(mesh)).toHaveLength(0);
        }
      }
      ray.ray.origin.copy(outside).y += DOOR_HEIGHT + 0.08;
      expect(ray.intersectObject(mesh).length).toBeGreaterThan(0);
    } finally {
      mesh.geometry.dispose();
      mesh.material.dispose();
    }
  }
});

it.each(['red', 'cedar'] as const)(
  'pins %s roots and carries growth weights across all three detail levels',
  (tint) => {
    const root = new Group();
    const forest = new WildTrees(root);
    const trees = [0, 52, 155].map((x) => ({ x, y: 0, z: 0, height: 5, crown: 2, color: color(tint) }));
    try {
      forest.add({ trees, x0: 0, z0: 0 }, new Vector3());
      expect(root.children).toHaveLength(3);
      for (const mesh of root.children as Mesh[]) {
        const p = mesh.geometry.getAttribute('position');
        const w = mesh.geometry.getAttribute('aGrowth');
        expect(w.normalized).toBe(true);
        expect(w.count).toBe(p.count);
        let max = 0;
        for (let i = 0; i < p.count; i++) {
          if (p.getY(i) <= 0.29) expect(w.getX(i)).toBe(0);
          max = Math.max(max, w.getX(i));
        }
        if (tint === 'cedar') {
          expect(max).toBeGreaterThan(0.25);
          expect(max).toBeLessThanOrEqual(0.35);
        } else expect(max).toBeGreaterThan(0.5);
      }
    } finally {
      forest.dispose();
    }
  },
);
