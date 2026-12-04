import { Residents } from '@/systems/city/residents';
import { expect, it, vi } from 'vitest';
import { PlayerFigures } from '@/systems/figures/player-figure';
import { MonsterFigures } from '@/systems/combat/monster-figure';
import { Group, PerspectiveCamera, Vector3 } from 'three';
import { InfectionSystem } from '@/systems/combat/infection';
import { inkFighter, npcBattles } from '@/systems/combat/npc-combat';
import { shared, SHADOW_ONLY_LAYER } from '@/engine/render/ink-material';
import { deserializeWorld, serializeWorld, SAVE_VERSION } from '@/world/state';
import { areaKey, inkLevel, inkStrength } from '@/world/infection';
import { levelOf } from '@/world/progression';
import { localInk } from '@/systems/figures/ink-transition';
import { headless } from './support/headless';
import { InteractionSystem } from '@/systems/interaction/interaction';
import { Brush } from '@/systems/tools/brush';
import { INK_FOREARM_LENGTH } from '@/systems/tools/viewmodels';
import { npcInfected } from '@/world/infection';

it('shows both first-person paws after choosing ink at birth and moves the striking paw', () => {
  const h = headless();
  const camera = new PerspectiveCamera(65, 16 / 9, 0.05, 100);
  Object.assign(h.ctx, { renderer: { camera } });
  h.ctx.state.observing = true;
  h.ctx.state.player = { scene: { kind: 'wild' }, x: 0, y: 0, z: 0, yaw: 0 };
  const system = new InfectionSystem(h.ctx);
  expect(h.ctx.apply({ kind: 'chooseFaction', faction: 'ink' }).ok).toBe(true);
  h.run(3, dt => system.update(dt));
  const paws = camera.getObjectByName('first-person-ink-paws')!;
  expect(paws.visible).toBe(true);
  expect(paws.children).toHaveLength(2);
  const idle = paws.children[1]!.position.z;
  h.held.add('use');
  h.run(0.15, dt => system.update(dt));
  expect(paws.children[1]!.position.z).toBeLessThan(idle);
  Object.assign(h.ctx.player, { flying: true, grounded: false });
  h.place(0, 20, 0);
  system.update(1 / 60);
  const caster = h.ctx.scenes.active.root.getObjectByName('ink-body-shadow')!;
  expect(caster.children.length).toBeGreaterThan(0);
  for (const mesh of caster.children) {
    expect(mesh.layers.isEnabled(SHADOW_ONLY_LAYER)).toBe(true);
    expect(camera.layers.test(mesh.layers)).toBe(false);
  }
  Object.assign(h.ctx.player, { flying: false, grounded: true });
  for (const fov of [65, 90]) {
    camera.fov = fov;
    camera.updateProjectionMatrix();
    system.update(0);
    const attachment = (index: number) =>
      paws.children[index]!.localToWorld(new Vector3(0, 0, INK_FOREARM_LENGTH)).project(camera);
    const anchors = [attachment(0), attachment(1)];
    for (let frame = 0; frame < 60; frame++) {
      system.update(1 / 60);
      for (const [index, anchor] of anchors.entries()) {
        expect(anchor.y).toBeLessThan(-1);
        expect(attachment(index).distanceTo(anchor)).toBeLessThan(0.00001);
      }
    }
  }
  system.dispose();
  expect(paws.parent).toBeNull();
});

it('requires an uninterrupted brush stroke to recover a fallen resident from ink', () => {
  const h = headless();
  const person = 'resident:7';
  const fall = { scene: { kind: 'city' as const, id: 'c0_0' }, x: 0, y: 0, z: 0 };
  h.ctx.apply({ kind: 'infectNpc', person, site: fall });
  h.ctx.apply({ kind: 'defeatInfected', person, site: fall, fall });
  expect(npcInfected(h.ctx.state.infectedPeople, person)).toBe(true);
  expect(deserializeWorld(serializeWorld(h.ctx.state)).inkPools.get(person)).toMatchObject(fall);
  h.place(0, 0, 1, new Vector3(0, -1.6, -1));
  h.ctx.input.takeWheel = () => 0;
  const brush = new Brush(h.ctx);
  h.held.add('use');
  h.run(2, dt => brush.update(dt));
  h.held.clear();
  h.run(0.1, dt => brush.update(dt));
  h.held.add('use');
  h.run(2, dt => brush.update(dt));
  expect(h.ctx.state.inkPools.has(person)).toBe(true);
  h.run(1.1, dt => brush.update(dt));
  expect(h.ctx.state.inkPools.has(person)).toBe(false);
  expect(h.ctx.state.infectedPeople.get(person)).toMatchObject({ defeated: true, returnFrom: fall });
  expect(npcInfected(h.ctx.state.infectedPeople, person)).toBe(false);
});

