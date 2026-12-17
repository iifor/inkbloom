import * as THREE from 'three';
import { describe, expect, it } from 'vitest';
import { applyPatch, type Patch } from '@/world/patch';
import { cityStates, deserializeWorld, serializeWorld } from '@/world/state';
import { generateCity } from '@/world/city/layout';
import { travelAltar } from '@/world/city/travel-altar';
import { ALTAR_CAPTURED, liberation } from '@/world/city/liberation';
import { MINGLAN_SURFACE } from '@/world/city/surfaces';
import { applyFix, cityFix } from '@/world/net/fix';
import { validPatch } from '@/world/net/validate';
import { CityScene } from '@/systems/city/city-scene';
import { Homecomings } from '@/world/city/homecoming';
import { createWilderness } from '@/world/wilderness/generator';
import { CityMonsters } from '@/systems/city/city-monsters';
import { TravelAltar } from '@/systems/city/travel-altar';
import { inkFighter } from '@/systems/combat/npc-combat';
import { InfectionSystem } from '@/systems/combat/infection';
import { InteractionSystem } from '@/systems/interaction/interaction';
import { objective, type Situation } from '@/world/objectives';
import { headless } from './support/headless';

function setup(count = 5) {
  const layout = {
    ...generateCity('c1_1', 2, 2, 'nz', () => 3),
    monsters: Array.from({ length: count }, (_, i) => ({ type: 0, chunk: 0, x: 15 + i * 4, z: 15 })),
  };
  const h = headless({ cities: { [layout.id]: layout } });
  cityStates(h.ctx.state, layout.id, layout);
  const saved = h.ctx.state.cities.get(layout.id)!;
  Object.assign(saved, { peaceful: false, completed: false, altarGuards: 0 });
  saved.states.fill(0);
  saved.defeated.fill(0);
  const altar = travelAltar(layout)!;
  expect(altar).not.toBeNull();
  const context = {
    cityOf: () => layout,
    altarOf: () => altar,
    wildMonsterOf: () => null,
    ruinOf: () => null,
  };
  h.ctx.apply = (patch) => {
    const result = applyPatch(h.ctx.state, patch, context);
    if (result.ok) h.ctx.events.emit('patch:applied', { patch });
    return result;
  };
  const patch = (p: Omit<Extract<Patch, { city: string }>, 'city'> & Record<string, unknown>) =>
    h.ctx.apply({ ...p, city: layout.id } as Patch);
  return { ...h, layout, saved, altar, patch, context };
}

function mountCity(h: ReturnType<typeof setup>) {
  const { ctx, layout, physics } = h;
  const land = createWilderness(ctx.state.seed);
  const interactions = new InteractionSystem(ctx);
  Object.assign(ctx, {
    wilderness: land,
    cities: { takeBuilt: () => undefined },
    renderer: { camera: new THREE.PerspectiveCamera(), lamps: { add: () => () => {} } },
    interactions,
  });
  const entrance = {
    cityId: layout.id, seed: layout.seed, size: layout.size, chunks: layout.chunks,
    ox: layout.ox, oz: layout.oz, ...layout.square, y: 3, gate: 'nz' as const,
  };
  const scene = new CityScene(ctx, entrance, layout, physics, new Homecomings(land, ctx.state));
  Object.assign(ctx.scenes, { active: scene });
  return { scene, interactions };
}

