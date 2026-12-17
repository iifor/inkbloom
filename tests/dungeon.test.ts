import { Vector3 } from 'three';
import { end, Plan } from '@/systems/dungeon/routes';
import { expect, it } from 'vitest';
import { Chamber } from '@/systems/dungeon/chamber';
import { generateGarden } from '@/systems/dungeon/generate';
import { Loop } from '@/game/loop';
import type { Action } from '@/content/bindings';

function controls(...actions: Action[]) {
  return {
    takeLook: () => ({ yaw: 0, pitch: 0 }),
    pressed: (a: Action) => actions.includes(a),
    held: (a: Action) => actions.includes(a),
  };
}

it('keeps all shortcuts connected and varies the layout between entrances', () => {
  const layouts = new Set<string>();
  for (const kind of [0, 1, 2]) {
    for (let seed = 0; seed < 32; seed++) {
      const plan = new Plan(kind, seed);
      const waiting = [plan.at(0, 10)!],
        seen = new Set(waiting);
      for (const cell of waiting) {
        for (const [dx, dz] of [
          [6, 0],
          [-6, 0],
          [0, 6],
          [0, -6],
        ] as const) {
          const neighbor = plan.at(cell.x + dx, cell.z + dz);
          if (!neighbor || seen.has(neighbor)) continue;
          if (Math.abs(cell.y - neighbor.y) > 0.36) throw Error('unclimbable step');
          waiting.push(neighbor);
          seen.add(neighbor);
        }
      }
      expect(seen.size).toBe(plan.tiles.length);
      layouts.add(plan.tiles.map((t) => t.row * 15 + t.col).join(','));
    }
  }
  expect(layouts.size).toBeGreaterThan(12);
});

for (const variant of [0, 1, 2])
  for (const seed of [42, 43]) {
    it(
      'walks every branch, collects the memories and returns through the gate ' + variant + '/' + seed,
      () => {
        // Exercise both the no-worker fallback and real transferable buffers.
        const payload = seed === 43 ? generateGarden(variant, seed) : undefined;
        const packet = payload && structuredClone(payload.data, { transfer: payload.transfer });
        if (payload) expect(payload.data.ground.byteLength).toBe(0);
        const room = new Chamber(variant, seed, packet?.noise);
        try {
          room.buildFloor();
          for (const _ of room.buildSections(packet)) {
            /* drain the frame scheduler */
          }
          const p = room.body.pos;
          const initial = p.clone();
          const minimum = variant === 1 ? 405.36 : 294.4;
          expect(room.walkableArea).toBeGreaterThanOrEqual(minimum * 10);
          expect(room.echoes).toHaveLength(3);
          expect(room.lamps).toHaveLength(3);
          expect(new Set(room.echoes.map((e) => e.name)).size).toBe(3);
          const mapSteps: Vector3[] = [];
          room.traceRoute((x, z) => mapSteps.push(new Vector3(x, 0, z)));
          expect(mapSteps.length).toBeGreaterThan(0);
          expect(mapSteps.every((v) => room.plan.at(v.x, v.z))).toBe(true);
          const goal = room.plan.lamps[0]!;
          expect(mapSteps.at(-1)!.distanceTo(new Vector3(goal.x, 0, goal.z))).toBeLessThan(1);
          if (variant === 2) {
            const posts = room.physics
              .query({ x: -50, y: 0, z: -94 }, { x: 50, y: 5, z: 16 })
              .filter((b) => b.group === 'post');
            expect(posts.length).toBeGreaterThanOrEqual(12);
          }
          const landmark = ['waterwheel', 'solar-ring', 'lotus'][variant]!;
          const movers = room.scene.getObjectsByProperty('name', landmark).filter((m) => m.visible);
          expect(movers.length).toBeGreaterThan(0);
          const rotation = movers[0]!.quaternion.clone();
          room.step(controls(), 0.08);
          expect(rotation.angleTo(movers[0]!.quaternion)).toBeGreaterThan(0.001);
          let yaw = 0;
          const journey = (target: Vector3) => {
            for (let f = 0; f < 2900; f++) {
              if (p.distanceTo(target) < 2.25) return room.step(controls('interact'), 1 / 30);
              room.guideTo(target);
              const facing = Math.atan2(p.x - room.waypoint.x, p.z - room.waypoint.z);
              const delta = facing - yaw;
              yaw = facing;
              room.step(
                { ...controls('forward', 'sprint'), takeLook: () => ({ yaw: delta, pitch: 0 }) },
                1 / 30,
              );
              if (p.y < -0.1) throw Error('fall ' + p.toArray());
            }
            throw Error(
              'stuck at ' + p.toArray() + ' toward ' + room.waypoint.toArray() + ' for ' + target.toArray(),
            );
          };
          for (const e of room.echoes) {
            journey(e.at);
            expect(e.found).toBe(true);
            const story = room.hint;
            for (let i = 0; i < 49; i++) room.step(controls(), 0.1);
            expect(e.token.visible).toBe(false);
            expect(room.hint).toContain('重温');
            room.step(controls('interact'), 1 / 60);
            expect(room.hint).toBe(story);
          }
          for (const l of [...room.lamps].reverse()) {
            journey(l.at);
            expect(l.lit).toBe(true);
          }
          expect(journey(end)).toBe('complete');
          room.reset();
          expect(room.body.pos.equals(initial)).toBe(true);
          expect(room.progress).toBe(0);
          expect(room.lamps.every((l) => !l.lit)).toBe(true);
          expect(room.echoes.every((e) => !e.found && e.token.visible)).toBe(true);
          expect(room.goal).not.toBe('穿过归门');
        } finally {
          room.dispose();
        }
      },
      15000,
    );
  }