it('lets untouched ink fade without respawning a monster, including old saved pools', () => {
  const h = headless();
  const id = 'wild:1,2:3';
  const fall = { scene: { kind: 'wild' as const }, x: 0, y: 2, z: -1 };
  h.ctx.state.inkPools.set(id, { ...fall, spring: { ...fall, x: 8 }, since: h.ctx.state.clock, type: 0 });
  const sys = new InfectionSystem(h.ctx);
  h.run(9.5, dt => sys.update(dt));
  expect(npcBattles(h.ctx).enemies.size).toBe(0);
  h.run(1, dt => sys.update(dt));
  expect(npcBattles(h.ctx).enemies.size).toBe(0);
  h.ctx.state.clock += 3600;
  h.run(1, dt => sys.update(dt));
  expect(npcBattles(h.ctx).enemies.size).toBe(0);
  expect(h.ctx.apply({ kind: 'paintInkPool', pool: id }).ok).toBe(false);
  expect(h.ctx.state.rescueHomes.size).toBe(0);
  sys.dispose();
});

it.each(['flying', 'gliding', 'airborne'])('blocks attacks and skills while %s and restores them on landing', mode => {
  const h = headless();
  h.ctx.state.infectedAt = { scene: { kind: 'wild' }, x: 0, y: 0, z: 0, kills: 5 };
  const target = inkFighter(h.ctx, h.physics, new Vector3(0, 0, -1), 'resident:air-target');
  const sys = new InfectionSystem(h.ctx);
  Object.assign(h.ctx.player, { grounded: mode !== 'airborne', flying: mode === 'flying', gliding: mode === 'gliding' });
  h.held.add('use');
  h.ctx.input.pressed = key => key === 'skill';
  h.ctx.input.consume = () => true;
  h.run(1, dt => sys.update(dt));
  expect(target.hp).toBe(target.maxHp);
  expect(h.count('player:attack')).toBe(0);
  expect(localInk.get(h.ctx)!.skillCooldown).toBe(0);
  Object.assign(h.ctx.player, { grounded: true, flying: false, gliding: false });
  h.run(1, dt => sys.update(dt));
  expect(h.count('player:attack')).toBeGreaterThan(0);
  expect(target.hp).toBeLessThan(target.maxHp);
  sys.dispose(); target.dispose();
});

it.each([0, 2, 5])('uses the current ink skill once per cooldown at %i kills', kills => {
  const h = headless();
  h.ctx.state.infectedAt = { scene: {kind: 'wild'}, x: 0, y: 0, z: 0, kills };
  const dash = vi.spyOn(h.ctx.player, 'dash');
  const defender = inkFighter(h.ctx, h.physics, new Vector3(0, 0, -1), 'resident:target');
  h.ctx.player.forward.set(0, 0, -1);
  const sys = new InfectionSystem(h.ctx);
  h.ctx.input.pressed = key => key === 'skill';
  h.run(0.6, dt => sys.update(dt));
  expect(localInk.get(h.ctx)!.skillCooldown).toBeGreaterThan(3);
  if (kills === 5) expect(h.combat.shieldLeft).toBe(35);
  else expect(dash).toHaveBeenCalledExactlyOnceWith(h.ctx.player.forward, kills === 2 ? 5 : 4, kills === 2 ? 0.28 : 0.22);
  expect(defender.maxHp - defender.hp).toBe(kills === 2 ? 14 : 0);
  sys.dispose();
  defender.dispose();
});