describe('altar liberation rules', () => {
  it('captures after defenders fall, then reinforces only after cooldown away from players', () => {
    const h = setup();
    h.saved.peaceful = true;
    h.saved.defeated.fill(1);
    h.physics.ground = () => 3;
    // The incoming party is admitted only at a distant entrance behind the player.
    h.place(h.altar.x + 90, 3, h.altar.z + 90, new THREE.Vector3(1, 0, 1));
    Object.assign(h.ctx, { wilderness: { townAt: () => ({ cityId: h.layout.id }) } });
    Object.assign(h.ctx.scenes.active, { ref: { kind: 'city', id: h.layout.id } });
    const invasion = new CityMonsters(h.ctx, h.layout, h.saved.defeated, h.physics, new THREE.Group(), new THREE.MeshBasicMaterial());
    const infection = new InfectionSystem(h.ctx);
    const defender = inkFighter(h.ctx, h.physics,
      new THREE.Vector3(h.layout.square.x + 3.5, 3, h.layout.square.z), 'resident:155');
    h.ctx.state.clock = 240;
    h.run(200, dt => {
      if (!h.saved.peaceful) return;
      invasion.update(dt);
      infection.update(dt);
    });
    expect(h.ctx.state.infectedPeople.has('resident:155')).toBe(true);
    expect(h.saved.peaceful).toBe(false);
    expect(h.ctx.state.infectedPeople.get('resident:155')).toMatchObject({ fallenHuman: true, lost: true });
    expect(invasion.group.living('stronghold')).toHaveLength(0);
    h.ctx.state.clock += 901;
    h.place(15, 3, 15);
    invasion.update(2.1);
    expect(invasion.group.living('stronghold')).toHaveLength(0);
    h.place(1000, 3, 1000);
    invasion.update(2.1);
    expect(invasion.group.living('stronghold')).toHaveLength(h.layout.monsters.length);
    defender.dispose();
    infection.dispose();
    invasion.dispose();
  });

  it('requires a defeated resident and an overrun centre, then permits another liberation without duplicate rewards', () => {
    const h = setup();
    h.saved.completed = true;
    h.saved.restoredAt = 10;
    h.ctx.state.clock = 100;
    h.ctx.state.growth.milestones.push('city:' + h.layout.id + ':restored');
    const person = 'resident:72';
    const site = { ...h.altar, scene: { kind: 'city' as const, id: h.layout.id } };
    h.ctx.apply({ kind: 'defeatNpc', person, site });
    expect(h.patch({ kind: 'captureVillage', person }).ok).toBe(false);
    h.ctx.apply({ kind: 'overrun', person, site });
    expect(h.patch({ kind: 'captureVillage', person }).ok).toBe(true);
    expect(h.saved.completed || h.saved.peaceful).toBe(false);
    h.saved.defeated.fill(1);
    h.saved.altarGuards = ALTAR_CAPTURED;
    const xp = h.ctx.state.growth.xp;
    expect(h.patch({ kind: 'restoreAltar' }).ok).toBe(true);
    expect(h.ctx.state.growth.xp).toBe(xp);
    expect(h.patch({ kind: 'captureVillage', person }).ok).toBe(false);
  });

  it('requires at least half the original guards, rounded up, before the three garrison kills', () => {
    const h = setup();
    h.saved.defeated.fill(1, 0, 2);
    expect(liberation(h.layout, h.saved)).toMatchObject({ defeated: 2, required: 3, unlocked: false });
    expect(h.patch({ kind: 'defeatAltarGuard', guard: 0 }).ok).toBe(false);
    expect(h.patch({ kind: 'restoreAltar' }).ok).toBe(false);
    h.saved.defeated[2] = 1;
    expect(h.patch({ kind: 'defeatAltarGuard', guard: 0 }).ok).toBe(true);
    expect(h.patch({ kind: 'defeatAltarGuard', guard: 0 }).ok).toBe(false);
    expect(h.patch({ kind: 'restoreAltar' }).ok).toBe(false);
    for (const guard of [1, 2]) expect(h.patch({ kind: 'defeatAltarGuard', guard }).ok).toBe(true);
    expect(h.saved.completed).toBe(false);
    expect(h.saved.altarGuards).toBe(ALTAR_CAPTURED);
    expect(h.patch({ kind: 'restoreAltar' }).ok).toBe(true);
    expect(h.saved.completed).toBe(true);
    const even = setup(4);
    even.saved.defeated.fill(1, 0, 2);
    expect(liberation(even.layout, even.saved).unlocked).toBe(true);
  });

  it('never accepts village appearance or a cleared garrison as proof of an altar repair', () => {
    const h = setup();
    h.saved.states.fill(MINGLAN_SURFACE);
    expect(h.patch({ kind: 'complete' }).ok).toBe(false);
    h.saved.defeated.fill(1);
    h.saved.altarGuards = ALTAR_CAPTURED;
    expect(h.patch({ kind: 'complete' }).ok).toBe(false);
    expect(h.saved.completed).toBe(false);
    expect(h.saved.restoredAt).toBeNull();
    expect(h.ctx.state.inventory.glider).toBe(false);
  });

  it('awards a teammate once after a shared altar repair without changing the village', () => {
    const h = setup();
    for (let monster = 0; monster < 3; monster++) expect(h.patch({ kind: 'defeat', monster }).ok).toBe(true);
    expect(h.saved.states.every((s) => s === 0)).toBe(true);
    h.saved.altarGuards = ALTAR_CAPTURED;
    expect(h.patch({ kind: 'restoreAltar' }).ok).toBe(true);
    const teammate = setup();
    const { ctx, layout } = teammate;
    const { scene, interactions } = mountCity(teammate);
    try {
      scene.finish();
      const fix = cityFix(layout.id, teammate.saved, h.saved)!;
      applyFix(ctx.state, { city: fix });
      const before = structuredClone(teammate.saved);
      const patch = { kind: 'restoreAltar', city: layout.id } as const;
      ctx.events.emit('patch:applied', { patch, remote: true });
      // A retransmission must not repeat the ceremony or the reward.
      const xp = ctx.state.growth.xp;
      ctx.events.emit('patch:applied', { patch, remote: true });
      expect(ctx.state.growth.xp).toBe(xp);
      expect(teammate.saved).toEqual(before);
      expect(ctx.state.inventory.glider).toBe(true);
      expect(teammate.count('city:completed')).toBe(1);
      expect(teammate.log.find(e => e.type === 'city:completed')?.payload)
        .toMatchObject({ owner: 'villager', outcome: 'victory', at: teammate.altar });
      expect(teammate.patch({ kind: 'complete' }).ok).toBe(false);
    } finally {
      scene.dispose();
      interactions.dispose();
    }
  });

  it('follows ownership corrections even if surface bytes are stale or missing', () => {
    const h = setup();
    h.saved.states.fill(MINGLAN_SURFACE);
    const { scene, interactions } = mountCity(h);
    try {
      scene.finish();
      const lamps = scene.root.getObjectByName('settlement:lanterns') as THREE.InstancedMesh;
      const material = lamps.material as THREE.ShaderMaterial;
      const texture = material.uniforms.uState!.value as THREE.DataTexture;
      const visible = () => texture.image.data.slice(0, h.layout.surfaces.length);
      expect(visible().length).toBeGreaterThan(0);
      expect(visible().every(v => v === 0)).toBe(true);
      for (const completed of [true, false]) {
        h.saved.states.fill(completed ? 0 : MINGLAN_SURFACE);
        applyFix(h.ctx.state, { city: { id: h.layout.id, completed } });
        scene.updateDetail(h.ctx.renderer.camera, 10);
        expect(visible().every(v => v === (completed ? 255 : 0))).toBe(true);
        expect(scene.root.getObjectByName('altar:sun-wheel')!.visible).toBe(completed);
      }
      expect(h.count('city:completed')).toBe(0);
      expect(h.ctx.state.inventory.glider).toBe(false);
    } finally {
      scene.dispose();
      interactions.dispose();
    }
  });

  it('changes lanterns and altar together, with one local announcement per ownership change', () => {
    const h = setup();
    const { ctx, layout, saved, altar } = h;
    const { scene, interactions } = mountCity(h);
    try {
      scene.finish();
      const lanterns = scene.root.getObjectByName('settlement:lanterns') as THREE.InstancedMesh;
      const lotus = lanterns.geometry;
      const ownership = () => h.log.filter(e => e.type === 'city:completed').map(e => e.payload);
      const visible = (name: string) => scene.root.getObjectByName('altar:' + name)!.visible;
      expect(visible('ink-stronghold')).toBe(true);
      ctx.state.infectedAt = { scene: scene.ref, x: altar.x, y: altar.y, z: altar.z, kills: 0 };
      const restore = { kind: 'restoreAltar', city: layout.id } as const;
      const capture = { kind: 'captureVillage', city: layout.id, person: 'resident:72' } as const;
      const remote = (patch: Patch, minglan: boolean) => {
        saved.completed = minglan;
        saved.states.fill(minglan ? MINGLAN_SURFACE : 0);
        ctx.events.emit('patch:applied', { patch, remote: true });
        ctx.events.emit('patch:applied', { patch, remote: true });
      };
      remote(restore, true);
      expect(visible('sun-wheel')).toBe(true);
      expect(visible('ink-stronghold')).toBe(false);
      expect(lanterns.geometry).not.toBe(lotus);
      expect(ctx.state.inventory.glider).toBe(false);
      remote(capture, false);
      expect(visible('sun-wheel')).toBe(false);
      expect(visible('ink-stronghold')).toBe(true);
      expect(lanterns.geometry).toBe(lotus);
      ctx.state.infectedAt = null;
      ctx.state.observing = true;
      remote(restore, true);
      expect(ctx.state.inventory.glider).toBe(false);
      ctx.state.observing = false;
      remote(capture, false);
      expect(ownership()).toMatchObject([
        { owner: 'villager', outcome: 'loss', at: altar },
        { owner: 'ink', outcome: 'victory', at: altar },
        { owner: 'villager', outcome: 'observed', at: altar },
        { owner: 'ink', outcome: 'loss', at: altar },
      ]);
      Object.assign(ctx.scenes, { active: { ref: { kind: 'wilderness' } } });
      remote(restore, true);
      expect(visible('sun-wheel')).toBe(true);
      expect(ownership()).toHaveLength(4);
    } finally {
      scene.dispose();
      interactions.dispose();
    }
  });

  it('updates the village on repair and dismisses guards without bulk kill rewards', () => {
    const h = setup();
    h.saved.defeated.fill(1, 0, 3);
    h.saved.altarGuards = ALTAR_CAPTURED;
    h.ctx.state.clock = 123;
    expect(h.patch({ kind: 'restoreAltar' }).ok).toBe(true);
    expect(h.saved.states.every((s) => s === MINGLAN_SURFACE)).toBe(true);
    expect(h.saved.defeated.every((s) => s === 1)).toBe(true);
    expect(h.saved.restoredAt).toBe(123);
    expect(h.ctx.state.inventory.glider).toBe(true);
    const inventory = { ...h.ctx.state.inventory };
    expect(h.patch({ kind: 'restoreAltar' }).ok).toBe(false);
    expect(h.patch({ kind: 'complete' }).ok).toBe(false);
    expect(h.patch({ kind: 'defeat', monster: 4 }).ok).toBe(false);
    expect(h.ctx.state.inventory).toEqual(inventory);
  });

  it('does not grant liberation just for killing all street guards, or in peaceful/missing-altar villages', () => {
    const h = setup();
    h.saved.defeated.fill(1);
    expect(h.patch({ kind: 'restoreAltar' }).ok).toBe(false);
    h.saved.altarGuards = ALTAR_CAPTURED;
    expect(
      applyPatch(
        h.ctx.state,
        { kind: 'restoreAltar', city: h.layout.id },
        { ...h.context, altarOf: () => null },
      ).ok,
    ).toBe(false);
    h.saved.peaceful = true;
    expect(h.patch({ kind: 'restoreAltar' }).ok).toBe(false);
  });

  it('persists partial capture, migrates v11, and reconciles server corrections in both directions', () => {
    const h = setup();
    h.saved.altarGuards = 5;
    expect(deserializeWorld(serializeWorld(h.ctx.state)).cities.get(h.layout.id)!.altarGuards).toBe(5);
    const old = JSON.parse(serializeWorld(h.ctx.state));
    old.version = 11;
    delete old.cities[h.layout.id].ag;
    const loaded = deserializeWorld(JSON.stringify(old));
    expect(loaded.cities.get(h.layout.id)!.altarGuards).toBe(0);
    expect(loaded.cities.get(h.layout.id)!.states).toEqual(h.saved.states);
    const before = structuredClone(h.saved);
    h.saved.altarGuards = 7;
    const fix = cityFix(h.layout.id, before, h.saved)!;
    applyFix(loaded, { city: fix });
    expect(loaded.cities.get(h.layout.id)!.altarGuards).toBe(7);
    applyFix(loaded, { city: { id: h.layout.id, altarGuards: 1 } });
    expect(loaded.cities.get(h.layout.id)!.altarGuards).toBe(1);
    for (const guard of [-1, 3, 0.5, '0'])
      expect(validPatch({ kind: 'defeatAltarGuard', city: h.layout.id, guard })).toBeNull();
    expect(validPatch({ kind: 'defeatAltarGuard', city: h.layout.id, guard: 2 })).not.toBeNull();
    expect(validPatch({ kind: 'restoreAltar', city: h.layout.id })).not.toBeNull();
  });
});