for (const variant of [0, 1, 2])
  for (const seed of [42, 43]) {
    it('reaches the return gate by following only the fireflies ' + variant + '/' + seed, () => {
      const room = new Chamber(variant, seed);
      try {
        room.buildFloor();
        room.buildHall();
        let yaw = 0;
        const p = room.body.pos;
        for (let frame = 0; frame < 8400; frame++) {
          const q = room.waypoint;
          const facing = Math.atan2(p.x - q.x, p.z - q.z);
          const delta = facing - yaw;
          yaw = facing;
          const done = room.step(
            {
              takeLook: () => ({ yaw: delta, pitch: 0 }),
              pressed: (key) => key === 'interact' && room.hint.startsWith('E'),
              held: (key) => key === 'forward',
            },
            1 / 60,
          );
          if (p.y < -0.12) throw Error('trail led off path at ' + p.toArray());
          if (done === 'complete') {
            expect(room.progress).toBe(3);
            return;
          }
        }
        throw Error(
          'stuck at ' +
            p.toArray() +
            ' toward ' +
            room.waypoint.toArray() +
            ' with ' +
            room.progress +
            ' lamps',
        );
      } finally {
        room.dispose();
      }
    });
  }

it('keeps lit shrines and returns to the most recent one on a fall', () => {
  const c = new Chamber(0, 22);
  try {
    c.buildFloor();
    c.buildHall();
    c.body.pos.copy(end).z += 1;
    expect(c.step(controls('interact'), 1 / 60)).toBeUndefined();
    const tile = c.plan.lamps[0]!;
    c.body.pos.set(tile.x, tile.y, tile.z);
    c.step(controls('interact'), 1 / 60);
    c.body.pos.set(8, -2, 8);
    c.step(controls(), 1 / 60);
    expect(c.lamps[0]!.lit).toBe(true);
    expect(c.body.pos.z).toBe(tile.z);
    c.body.pos.set(0, 0, 11.6);
    expect(c.step(controls('interact'), 1 / 60)).toBe('return');
  } finally {
    c.dispose();
  }
});
it('isolates world simulation and interpolation but keeps the network ticking in a visit', () => {
  const seen: string[] = [];
  const system = (id: string) => ({
    id,
    update() {
      seen.push(id);
    },
    interpolate() {
      seen.push(id + '-pose');
    },
  });
  const network = system('net');
  let inside = true;
  const loop = new Loop(
    [network, system('world')],
    () => {},
    () => {},
    (e) => {
      throw e;
    },
    () => (inside ? [network, system('room')] : undefined),
  );
  loop.step(0.016);
  inside = false;
  loop.step(0.016);
  expect(seen).toEqual(['net', 'room', 'net-pose', 'room-pose', 'net', 'world', 'net-pose', 'world-pose']);
});
