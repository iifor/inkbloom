import { expect, it } from 'vitest';
import { Vector3 } from 'three';
import { headless } from './support/headless';
import { inkFighter, npcBattles } from '@/systems/combat/npc-combat';
import { InfectionSystem } from '@/systems/combat/infection';
import { cityStates, deserializeWorld, serializeWorld } from '@/world/state';
import { NPC_REPLENISH_SECONDS } from '@/world/infection';
import { validPatch } from '@/world/net/validate';
import { WorldHost } from '@/world/net/host';
import { defaultLook } from '@/content/characters';
import { GROUNDED } from '@/world/net/protocol';

it('human combat deaths remain absent after streaming and save reload instead of creating ink NPCs', () => {
  const h = headless();
  const fighter = inkFighter(h.ctx, h.physics, new Vector3(2, 0, 0), 'resident:10');
  const system = new InfectionSystem(h.ctx);
  fighter.damage(10000);
  h.run(25, dt => system.update(dt));
  expect(h.ctx.state.infectedPeople.get('resident:10')).toMatchObject({ fallenHuman: true, defeated: true, lost: true });
  expect(npcBattles(h.ctx).enemies.size).toBe(0);
  const loaded = deserializeWorld(serializeWorld(h.ctx.state));
  expect(loaded.infectedPeople.get('resident:10')).toMatchObject({ fallenHuman: true, defeated: true, lost: true });
  expect(h.ctx.apply({ kind: 'defeatNpc', person: 'resident:10', site: { scene: { kind: 'wild' }, x: 2, y: 0, z: 0 } }).ok).toBe(false);
  system.dispose(); fighter.dispose();
});

it('refills a vacant human slot only after cooldown in a human settlement away from the player', () => {
  const h = headless();
  const site = { scene: { kind: 'city' as const, id: 'c0_0' }, x: 0, y: 0, z: 0 };
  cityStates(h.ctx.state, 'c0_0', { chunks: 1, surfaces: [], stains: [], monsters: [], studios: [], homeStudio: 0, residents: [] });
  const town = h.ctx.state.cities.get('c0_0')!;
  town.peaceful = true;
  expect(h.ctx.apply({ kind: 'defeatNpc', person: 'resident:10', site }).ok).toBe(true);
  const refill = { kind: 'replenishNpc' as const, person: 'resident:10' };
  expect(h.ctx.apply(refill).ok).toBe(false);
  h.ctx.state.clock += NPC_REPLENISH_SECONDS;
  h.ctx.state.player = { scene: site.scene, x: 0, y: 0, z: 0, yaw: 0 };
  expect(h.ctx.apply(refill).ok).toBe(false);
  h.ctx.state.player = { scene: site.scene, x: 1000, y: 0, z: 0, yaw: 0 };
  town.peaceful = false;
  expect(h.ctx.apply(refill).ok).toBe(false);
  town.peaceful = true;
  expect(h.ctx.apply(refill).ok).toBe(true);
  expect(h.ctx.state.infectedPeople.get('resident:10')?.lost).toBeUndefined();
  expect(h.ctx.apply(refill).ok).toBe(false);
});

it('validates and broadcasts a death tombstone to peers, including after server reload', () => {
  const host = new WorldHost(headless().ctx.state);
  const joined = host.join('npc-death-test', 'test', defaultLook('courier'));
  if (!joined.ok) throw new Error(joined.reason);
  host.move(joined.id, { p: [0, 0, 0], v: [0, 0, 0], yaw: 0, pitch: 0, f: GROUNDED }, { kind: 'wild' }, null);
  const patch = { kind: 'defeatNpc' as const, person: 'resident:10', site: { scene: { kind: 'wild' as const }, x: 2, y: 0, z: 0 } };
  expect(validPatch(patch)).toEqual(patch);
  expect(host.patch(joined.id, patch)).toMatchObject({ ok: true, shared: true,
    fix: { infectedPerson: ['resident:10', { fallenHuman: true, defeated: true, lost: true }] } });
  expect(WorldHost.load(host.save()).state.infectedPeople.get('resident:10')?.fallenHuman).toBe(true);
  expect(validPatch({ kind: 'replenishNpc', person: {} })).toBeNull();
});

it('blocks a refill when another online player is near its home', () => {
  const host = new WorldHost(headless().ctx.state);
  cityStates(host.state, 'c0_0', { chunks: 1, surfaces: [], stains: [], monsters: [], studios: [], homeStudio: 0, residents: [] });
  host.state.cities.get('c0_0')!.peaceful = true;
  const site = { scene: { kind: 'city' as const, id: 'c0_0' }, x: 0, y: 0, z: 0 };
  host.state.infectedPeople.set('resident:10', { ...site, home: site, since: 0, fallenHuman: true, defeated: true, lost: true });
  host.state.clock = NPC_REPLENISH_SECONDS;
  const a = host.join('refill-requester', 'A', defaultLook('courier'));
  const b = host.join('refill-observer', 'B', defaultLook('courier'));
  if (!a.ok || !b.ok) throw new Error('join failed');
  const move = (id: number, x: number) => host.move(id, { p: [x, 0, 0], v: [0, 0, 0], yaw: 0, pitch: 0, f: GROUNDED }, site.scene, null);
  move(a.id, 1000); move(b.id, 0);
  const refill = { kind: 'replenishNpc' as const, person: 'resident:10' };
  expect(host.patch(a.id, refill).ok).toBe(false);
  move(b.id, 1000);
  expect(host.patch(a.id, refill)).toMatchObject({ ok: true, shared: true });
});