it('can throw immediately after transforming and unlocks roll and charge from defeats', () => {
  const h = headless();
  const site = { scene: { kind: 'wild' as const }, x: 0, y: 0, z: 0 };
  h.ctx.state.infectedAt = site;
  const sys = new InfectionSystem(h.ctx);
  const dash = vi.spyOn(h.ctx.player, 'dash');
  const target = inkFighter(h.ctx, h.physics, new Vector3(0, 0, -8), 'resident:ranged');
  target.hp = 1;
  let key = '';
  h.ctx.input.consume = action => {
    if (action !== key) return false;
    key = '';
    return true;
  };
  const cast = (slot: string) => { key = slot; h.run(0.6, dt => sys.update(dt)); };
  cast('slot1');
  expect(target.alive).toBe(false);
  expect(h.ctx.state.infectedAt?.kills).toBe(1);
  const second = inkFighter(h.ctx, h.physics, new Vector3(0, 0, -8), 'resident:second');
  cast('slot1');
  expect(second.hp).toBe(second.maxHp);
  h.run(3, dt => sys.update(dt));
  cast('slot1');
  expect(second.hp).toBeLessThan(second.maxHp);
  second.dispose();
  const infect = (person: string) => h.ctx.apply({ kind: 'infectNpc', person, site, byPlayer: true });
  infect('resident:first');
  infect('resident:first');
  expect(h.ctx.state.infectedAt?.kills).toBe(2);
  cast('slot2');
  expect(dash).toHaveBeenCalledWith(h.ctx.player.forward, 5, 0.36);
  cast('slot3');
  expect(dash).toHaveBeenCalledTimes(1);
  for (const id of ['third', 'fourth', 'fifth']) infect(id);
  const nearby = inkFighter(h.ctx, h.physics, new Vector3(0, 0, -1), 'resident:charge');
  cast('slot3');
  expect(dash).toHaveBeenCalledTimes(2);
  expect(nearby.hp).toBeLessThan(nearby.maxHp);
  nearby.dispose();
  target.dispose();
  sys.dispose();
});

it('switches health and armour independently of the human attribute allocation', () => {
  const h = headless();
  h.ctx.state.growth.attrs.health = 4;
  h.ctx.state.growth.attrs.armor = 3;
  const humanMax = h.combat.maxHp;
  h.combat.hp = humanMax;
  h.ctx.state.infectedAt = { scene: {kind: 'wild'}, x: 0, y: 0, z: 0 };
  h.combat.update(0);
  expect(h.combat.maxHp).toBeLessThan(humanMax);
  h.combat.damagePlayer(20);
  expect(h.combat.hp).toBe(h.combat.maxHp - 20);
  h.ctx.state.infectedAt = null;
  h.combat.update(0);
  expect(h.combat.hp).toBe(humanMax - 20);
  expect(h.ctx.state.growth.attrs.armor).toBe(3);
});

it('loses human interaction focus and harvest access on infection, then regains focus on recovery', () => {
  const h = headless();
  const interactions = new InteractionSystem(h.ctx);
  const activate = vi.fn();
  const action = { label: () => '交谈', activate };
  const target = { ...action, requiresHuman: true, scene: 'wild', radius: 3,
    pos: h.ctx.player.position.clone(), alt: action, talk: action };
  Object.assign(h.ctx.scenes.active, { ref: { kind: 'wild' } });
  interactions.add(target);
  interactions.update();
  expect(interactions.focused).toBe(target);
  h.ctx.state.infectedAt = { scene: { kind: 'wild' }, x: 0, y: 0, z: 0 };
  for (const key of ['interact', 'secondary', 'talk']) {
    h.ctx.input.pressed = input => input === key;
    interactions.update();
    expect(interactions.focused).toBeNull();
  }
  expect(activate).not.toHaveBeenCalled();
  expect(h.ctx.apply({ kind: 'harvest', source: 'test' })).toMatchObject({ ok: false, reason: '墨怪无法采集颜料' });
  h.ctx.state.infectedAt = null;
  interactions.update();
  expect(activate).toHaveBeenCalledTimes(1);
  interactions.dispose();
});