it('spawns the actual garrison only after the threshold and can defeat it with the combat system', () => {
  const h = setup();
  const material = new THREE.MeshBasicMaterial();
  const monsters = new CityMonsters(
    h.ctx,
    h.layout,
    h.saved.defeated,
    h.physics,
    new THREE.Group(),
    material,
  );
  monsters.update(0.01);
  expect(monsters.group.living('altar')).toHaveLength(0);
  h.saved.defeated.fill(1, 0, 3);
  monsters.update(0.01);
  expect(monsters.group.living('altar')).toHaveLength(3);
  const at = new THREE.Vector3(h.altar.x, h.altar.y + 1, h.altar.z);
  h.combat.blast(at, 6, 10000);
  expect(h.saved.altarGuards).toBe(ALTAR_CAPTURED);
  monsters.update(0.01);
  expect(monsters.group.living('altar')).toHaveLength(0);
  h.patch({ kind: 'restoreAltar' });
  monsters.update(0.01);
  expect(monsters.group.living()).toHaveLength(0);
  monsters.dispose();
  material.dispose();
});

it.each([
  ['peaceful', undefined, 3, false], ['completed', 1, 3, false],
  ['peaceful', 2, 6, false], ['completed', 4, 6, false], ['completed', 5, 9, false],
  ['peaceful', 2, 6, true], ['completed', 1, 3, true],
] as const)('baptizes at a %s altar with %s kills after %i seconds (online=%s)', (flag, kills, seconds, online) => {
  const h = setup();
  if (online) Object.assign(h.ctx, { net: {} });
  const scene = { kind: 'city' as const, id: h.layout.id };
  Object.assign(h.ctx.scenes.active, { ref: scene });
  h.ctx.state.infectedAt = { scene, x: 0, y: 0, z: 0, kills };
  const interactions = new InteractionSystem(h.ctx);
  Object.assign(h.ctx, { interactions });
  const altar = new TravelAltar(h.ctx, h.layout, h.physics, new THREE.Group());
  h.place(h.altar.x, h.altar.y + 0.21, h.altar.z);
  const run = (seconds: number) => h.run(seconds, dt => interactions.update(dt));
  const begin = () => {
    h.held.add('interact');
    h.ctx.input.pressed = key => key === 'interact';
    interactions.update(0.01);
    h.ctx.input.pressed = () => false;
  };
  begin();
  run(seconds + 0.2);
  expect(h.combat.infected).toBe(true);
  h.saved[flag] = true;
  expect(validPatch({ kind: 'baptize', city: h.layout.id })).toEqual({ kind: 'baptize', city: h.layout.id });
  begin();
  run(2);
  expect(interactions.focused?.label()).toContain('%');
  h.combat.damagePlayer(1);
  run(4);
  expect(h.ctx.state.infectedAt?.kills).toBe(kills);
  expect(interactions.focused?.label()).not.toContain('%');
  h.held.clear();
  run(0.1);
  begin();
  expect(interactions.focused?.label()).toContain(`${seconds} 秒`);
  run(seconds - 0.1);
  expect(h.combat.infected).toBe(true);
  run(0.2);
  expect(h.combat.infected).toBe(false);
  expect(deserializeWorld(serializeWorld(h.ctx.state)).infectedAt).toBeNull();
  altar.dispose();
  interactions.dispose();
});

