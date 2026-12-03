import { describe, expect, it } from 'vitest';
import { defaultLook } from '@/content/characters';
import { SaveSystem } from '@/systems/save/save-system';
import { WorldHost } from '@/world/net/host';
import { deserializeSlice } from '@/world/net/slices';
import {
  footprintDirection,
  footprintGroups,
  recordFootprint,
  validFootprint,
} from '@/world/planet/footprints';
import { PlanetSurface } from '@/world/planet/surface';
import { createWorldState, deserializeWorld, serializeWorld } from '@/world/state';
import { KeyValueStore, MemoryKeyValue } from '@/world/store';
import { createWilderness } from '@/world/wilderness/generator';
import { headless } from './support/headless';

const surface = new PlanetSurface();

describe('personal planet footprints', () => {
  it('records actual arrivals once, without revealing the route of a teleport', async () => {
    const h = headless();
    Object.assign(h.ctx, { wilderness: createWilderness(5) });
    const store = new KeyValueStore(new MemoryKeyValue());
    const save = new SaveSystem(h.ctx, store);
    save.update(0);
    await save.flush();
    expect(h.ctx.state.explored.size).toBe(0); // Main menu before entering a new world.
    save.beginExploring();
    h.place(40, 0, 30);
    save.update(0.05);
    expect(h.ctx.state.explored.size).toBe(1);
    h.place(280, 0, 0);
    save.update(0.05);
    h.place(0, 0, 0);
    save.update(0.05);
    h.place(100_000, 0, 0);
    await save.flush();
    const saved = (await store.load(h.ctx.state.id))!;
    expect(saved.explored).toEqual(h.ctx.state.explored);
    expect(saved.explored.size).toBe(3);
    expect([...footprintGroups(saved.explored).values()].map((g) => g.length).sort()).toEqual([1, 2]);
    expect(createWorldState('other', 5).explored.size).toBe(0);
    save.dispose();
  });

  it('agrees across chart seams, the date line and poles, and maps each stamp back to its cell', () => {
    const seam = { x: Math.SQRT1_2, y: 0, z: Math.SQRT1_2 };
    const cell = new Set<number>();
    for (const face of [0, 4]) recordFootprint(cell, surface, surface.project(seam, face));
    expect(cell.size).toBe(1);
    for (const y of [-1, 0, 1]) {
      const visited = new Set<number>();
      for (const x of [-1e-10, 1e-10]) {
        const n = { x, y, z: y === 0 ? -1 : 0 };
        recordFootprint(visited, surface, surface.project(n));
      }
      expect(visited.size).toBe(1);
      const id = [...visited][0]!;
      expect(validFootprint(id)).toBe(true);
      expect(recordFootprint(visited, surface, surface.project(footprintDirection(id)))).toBe(false);
    }
    expect(recordFootprint(cell, surface, { x: NaN, z: 0 })).toBe(false);
  });

  it('recovers only known personal stops in v16 saves and filters malformed or duplicate cells', () => {
    const raw = JSON.parse(serializeWorld(createWorldState('older', 8)));
    raw.version = 16;
    raw.player = { scene: { kind: 'wild' }, x: 10, y: 2, z: 5, yaw: 0 };
    raw.marks = [{ id: 'm1', x: 30_000, y: 0, z: 0 }];
    const migrated = deserializeWorld(JSON.stringify(raw));
    expect(migrated.explored.size).toBe(2);
    const next = JSON.parse(serializeWorld(migrated));
    next.explored.push(next.explored[0], '123', -1, 0.5, 1, Number.MAX_SAFE_INTEGER);
    expect(deserializeWorld(JSON.stringify(next)).explored).toEqual(migrated.explored);
    next.version = 17;
    expect(deserializeWorld(JSON.stringify(next)).explored).toEqual(migrated.explored);
    raw.terrainVersion = 6;
    delete raw.circumference;
    expect(deserializeWorld(JSON.stringify(raw)).explored.size).toBe(0);
  });

  it('keeps each room member’s visits on reconnect and out of the shared world and patch replies', () => {
    const host = new WorldHost(createWorldState('room', 9));
    const join = (server: WorldHost, token: string) => {
      const r = server.join(token, token, defaultLook('courier'));
      if (!r.ok) throw Error(r.reason);
      return r.id;
    };
    const alice = join(host, 'traveller-one');
    const bob = join(host, 'traveller-two');
    const move = (id: number, x: number) =>
      host.move(id, { p: [x, 2, 0], yaw: 0, pitch: 0, v: [0, 0, 0], f: 0 }, { kind: 'wild' }, null);
    move(alice, 0);
    move(alice, 1000);
    move(bob, 5000);
    const visits = deserializeSlice(host.sliceOf(alice)!).explored;
    expect(visits.size).toBe(2);
    const other = deserializeSlice(host.sliceOf(bob)!).explored;
    expect(other.size).toBe(1);
    expect([...other].some((cell) => visits.has(cell))).toBe(false);
    expect(deserializeWorld(host.world()).explored.size).toBe(0);
    expect(JSON.parse(host.sliceOf(alice, false)!).explored).toBeUndefined();
    const restored = WorldHost.load(host.save());
    expect(deserializeSlice(restored.sliceOf(join(restored, 'traveller-one'))!).explored).toEqual(visits);
  });
});
