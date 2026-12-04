import { expect, it } from 'vitest';
import { defaultLook } from '@/content/characters';
import { WorldHost } from '@/world/net/host';
import { deserializeSlice } from '@/world/net/slices';
import { FLYING, GROUNDED } from '@/world/net/protocol';
import { createWorldState, deserializeWorld, serializeWorld, cityStates } from '@/world/state';
import { createWilderness } from '@/world/wilderness/generator';
import { layoutCache } from '@/world/net/patch-context';
import { ALTAR_SURFACE, travelAltar } from '@/world/city/travel-altar';
import { validPatch } from '@/world/net/validate';
import { headless } from './support/headless';

it('starts neutral, migrates old saves and remembers spectator status across reloads', () => {
  const state = createWorldState('test', 7);
  const saved = JSON.parse(serializeWorld(state));
  expect(saved.observing).toBe(true);
  expect(deserializeWorld(JSON.stringify(saved)).observing).toBe(true);
  delete saved.observing;
  expect(deserializeWorld(JSON.stringify(saved)).observing).toBe(false);
});

it('keeps spectators out of combat and the arena; only the visitor at the altar joins the village', () => {
  const land = createWilderness(7);
  const town = land.entranceInCell(0, 0)!;
  const altar = travelAltar(layoutCache(land)(town.cityId)!)!;
  const host = new WorldHost(createWorldState('room', 7));
  const join = (token: string) => {
    const r = host.join(token, token, defaultLook('courier'));
    if (!r.ok) throw Error(r.reason);
    return r.id;
  };
  const id = join('observer-a'), other = join('observer-b');
  const baptize = { kind: 'baptize', city: town.cityId } as const;
  const scene = { kind: 'wild' } as const;
  const move = (x: number) => host.move(id, { p: [x, altar.y + 0.21, altar.z], v: [0,0,0],
    f: GROUNDED, yaw: 0, pitch: 0 }, scene, null);
  move(altar.x + 6);
  expect(host.patch(id, baptize).ok).toBe(false);
  expect(host.joinArena(id)).toEqual([]);
  expect(host.patch(id, { kind: 'death', inkMonster: true, x: 0, y: 0, z: 0, scene }).ok).toBe(false);
  move(altar.x);
  expect(host.patch(id, baptize)).toMatchObject({ ok: true, shared: false });
  expect(deserializeSlice(host.sliceOf(id)!)).toMatchObject({ observing: false, infectedAt: null });
  expect(deserializeSlice(host.sliceOf(other)!).observing).toBe(true);
  const restored = WorldHost.load(host.save());
  const rejoin = restored.join('observer-a','a',defaultLook('courier'));
  if (!rejoin.ok) throw Error(rejoin.reason);
  expect(deserializeSlice(restored.sliceOf(rejoin.id)!)).toMatchObject({ observing: false, infectedAt: null });
});

it('ignores incoming blows and prevents outgoing hits', () => {
  const h = headless();
  h.ctx.state.observing = true;
  const hp = h.combat.hp, eye = h.ctx.player.eye;
  h.combat.damagePlayer(1000, eye, { inkMonster: true });
  expect(h.combat.hp).toBe(hp);
  const unexpected = (): never => { throw Error('observer queried combat target'); };
  h.combat.addTargets({ raycast: unexpected, inArc: unexpected, inSphere: unexpected });
  expect(h.combat.shoot(eye, h.ctx.player.forward, 4, 30).hitTarget).toBe(false);
  expect(h.combat.strike(eye, h.ctx.player.forward, 3, 1, 20)).toBe(0);
  expect(h.combat.blast(eye, 3, 50)).toBe(0);
});

it('lets a new player choose a faction at birth and switch only while standing at an altar', () => {
  const host = new WorldHost(createWorldState('room', 7));
  const joined = host.join('faction-player', 'player', defaultLook('courier'));
  const other = host.join('other-player', 'other', defaultLook('courier'));
  if (!joined.ok || !other.ok) throw Error('Could not join the test room');
  const { id } = joined;
  const land = createWilderness(7);
  const town = land.entranceInCell(0, 0)!;
  const altar = travelAltar(layoutCache(land)(town.cityId)!)!;
  const scene = { kind: 'city', id: town.cityId } as const;
  const move = (offset: number, f = GROUNDED, here: typeof scene | { kind: 'wild' } = scene) => {
    host.move(id, {
      p: [altar.x + offset, altar.y + ALTAR_SURFACE, altar.z], v: [0, 0, 0], f, yaw: 0, pitch: 0,
    }, here, here.kind === 'city' ? town.cityId : null);
  };
  move(6, GROUNDED, { kind: 'wild' });
  const birth = { kind: 'chooseFaction', faction: 'ink' } as const;
  const human = { kind: 'chooseFaction', faction: 'villager', altar: town.cityId } as const;
  expect(validPatch(birth)).toEqual(birth);
  expect(validPatch({ ...human, faction: 'guard' })).toBeNull();
  expect(validPatch({ ...human, altar: 'invalid' })).toBeNull();
  expect(host.patch(id, birth)).toMatchObject({ ok: true, shared: false });
  expect(deserializeSlice(host.sliceOf(id)!)).toMatchObject({ observing: false, infectedAt: { x: altar.x + 6 } });
  expect(host.patch(id, { ...birth, faction: 'villager' }).ok).toBe(false);
  expect(host.patch(id, human).ok).toBe(false);
  move(0, FLYING);
  expect(host.patch(id, human).ok).toBe(false);
  move(0, GROUNDED, { kind: 'wild' });
  expect(host.patch(id, human).ok).toBe(false);
  move(0);
  // Occupied villages wash visitors into ink; restored villages wash them into humans.
  cityStates(host.state, town.cityId, layoutCache(land)(town.cityId)!);
  const village = host.state.cities.get(town.cityId)!;
  village.peaceful = false;
  village.completed = false;
  expect(host.patch(id, human).ok).toBe(false);
  expect(host.patch(id, { ...human, faction: 'ink' }).ok).toBe(true);
  host.state.cities.get(town.cityId)!.completed = true;
  expect(host.patch(id, human)).toMatchObject({ ok: true, shared: false });
  expect(host.patch(id, { ...human, faction: 'ink' }).ok).toBe(false);
  host.state.cities.get(town.cityId)!.completed = false;
  expect(host.patch(id, { ...human, faction: 'ink' }).ok).toBe(true);
  expect(host.patch(id, { kind: 'baptize', city: town.cityId }).ok).toBe(false);
  host.state.cities.get(town.cityId)!.peaceful = true;
  const baptism = host.patch(id, { kind: 'baptize', city: town.cityId });
  expect(baptism.ok, baptism.ok ? '' : baptism.reason).toBe(true);
  expect(host.patch(id, human).ok).toBe(true);
  expect(deserializeSlice(host.sliceOf(other.id)!).observing).toBe(true);
  const restored = WorldHost.load(host.save());
  const rejoined = restored.join('faction-player', 'player', defaultLook('courier'));
  if (!rejoined.ok) throw Error(rejoined.reason);
  expect(deserializeSlice(restored.sliceOf(rejoined.id)!)).toMatchObject({ observing: false, infectedAt: null });
});