it('keeps a human human after a lethal monster hit and revives where they fell', () => {
  const h = headless();
  h.place(10, 0, 0);
  h.combat.damagePlayer(1, undefined, { inkMonster: true });
  expect(h.combat.infected).toBe(false);
  h.combat.damagePlayer(1000, undefined, { fall: true });
  expect(h.ctx.state.infectedAt).toBeNull();
  h.run(10, (dt) => h.combat.update(dt));
  h.place(12, 0, 0);
  h.combat.damagePlayer(1000, undefined, { inkMonster: true });
  h.run(2, (dt) => h.combat.update(dt));
  expect(h.ctx.player.position.x).toBe(12);
  expect(h.combat.infected).toBe(false);
  expect(h.combat.alive).toBe(true);
  h.combat.damagePlayer(1000, undefined, { inkMonster: true });
  expect(h.combat.hp).toBe(h.combat.maxHp);
});

it.each([false, true])('revives where the player fell with their current form (infected=%s)', infected => {
  const h = headless();
  if (infected) h.ctx.state.infectedAt = { scene: { kind: 'wild' }, x: 5, y: 0, z: 7, kills: 3 };
  h.place(41, 2, -32);
  const deathPosition = h.ctx.player.position.clone();
  h.combat.damagePlayer(1000, undefined, { fall: true });
  expect(h.combat.alive).toBe(false);
  h.place(0, 0, 0);
  h.run(2, dt => h.combat.update(dt));
  expect(h.combat.alive).toBe(true);
  expect(h.ctx.player.position.equals(deathPosition)).toBe(true);
  expect(h.combat.infected).toBe(infected);
  if (infected) expect(inkLevel(h.ctx.state.infectedAt?.kills)).toBe(1);
});

it('charges human death only once through respawn without changing faction', () => {
  const h = headless();
  const g = h.ctx.state.growth;
  g.xp = 450;
  g.attrs.armor = 3;
  g.points = 1;
  h.combat.damagePlayer(999, undefined, { inkMonster: true });
  expect(h.combat.infected).toBe(false);
  expect(g.xp).toBe(200);
  expect(g.attrs.armor).toBe(2);
  h.combat.damagePlayer(999);
  h.run(3, dt => h.combat.update(dt));
  expect([levelOf(g.xp), g.attrs.armor, g.points]).toEqual([2, 2, 1]);
});

it('loses ink evolution and one earned stack per death without erasing infection history', () => {
  const h = headless();
  h.ctx.state.growth.xp = 700;
  h.ctx.state.infectedAt = { scene: { kind: 'wild' }, x: 2, y: 0, z: 3, kills: 8, infections: 2 };
  for (const [level, stacks] of [[2, 1], [1, 0], [1, 0]]) {
    h.combat.damagePlayer(999);
    h.run(6, dt => h.combat.update(dt));
    const { infectedAt, growth } = deserializeWorld(serializeWorld(h.ctx.state));
    expect(inkLevel(infectedAt?.kills)).toBe(level);
    expect(inkStrength(infectedAt)).toBe(stacks);
    expect(infectedAt?.infections).toBe(2);
    expect(growth.xp).toBe(700);
  }
});

it('shows the attacked villager’s remaining health at their live position', () => {
  const h = headless();
  h.place(0, 0, 0);
  h.ctx.state.infectedAt = { scene: { kind: 'wild' }, x: 0, y: 0, z: 0 };
  h.ctx.player.forward.set(0, 0, -1);
  const defender = inkFighter(h.ctx, h.physics, new Vector3(0, 0, -1), 'resident:7');
  const sys = new InfectionSystem(h.ctx);
  h.held.add('use');
  sys.update(0.05);
  h.run(0.35, (dt) => sys.update(dt));
  expect(h.log).toContainEqual({ type: 'villager:hit', payload: {
    id: defender.barId, amount: 12, hp: 0.8, anchor: defender.position,
  } });
  sys.dispose();
  defender.dispose();
});

