import * as THREE from 'three';
import { expect, it } from 'vitest';
import { makeBody } from '@/engine/physics/world';
import { MonsterContacts } from '@/systems/combat/monster-contacts';

const contact = (id: number, x: number, z: number, radius = 0.4) => ({
  id,
  body: makeBody(new THREE.Vector3(x, 0, z), radius, 1, 0.55),
});

it('matches all-pairs neighbours and spawn order across cell boundaries and long swept motion', () => {
  const grid = new MonsterContacts<ReturnType<typeof contact>>();
  const bodies = Array.from({ length: 600 }, (_, i) =>
    contact(i, (i % 30) * 1.7 - 25.5, Math.floor(i / 30) * 1.3 - 13, i % 11 === 0 ? 2 : 0.4),
  );
  for (const b of bodies) grid.add(b);
  const out: (typeof bodies)[number][] = [];
  for (const travel of [0.35, 1.7, 20])
    for (let i = 0; i < bodies.length; i += 7) {
      const m = bodies[i]!;
      grid.nearby(m, travel, out);
      const expected = bodies.filter((b) => {
        const reach = m.body.halfW + b.body.halfW + travel;
        return b !== m && m.body.pos.distanceToSquared(b.body.pos) < reach ** 2;
      });
      expect(out.map((b) => b.id)).toEqual(expected.map((b) => b.id));
    }
});

it('sees moved bodies immediately across groups and removes dead or disposed contacts', () => {
  const grid = new MonsterContacts<ReturnType<typeof contact>>();
  const a = contact(1, -0.1, 0),
    b = contact(2, 18, 0),
    c = contact(3, -8, 0);
  for (const m of [a, b, c]) grid.add(m);
  const out: (typeof a)[] = [];
  grid.nearby(a, 0.35, out);
  expect(out).toEqual([]);
  b.body.pos.x = 0.2;
  grid.update(b);
  grid.nearby(a, 0.35, out);
  expect(out).toEqual([b]);
  grid.delete(b);
  grid.delete(b);
  grid.nearby(a, 0.35, out);
  expect(out).toEqual([]);
  c.body.pos.x = -0.3;
  grid.update(c);
  grid.nearby(a, 0.35, out);
  expect(out).toEqual([c]);
});

it('does not inspect far-away body positions during a nearby query', () => {
  const grid = new MonsterContacts<ReturnType<typeof contact>>();
  const a = contact(0, 0, 0),
    b = contact(1, 0.5, 0);
  grid.add(a);
  grid.add(b);
  for (let i = 0; i < 600; i++) {
    const far = contact(i + 2, 100 + i * 4, 100);
    grid.add(far);
    Object.defineProperty(far.body, 'pos', {
      get: () => {
        throw Error('Visited distant contact');
      },
    });
  }
  const out: (typeof a)[] = [];
  grid.nearby(a, 0.35, out);
  expect(out).toEqual([b]);
});