it('requires an uninterrupted three-second repair at the altar after capture', () => {
  const h = setup();
  Object.assign(h.ctx.scenes.active, { ref: { kind: 'city', id: h.layout.id } });
  const interactions = new InteractionSystem(h.ctx);
  Object.assign(h.ctx, { interactions });
  const altar = new TravelAltar(h.ctx, h.layout, h.physics, new THREE.Group());
  h.place(h.altar.x, h.altar.y + 0.21, h.altar.z);
  let pressed = true;
  h.ctx.input.pressed = (action) => pressed && action === 'interact';
  const begin = () => {
    pressed = true;
    h.held.add('interact');
    interactions.update(0.01);
    pressed = false;
  };
  begin();
  h.run(4, (dt) => interactions.update(dt));
  expect(h.saved.completed).toBe(false);
  h.saved.defeated.fill(1, 0, 3);
  h.saved.altarGuards = ALTAR_CAPTURED;
  begin();
  h.run(2, (dt) => interactions.update(dt));
  expect(h.saved.completed).toBe(false);
  h.held.clear();
  interactions.update(0.01);
  begin();
  h.run(1.5, (dt) => interactions.update(dt));
  expect(h.saved.completed).toBe(false);
  h.run(1.6, (dt) => interactions.update(dt));
  expect(h.saved.completed).toBe(true);
  altar.update(0.1);
  expect(altar.root.getObjectByName('altar:ink-stronghold')!.visible).toBe(false);
  altar.dispose();
  interactions.dispose();
});

it('guides players through clearing guards, assaulting the garrison and repairing the altar', () => {
  const h = setup();
  const situation: Situation = {
    scene: 'city',
    visitedCity: true,
    drop: null,
    nextCity: null,
    city: {
      name: '测试村',
      completed: false,
      gate: { x: 0, z: 0 },
      nearestGuard: { x: 10, z: 10 },
    },
  };
  const read = () =>
    objective({
      ...situation,
      city: { ...situation.city!, liberation: { altar: h.altar, ...liberation(h.layout, h.saved) } },
    });
  expect(read().text).toContain('50%');
  expect(read().target).toEqual(situation.city!.nearestGuard);
  h.saved.defeated.fill(1, 0, 3);
  expect(read().text).toContain('祭坛边还有 3 只墨怪');
  expect(read().target).toEqual(h.altar);
  h.saved.altarGuards = 7;
  expect(read().text).toContain('修好祭坛');
});