it('credits a lethal player swipe once, strengthens the next swipe and reduces incoming damage until cured', () => {
  const h = headless();
  const site = { scene: { kind: 'wild' as const }, x: 0, y: 0, z: 0 };
  h.ctx.state.infectedAt = site;
  h.place(0, 0, 0);
  h.ctx.player.forward.set(0, 0, -1);
  const first = inkFighter(h.ctx, h.physics, new Vector3(0, 0, -1), 'resident:1');
  const next = inkFighter(h.ctx, h.physics, new Vector3(0, 0, -1.8), 'resident:2');
  const sys = new InfectionSystem(h.ctx);
  const base = h.combat.maxHp;
  h.combat.damagePlayer(20);
  first.hp = 1;
  h.held.add('use');
  h.run(0.5, dt => sys.update(dt));
  expect(h.ctx.state.infectedAt?.infections).toBe(1);
  h.ctx.apply({ kind: 'infectNpc', person: 'resident:1', site, byPlayer: true });
  h.ctx.apply({ kind: 'infectNpc', person: 'resident:3', site });
  expect(deserializeWorld(serializeWorld(h.ctx.state)).infectedAt?.infections).toBe(1);
  h.combat.update(0);
  expect(h.combat.maxHp).toBe(base + 10);
  expect(h.combat.hp).toBe(base - 10);
  h.combat.damagePlayer(21);
  expect(h.combat.hp).toBeCloseTo(base - 30);
  h.run(0.82, dt => sys.update(dt));
  expect(next.hp).toBe(next.maxHp - 14);
  h.ctx.state.infectedAt = null;
  h.combat.update(0);
  expect(h.combat.maxHp).toBe(base);
  sys.dispose();
  first.dispose();
  next.dispose();
});

it('draws the human first, overlaps the growing monster, and reverses the handoff after recovery', () => {
  const h = headless();
  const sys = new InfectionSystem(h.ctx, undefined, true);
  const human = vi.spyOn(PlayerFigures.prototype, 'draw');
  const monster = vi.spyOn(MonsterFigures.prototype, 'draw');
  const frame = (dt: number) => { human.mockClear(); monster.mockClear(); sys.update(dt); };
  try {
    h.ctx.state.infectedAt = { scene: { kind: 'wild' }, x: 0, y: 0, z: 0 };
    frame(0.4);
    expect(human.mock.lastCall![1].dying).toBeGreaterThan(0);
    expect(monster).not.toHaveBeenCalled();
    frame(0.9);
    expect(human.mock.lastCall![1].dying).toBeGreaterThan(0.6);
    expect(monster.mock.lastCall![1].emergence).toBeGreaterThan(0);
    h.combat.update(1.3);
    frame(1.2);
    expect(human).not.toHaveBeenCalled();
    expect(monster.mock.lastCall![1].emergence).toBe(1);
    h.ctx.state.infectedAt = null;
    frame(0.25);
    expect(monster.mock.lastCall![1].washing).toBe(true);
    frame(1);
    expect(human).toHaveBeenCalled();
    expect(monster.mock.lastCall![1].emergence).toBeLessThan(0.2);
    frame(1);
    expect(human.mock.lastCall![1].dying).toBeLessThan(0.1);
    expect(monster).not.toHaveBeenCalled();
  } finally {
    human.mockRestore();
    monster.mockRestore();
    sys.dispose();
  }
});

function infectedWorld() {
  const h = headless();
  h.physics.ground = () => 0;
  const site = { scene: { kind: 'wild' as const }, x: 5, y: 0, z: 0 };
  h.ctx.apply({ kind: 'infectNpc', person: 'resident:7', site });
  h.ctx.state.inkAreas.set(areaKey(site), site);
  const sys = new InfectionSystem(h.ctx);
  const tick = (seconds = 0.6) => h.run(seconds, (dt) => sys.update(dt));
  const alive = () => [...npcBattles(h.ctx).enemies].filter((e) => e.alive());
  tick();
  return { h, site, sys, tick, alive };
}

it('saves an infected monster defeat across distance streaming, town borders and reloads', () => {
  const { h, sys, tick, alive } = infectedWorld();
  alive()[0]!.damage(10000, new Vector3());
  tick();
  expect(alive()).toHaveLength(0);
  expect(h.ctx.state.infectedPeople.get('resident:7')?.defeated).toBe(true);
  h.place(120, 0, 0);
  tick();
  h.place(0, 0, 0);
  tick();
  expect(alive()).toHaveLength(0);
  const wild = h.ctx.scenes.active;
  Object.assign(h.ctx.scenes, { active: { ...wild, root: new Group(), ref: { kind: 'city', id: 'c0_0' } } });
  tick();
  Object.assign(h.ctx.scenes, { active: wild });
  tick();
  expect(alive()).toHaveLength(0);
  const saved = serializeWorld(h.ctx.state);
  sys.dispose();
  Object.assign(h.ctx.state, deserializeWorld(saved));
  const reloaded = new InfectionSystem(h.ctx);
  h.run(1, (dt) => reloaded.update(dt));
  expect(alive()).toHaveLength(0);
  expect(h.ctx.state.infectedPeople.has('resident:7')).toBe(true);
  expect(h.ctx.state.inkAreas.size).toBe(1);
  reloaded.dispose();
});

