import { useResidentPlayers } from './support/identified-player';
import { expect, it } from 'vitest';
import { defaultLook } from '@/content/characters';
import { WorldHost } from '@/world/net/host';
import { applyFix } from '@/world/net/fix';
import { GROUNDED } from '@/world/net/protocol';
import { createWorldState, savedProgress, deserializeWorld } from '@/world/state';
import { createWilderness } from '@/world/wilderness/generator';
import { occupationAmount } from '@/world/wilderness/occupation';
import { findOccupationPack } from './support/occupation';

it('shares server-timed drain and both NPC/player cleanup with peers and late arrivals', () => {
  const state = createWorldState('occupation-net', 1);
  const host = new WorldHost(state);
  const w = createWilderness(state.seed, [], state.terrainVersion);
  const pack = findOccupationPack(w, (id) => savedProgress(state, id));
  const p = pack[0]!;
  const a = host.join('occupation-a', 'A', defaultLook('courier'));
  const b = host.join('occupation-b', 'B', defaultLook('courier'));
  if (!a.ok || !b.ok) throw new Error('join failed');
  const move = (id: number, x = p.x) =>
    host.move(id, { p: [x, p.y, p.z], v: [0, 0, 0], yaw: 0, pitch: 0, f: GROUNDED }, { kind: 'wild' }, null);
  move(a.id);
  move(b.id);
  const patch = { kind: 'occupyWild', area: p.id, x: p.x, z: p.z, members: pack.map((m) => m.id) } as const;
  const start = host.patch(a.id, patch);
  expect(start).toMatchObject({ ok: true, shared: true });
  const peer = createWorldState('peer', 1);
  applyFix(peer, start.fix);
  expect(peer.wildOccupations).toEqual(state.wildOccupations);
  host.tick(20);
  expect(host.patch(b.id, patch).ok).toBe(true);
  expect(state.wildOccupations.get(p.id)!.startedAt).toBe(0);
  expect(deserializeWorld(host.world()).wildOccupations).toEqual(state.wildOccupations);
  for (const [i, m] of pack.entries()) {
    const kill = host.patch(i % 2 ? b.id : a.id, {
      kind: 'hunt',
      monster: m.id,
      ...(i % 2 ? { npc: true } : {}),
    });
    expect(kill).toMatchObject({ ok: true, shared: true });
    applyFix(peer, kill.fix);
    expect(peer.wildOccupations).toEqual(state.wildOccupations);
    if (i < 2) expect(state.wildOccupations.get(p.id)!.clearedAt).toBeUndefined();
  }
  host.tick(4);
  expect(occupationAmount(peer.wildOccupations.get(p.id)!, state.clock)).toBeCloseTo(0.5);
  const reload = WorldHost.load(host.save());
  expect(reload.state.wildOccupations).toEqual(state.wildOccupations);
  // A refused optimistic claim is explicitly rolled back on its sender.
  move(a.id, p.x + 1000);
  const bad = { ...patch, area: '99,99:0' };
  expect(host.patch(a.id, bad)).toMatchObject({ ok: false, fix: { wildOccupations: [['99,99:0', null]] } });
});

it('shares a fallen monster and grants only one resident when two players colour the same pool', () => {
  const state = createWorldState('pool-net', 1);
  const host = new WorldHost(state);
  const site = { x: 64, y: 1, z: 64, scene: { kind: 'wild' as const } };
  const a = host.join('ink-pool-a', 'A', defaultLook('courier'));
  const b = host.join('ink-pool-b', 'B', defaultLook('courier'));
  if (!a.ok || !b.ok) throw new Error('join failed');
  for (const member of [a, b]) host.move(member.id, { p: [64, 1, 64], v: [0, 0, 0], yaw: 0, pitch: 0, f: GROUNDED }, site.scene, null);
  const person = 'outing:test';
  host.patch(a.id, { kind: 'infectNpc', person, site });
  const fallen = host.patch(a.id, { kind: 'defeatInfected', person, site, fall: site });
  expect(fallen).toMatchObject({ ok: true, shared: true });
  const peer = createWorldState('peer', 1);
  applyFix(peer, fallen.fix);
  expect(peer.inkPools).toEqual(state.inkPools);
  host.tick(4);
  const paint = { kind: 'paintInkPool' as const, pool: person };
  const rescue = host.patch(b.id, paint);
  expect(rescue).toMatchObject({ ok: true, shared: true });
  applyFix(peer, rescue.fix);
  expect(peer.inkPools.size).toBe(0);
  expect(peer.rescueHomes).toEqual(state.rescueHomes);
  expect(host.patch(a.id, paint).ok).toBe(false);
  expect(WorldHost.load(host.save()).state.rescueHomes.size).toBe(1);
});

useResidentPlayers();