it('preserves a fighting monster and the infection overlay across the seamless town border', () => {
  const { h, sys, tick, alive, site } = infectedWorld();
  const enemy = alive()[0]!;
  enemy.damage(10, new Vector3());
  const wild = h.ctx.scenes.active;
  const town = { ...wild, root: new Group(), ref: { kind: 'city' as const, id: 'c0_0' } };
  for (const scene of [town, wild, town, wild]) {
    Object.assign(h.ctx.scenes, { active: scene });
    tick();
    expect(alive()).toEqual([enemy]);
    expect(shared.uInkAreaCount.value).toBe(1);
    expect(shared.uInkAreas.value[0]!.toArray()).toEqual([site.x, site.z]);
  }
  // The original 60 HP monster has 50 HP left; crossing must not heal it.
  enemy.damage(50, new Vector3());
  expect(enemy.alive()).toBe(false);
  sys.dispose();
});

it('keeps infected monsters alive and visible through sunset, night and sunrise', () => {
  const { h, sys, tick, alive } = infectedWorld();
  const enemy = alive()[0]!;
  for (const hours of [8, 10, 13, 17, 23]) {
    h.ctx.state.calendarOffset = hours * 60;
    tick();
    expect(alive()).toEqual([enemy]);
    expect(shared.uInkAreaCount.value).toBe(1);
    expect(
      h.ctx.scenes.active.root.children.some((child) => child.visible && child.children.length > 0),
    ).toBe(true);
  }
  sys.dispose();
});

it('removes remote defeats and restores monsters when an optimistic defeat is rejected', () => {
  const { h, sys, tick, alive } = infectedWorld();
  const original = h.ctx.state.infectedPeople.get('resident:7')!;
  alive()[0]!.damage(10000, new Vector3());
  // A server correction puts back the authoritative undefeated record.
  h.ctx.state.infectedPeople.set('resident:7', original);
  tick();
  expect(alive()).toHaveLength(1);
  h.ctx.state.infectedPeople.set('resident:7', { ...original, defeated: true });
  h.ctx.events.emit('patch:applied', {
    patch: { kind: 'defeatInfected', person: 'resident:7' },
    remote: true,
  });
  expect(alive()).toHaveLength(0);
  tick();
  expect(alive()).toHaveLength(0);
  sys.dispose();
});

it('reads old infection records without clearing existing infections or ink areas', () => {
  const { h, sys } = infectedWorld();
  const json = JSON.parse(serializeWorld(h.ctx.state));
  json.version = 12;
  const saved = deserializeWorld(JSON.stringify(json));
  expect(saved.version).toBe(SAVE_VERSION);
  expect(saved.infectedPeople.get('resident:7')?.defeated).toBeUndefined();
  expect(saved.inkAreas).toEqual(h.ctx.state.inkAreas);
  sys.dispose();
});

it('waits for the last healthy resident then saves the local ink area and both infections', () => {
  const h = headless();
  const sys = new InfectionSystem(h.ctx);
  const npc = inkFighter(h.ctx, h.physics, new Vector3(5, 0, 0), 'resident:7');
  h.ctx.state.infectedAt = { scene: { kind: 'wild' }, x: 0, y: 0, z: 0 };
  h.run(1, (dt) => sys.update(dt));
  expect(h.ctx.state.inkAreas.size).toBe(0);
  npc.damage(1000);
  h.run(1, (dt) => sys.update(dt));
  expect(h.ctx.state.inkAreas.size).toBe(1);
  expect(npcBattles(h.ctx).enemies.size).toBe(2); // Living ink player and the infected resident.
  expect(shared.uInkAreaCount.value).toBe(1);
  const partial = shared.uInkAreaStrength.value[0]!;
  expect(partial).toBeGreaterThan(0);
  expect(partial).toBeLessThan(1);
  h.run(4, (dt) => sys.update(dt));
  expect(shared.uInkAreaStrength.value[0]).toBe(1);
  const saved = deserializeWorld(serializeWorld(h.ctx.state));
  expect(saved.infectedPeople).toEqual(h.ctx.state.infectedPeople);
  expect(saved.inkAreas).toEqual(h.ctx.state.inkAreas);
  expect(saved.infectedAt).toEqual(h.ctx.state.infectedAt);
  npc.dispose();
  sys.dispose();
  expect(shared.uInkAreaCount.value).toBe(0);
});

it('walks the original resident from the defeat site to their door and saves the arrival', () => {
  const h = headless();
  const site = { scene: { kind: 'wild' as const }, x: 5, y: 0, z: 0 };
  const spot = { x: 25, y: 0, z: 0, seed: 7, angle: 0, name: 'local' };
  const person = 'resident:7';
  h.ctx.apply({ kind: 'infectNpc', person, site });
  h.ctx.apply({ kind: 'defeatInfected', person, site: { ...site, x: 10 } });
  const people = [spot];
  const controller = new Residents(h.ctx, () => people, new Group(),
    () => ({ ground: () => 0, grid: { cell: 1, walkable: () => true },
      sites: { guard: [], mage: [], villager: [], woodcutter: [] }, streets: [] }), h.physics);
  // Outside model draw range, the same return route still ticks without a WebGL renderer.
  h.ctx.player.position.set(115, 0, 0);
  vi.stubGlobal('window', {});
  try {
    h.run(1, dt => controller.update(dt));
    const checkpoint = h.ctx.state.infectedPeople.get(person)?.returnFrom;
    expect(checkpoint?.x).toBeGreaterThan(10);
    expect(checkpoint?.x).toBeLessThan(15);
    h.ctx.player.position.set(145, 0, 0);
    h.run(6, dt => controller.update(dt));
    expect(deserializeWorld(serializeWorld(h.ctx.state)).infectedPeople.get(person)).toMatchObject({ defeated: true });
    expect(h.ctx.state.infectedPeople.get(person)?.returnFrom).toBeUndefined();
  } finally {
    controller.dispose();
    vi.unstubAllGlobals();
  }
});

it.each(['traveller:21', 'outing:21'])('does not return a homeless %s after defeat', person => {
  const h = headless();
  const site = { scene: { kind: 'wild' as const }, x: 5, y: 0, z: 0 };
  h.ctx.apply({ kind: 'infectNpc', person, site });
  h.ctx.apply({ kind: 'defeatInfected', person, site });
  const record = deserializeWorld(serializeWorld(h.ctx.state)).infectedPeople.get(person);
  expect(record?.lost).toBe(true);
  expect(record?.returnFrom).toBeUndefined();
  expect(record?.returnedAt).toBeUndefined();
});

it('grows between skill unlocks and keeps the displayed height continuous when the form changes', () => {
  const h = headless();
  const site = { scene: { kind: 'wild' as const }, x: 0, y: 0, z: 0 };
  h.ctx.state.infectedAt = { ...site, kills: 1 };
  const sys = new InfectionSystem(h.ctx, undefined, true);
  const draw = vi.spyOn(MonsterFigures.prototype, 'draw');
  const sample = (kills: number, dt: number) => {
    h.ctx.state.infectedAt = { ...site, kills };
    sys.update(dt);
    const [form, pose] = draw.mock.lastCall!;
    return { key: form.key, height: pose.height! };
  };
  try {
    const saved = sample(1, 0);
    expect(saved.height).toBeCloseTo(1.46);
    expect(sample(2, 0)).toEqual({ key: 'weasel', height: saved.height });
    const halfway = sample(2, 0.8).height;
    expect(halfway).toBeGreaterThan(saved.height);
    expect(halfway).toBeLessThan(1.72);
    expect(sample(5, 0)).toEqual({ key: 'giant', height: halfway });
    expect(sample(5, 1.6).height).toBe(2.5);
    expect(sample(2, 0.8).height).toBeCloseTo(2.11);
    expect(sample(2, 0.8).height).toBeCloseTo(1.72);
  } finally {
    draw.mockRestore();
    sys.dispose();
  }
});
