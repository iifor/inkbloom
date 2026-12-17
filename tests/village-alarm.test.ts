import { Vector3, Group, MeshBasicMaterial } from 'three';
import { afterEach, expect, it, vi } from 'vitest';
import { TUNING } from '@/content/tuning';
import { NpcFighter, npcBattles, type NpcEnemy } from '@/systems/combat/npc-combat';
import type { AlarmVillage } from '@/systems/combat/village-alarm';
import { MonsterGroup } from '@/systems/combat/monsters';
import { enemyIndex } from '@/content/enemies';
import { headless } from './support/headless';
import { Residents } from '@/systems/city/residents';
import { VillageExpedition } from '@/systems/combat/village-expedition';
import { cityStates } from '@/world/state';
import { generateCity } from '@/world/city/layout';
import { COUNTERATTACK } from '@/world/counterattack';

afterEach(() => vi.restoreAllMocks());

it.each([0, 0.99])('assembles at most three existing villagers, defeats a monster and does not go out again before the village cooldown (%s)', roll => {
  vi.spyOn(Math, 'random').mockReturnValue(roll);
  const layout = generateCity('v', 42, 3);
  const h = headless({ cities: { v: layout } });
  cityStates(h.ctx.state, 'v', layout);
  h.ctx.state.cities.get('v')!.peaceful = true;
  h.ctx.state.infectedAt = { scene: { kind: 'wild' }, x: 0, y: 0, z: 0 };
  h.physics.ground = () => 0;
  const battles = npcBattles(h.ctx);
  const rally = { x: 0, z: 0 };
  const village: AlarmVillage = {
    id: 'v', physics: h.physics, altar: rally, contains: p => p.z < 10, gather: () => [],
    area: () => ({ ground: () => 0, streets: [], sites: { guard: [], woodcutter: [], mage: [], villager: [] },
      grid: { cell: 1, walkable: () => true } }),
  };
  const people = Array.from({ length: 12 }, (_, i) => {
    const p = new NpcFighter(battles, h.physics, new Vector3(i % 3 - 1, 0, Math.floor(i / 3) - 1));
    battles.alarms.enrol(p, village);
    return p;
  });
  let hp = 26;
  battles.enemies.add({ physics: h.physics, position: new Vector3(0, 0, 60), radius: 0.5,
    alive: () => hp > 0, damage: n => { hp -= n; } });
  const party = new VillageExpedition(village, battles);
  const recruit = (_: { x: number; z: number }, n: number) => ({ rally, party: people.slice(0, n) });
  party.update(0, false, rally, 5, recruit);
  expect(people.filter(p => p.expedition)).toHaveLength(0);
  h.ctx.state.clock = COUNTERATTACK.warmup;
  party.update(h.ctx.state.clock, true, rally, 5, recruit);
  party.update(h.ctx.state.clock, true, rally, 5, recruit);
  // a village that can spare five sends five
  expect(people.filter(p => p.expedition)).toHaveLength(5);
  h.run(150, dt => {
    party.update(h.ctx.state.clock, true, rally, 5, recruit);
    for (const p of people) p.update(dt);
    battles.alarms.update();
  });
  expect(hp).toBeLessThanOrEqual(0);
  expect(people.filter(p => p.expedition || p.position.length() >= 8).map(p => p.position.toArray())).toEqual([]);
  expect(h.count('npc:alarm')).toBeGreaterThan(0);
  hp = 26;
  h.ctx.state.clock += COUNTERATTACK.cooldown;
  party.update(h.ctx.state.clock, true, rally, 5, recruit);
  expect(people.filter(p => p.expedition)).toHaveLength(0);
  const reloaded = new VillageExpedition(village, battles);
  h.ctx.state.clock += COUNTERATTACK.cooldown;
  reloaded.update(h.ctx.state.clock, true, rally, 5, recruit);
  expect(people.filter(p => p.expedition)).toHaveLength(0);
  party.dispose(); reloaded.dispose(); people.forEach(p => p.dispose());
});

it('a wilderness witness calls when a listener comes within earshot and shares the sighting locally', () => {
  const h = headless();
  h.place(500, 0, 500);
  const battles = npcBattles(h.ctx);
  const witness = new NpcFighter(battles, h.physics, new Vector3());
  const threat: NpcEnemy = { physics: h.physics, position: new Vector3(0, 0, 4), radius: 0.5,
    alive: () => true, damage: vi.fn() };
  battles.enemies.add(threat);
  witness.update(0.1);
  expect(h.count('npc:alarm')).toBe(0);
  const helper = new NpcFighter(battles, h.physics, new Vector3(30, 0, 0));
  const distant = new NpcFighter(battles, h.physics, new Vector3(130, 0, 0));
  h.run(1, dt => { witness.update(dt); helper.update(dt); distant.update(dt); });
  expect(h.count('npc:alarm')).toBe(1);
  expect(helper.target).toBe(threat);
  expect(distant.target).toBeUndefined();
});

it('a lone witness runs to the entrance, is protected indoors, and emerges once the threat leaves', () => {
  const h = headless();
  h.place(500, 0, 500);
  const battles = npcBattles(h.ctx);
  const witness = new NpcFighter(battles, h.physics, new Vector3());
  const entrance = new Vector3(5, 0, 0);
  battles.addShelter(h.physics, entrance, new Vector3(7, 0, 0));
  const threat: NpcEnemy = { physics: h.physics, position: new Vector3(0, 0, 3),
    radius: 0.5, alive: () => true, damage: vi.fn() };
  battles.enemies.add(threat);
  const tick = (dt: number) => witness.update(dt, () => 0);
  h.run(0.4, tick);
  expect(witness.position.x).toBeGreaterThan(0);
  expect(witness.sheltered).toBe(false);
  h.run(5, tick);
  expect(witness.sheltered).toBe(true);
  expect(battles.victim(h.physics, threat.position, 20)).toBeUndefined();
  witness.damage(10, threat);
  expect(witness.hp).toBe(witness.maxHp);
  battles.enemies.delete(threat);
  h.run(3.2, tick);
  expect(witness.sheltered).toBe(false);
  expect(witness.position.distanceTo(entrance)).toBeLessThan(0.1);
});

it('keeps a small patrol through midnight and wakes the other households on alarm', () => {
  vi.stubGlobal('window', {});
  const h = headless();
  h.place(1000, 0, 1000);
  const spots = Array.from({ length: 96 }, (_, seed) => ({ x: seed % 12, z: seed % 8, y: 0, angle: 0, seed, name: '村民' }));
  const area = { grid: { cell: 1, walkable: () => true }, ground: () => 0,
    streets: [], sites: { guard: [], woodcutter: [], mage: [], villager: [] } };
  const residents = new Residents(h.ctx, () => spots, new Group(), () => area, h.physics,
    { id: 'c2_1', altar: { x: 0, z: 0 } });
  function responders(hour: number) {
    h.ctx.state.clock = (hour - TUNING.day.startHour) * TUNING.day.length / 24;
    residents.update(1);
    const village = residents['alarmVillage']!;
    let people = village.gather({ x: 0, z: 0 }, 260);
    for (let i = 0; village.gatherPending?.() && i < 200; i++) {
      residents['planPending']();
      people = village.gather({ x: 0, z: 0 }, 260);
    }
    expect(village.gatherPending?.()).toBe(false);
    return people.map(p => p.voiceSeed);
  }
  try {
    expect(responders(12).length).toBe(96);
    responders(23);
    const watch = [...residents['patrol']];
    expect(watch.length).toBeGreaterThanOrEqual(3);
    expect(watch.length).toBeLessThanOrEqual(10);
    expect(responders(24 + 44 / 60)).toHaveLength(96);
    expect([...residents['patrol']]).toEqual(watch);
    const caller = residents['fighters'].get(watch[0]!)!;
    for (const spot of watch.slice(1)) residents['fighters'].get(spot)!.position.x += 500;
    const alarms = npcBattles(h.ctx).alarms;
    alarms.attacked(caller, { position: caller.position.clone(), alive: () => true, physics: h.physics } as NpcEnemy);
    const sleeper = spots.find(spot => !watch.includes(spot) && residents['fighters'].get(spot)?.alarmRole)!;
    const helper = residents['fighters'].get(sleeper)!;
    expect(helper.position).toMatchObject({ x: sleeper.x, z: sleeper.z });
    expect(alarms.waking(helper)).toBe(true);
    residents.update(0.5);
    expect(alarms.role(helper)).toBeDefined();
    h.ctx.state.clock += 11;
    expect(alarms.waking(helper)).toBe(false);
    expect(responders(36).length).toBe(96);
  } finally {
    residents.dispose();
    vi.unstubAllGlobals();
  }
});

it('recruits deferred listeners and an altar runner after background planning finishes', () => {
  vi.spyOn(Math, 'random').mockReturnValue(0);
  const h = headless();
  h.place(1000, 0, 1000);
  const battles = npcBattles(h.ctx);
  const caller = new NpcFighter(battles, h.physics, new Vector3());
  let pending = true;
  const helpers: NpcFighter[] = [];
  const village: AlarmVillage = {
    id: 'deferred', physics: h.physics, altar: { x: 30, z: 0 },
    area: () => ({ grid: { cell: 1, walkable: () => true }, ground: () => 0,
      streets: [], sites: { guard: [], woodcutter: [], mage: [], villager: [] } }),
    gather: () => [caller, ...helpers], gatherPending: () => pending,
  };
  battles.alarms.enrol(caller, village);
  battles.addShelter(h.physics, new Vector3(5, 0, 0), new Vector3(7, 0, 0));
  const shelter = vi.spyOn(caller, 'seekShelter');
  const threat: NpcEnemy = { physics: h.physics, position: new Vector3(0, 0, 3),
    radius: 0.5, alive: () => true, damage: vi.fn() };
  try {
    battles.alarms.attacked(caller, threat);
    expect(shelter).not.toHaveBeenCalled();
    expect(battles.alarms.role(caller)).toBe('help');
    for (let i = 0; i < 2; i++) {
      const helper = new NpcFighter(battles, h.physics, new Vector3(10 + i, 0, 0));
      helpers.push(helper);
      battles.alarms.enrol(helper, village);
    }
    // The final batch must be recruited even though the pending flag has just cleared.
    pending = false;
    h.ctx.state.clock += 0.1;
    battles.alarms.update();
    expect(helpers.map(p => battles.alarms.role(p)).sort()).toEqual(['help', 'report']);
  } finally {
    caller.dispose();
    helpers.forEach(p => p.dispose());
  }
});

it.each([[0, 1], [0.5, 3], [0.99, 5]])('spaces the alarm calls and cheers only after the last threat leaves (%s)', (roll, total) => {
  const s = setup(roll);
  s.h.place(80, 0, 0);
  const other = { ...s.enemy, position: new Vector3(83, 0, 0), alive: () => true };
  s.battles.enemies.add(other);
  const calls: number[] = [];
  s.h.ctx.events.on('npc:alarm', e => { if (e.stage !== 'altar') calls.push(s.h.ctx.state.clock); });
  s.people[0]!.damage(1, s.enemy);
  const tick = () => s.battles.alarms.update();
  s.battles.alarms.sighted(s.people[0]!, other);
  s.h.run(16, tick);
  expect(calls).toHaveLength(total);
  expect(calls.slice(1).every((t, i) => t - calls[i]! >= 2.99)).toBe(true);
  s.end();
  s.h.run(1, tick);
  expect(s.h.count('player:cheer')).toBe(0);
  other.position.x = 400;
  s.h.run(6, tick);
  expect(s.h.count('player:cheer')).toBe(1);
  s.stop();
});
function setup(random = 0, wall = false) {
  vi.spyOn(Math, 'random').mockReturnValue(random);
  const h = headless();
  h.physics.ground = () => 0;
  h.place(400, 0, 400);
  const battles = npcBattles(h.ctx);
  const people = [
    new Vector3(80, 0, 0),
    new Vector3(70, 0, 6),
    new Vector3(74, 0, -8),
    new Vector3(100, 0, 9),
    new Vector3(112, 0, -12),
    new Vector3(125, 0, 16),
    new Vector3(-100, 0, 0),
  ].map((p) => new NpcFighter(battles, h.physics, p));
  if (wall) h.physics.addBox('wall', { x: 30, y: 0, z: -15 }, { x: 35, y: 3, z: 15 });
  const area = {
    grid: {
      cell: 1,
      walkable: (x: number, z: number) =>
        Math.abs(x) < 300 && Math.abs(z) < 300 && !(wall && x >= 29 && x <= 35 && z >= -16 && z <= 15),
    },
    ground: () => 0,
    streets: [],
    sites: { guard: [], woodcutter: [], mage: [], villager: [] },
  };
  const village: AlarmVillage = {
    id: 'test-village',
    physics: h.physics,
    altar: { x: 0, z: 0 },
    area: () => area,
    gather: (at, radius) =>
      people.filter((p) => Math.hypot(p.position.x - at.x, p.position.z - at.z) <= radius),
  };
  people.forEach((p) => { p.facing = Math.PI / 2; battles.alarms.enrol(p, village); });
  let alive = true;
  const enemy: NpcEnemy = {
    position: new Vector3(82, 0, 0),
    radius: 0.45,
    physics: h.physics,
    alive: () => alive,
    damage: vi.fn(),
  };
  battles.enemies.add(enemy);
  const tick = (dt: number) => people.forEach((p) => p.update(dt));
  const stop = () => {
    people.forEach((p) => p.dispose());
    battles.enemies.delete(enemy);
  };
  return {
    h,
    battles,
    people,
    enemy,
    village,
    area,
    tick,
    stop,
    end: () => {
      alive = false;
    },
  };
}

it('requires a close unobstructed frontal sighting even when the witness takes damage', () => {
  const s = setup();
  const witness = s.people[0]!;
  for (const [dx, dz] of [[21, 0], [-2, 0], [1, 3]]) {
    s.enemy.position.set(80 + dx!, 0, dz!);
    expect(s.battles.alarms.sighted(witness, s.enemy)).toBe(false);
    witness.damage(1, s.enemy);
  }
  s.enemy.position.set(85, 0, 0);
  s.h.physics.addBox('wall', { x: 82, y: 0, z: -1 }, { x: 83, y: 3, z: 1 });
  witness.damage(1, s.enemy);
  expect(s.battles.alarms.sighted(witness, s.enemy)).toBe(false);
  expect(s.h.count('npc:alarm')).toBe(0);
  s.enemy.position.set(84, 0, 3);
  expect(s.battles.alarms.sighted(witness, s.enemy)).toBe(true);
  expect(s.h.count('npc:alarm')).toBe(1);
  s.stop();
});

it('wakes a sleeping responder before they start travelling from home', () => {
  const s = setup();
  s.village.wakeDelay = () => 6;
  s.people[0]!.damage(1, s.enemy);
  const helper = s.people[1]!;
  const home = helper.position.clone();
  expect(s.battles.alarms.waking(s.people[0]!)).toBe(false);
  s.h.run(4, s.tick);
  expect(helper.position.equals(home)).toBe(true);
  s.h.run(4, s.tick);
  expect(helper.position.distanceTo(home)).toBeGreaterThan(1);
  s.stop();
});

it('pursues an ink player across the village edge and returns around a fence after a distant escape', () => {
  const s = setup();
  s.village.contains = p => p.x <= 90;
  const player = { ...s.enemy, localPlayer: true as const };
  s.battles.enemies.delete(s.enemy);
  s.battles.enemies.add(player);
  const defender = s.people[0]!;
  defender.damage(1, player);
  expect(defender.alarmRole).toBe('help');
  player.position.x = 89;
  s.h.run(1, s.tick);
  expect(defender.position.x).toBeGreaterThan(80);
  player.position.x = 91;
  s.h.run(2, s.tick);
  expect(defender.alarmRole).toBe('help');
  player.position.x = 95;
  s.h.run(2, s.tick);
  expect(defender.position.x).toBeGreaterThan(90);
  player.position.x = 300;
  s.h.run(0.5, s.tick);
  expect(s.people.every(p => !p.alarmRole)).toBe(true);
  expect(defender.target).toBeUndefined();
  const home = { x: 70, z: 0 };
  s.h.physics.addBox('fence', { x: 76, y: 0, z: -3 }, { x: 78, y: 3, z: 3 });
  s.area.grid.walkable = (x, z) => x < 75 || x > 79 || Math.abs(z) > 4;
  s.h.run(18, dt => {
    defender.update(dt);
    if (!defender.busy) s.battles.alarms.resumeRoutine(defender, home, dt, () => 0, []);
  });
  expect(Math.hypot(defender.position.x - home.x, defender.position.z - home.z)).toBeLessThan(0.8);
  s.stop();
});

it('searches the last visible escape direction for twenty seconds, without following a hidden turn', () => {
  const s = setup();
  const defender = s.people[0]!;
  defender.damage(1, s.enemy);
  s.h.run(0.1, s.tick);
  s.enemy.position.x += 2;
  s.h.run(0.1, s.tick);
  const start = defender.position.x;
  s.enemy.position.set(75, 0, 45);
  s.h.run(19.5, s.tick);
  expect(defender.searching).toBe(true);
  expect(defender.position.x).toBeGreaterThan(start + 5);
  expect(Math.abs(defender.position.z)).toBeLessThan(5);
  s.h.run(0.6, s.tick);
  expect(defender.busy).toBe(false);
  s.stop();
});

it('can take either outgoing street at an unseen fork', () => {
  const s = setup();
  const from = new Vector3(80, 0, 0);
  Object.assign(s.area, { roadsNear: () => [
    [{ x: 75, z: 0 }, from, { x: 85, z: 3 }],
    [from, { x: 85, z: -4 }],
  ] });
  const choose = () => s.battles.alarms.searchStep(s.people[0]!, from, new Vector3(1, 0, 0));
  expect(choose().z).toBe(3);
  vi.mocked(Math.random).mockReturnValue(0.99);
  expect(choose().z).toBe(-4);
  s.stop();
});

it('restarts the full search window after the defender sees the target again', () => {
  const s = setup();
  const p = s.people[0]!;
  p.damage(1, s.enemy);
  s.h.run(0.1, s.tick);
  s.enemy.position.z = 50;
  s.h.run(12, s.tick);
  expect(p.searching).toBe(true);
  s.enemy.position.copy(p.position).x += 3;
  p.facing = Math.PI / 2;
  s.h.run(0.1, s.tick);
  expect(p.searching).toBe(false);
  s.enemy.position.z = 50;
  s.h.run(12, s.tick);
  expect(p.searching).toBe(true);
  s.h.run(8.2, s.tick);
  expect(p.busy).toBe(false);
  s.stop();
});

it.each([[0, 3], [0.5, 4], [0.99, 5]])('shares one quota across shout, relay and ordinary target searches (%s)', (roll, count) => {
  const s = setup(roll);
  for (const [i, p] of s.people.entries()) p.position.set(80 + i, 0, 0);
  s.people[0]!.damage(1, s.enemy);
  const runner = s.people.find(p => p.alarmRole === 'report')!;
  runner.position.set(3.8, 0, 0);
  runner.update(0.1);
  s.h.run(1, s.tick);
  expect(s.people.filter(p => p.alarmRole)).toHaveLength(count);
  expect(s.people.filter(p => !p.alarmRole).every(p => !p.target)).toBe(true);
  const second = { ...s.enemy, position: new Vector3(85, 0, 0) };
  s.battles.enemies.add(second);
  s.battles.alarms.sighted(s.people[0]!, second);
  s.h.run(0.5, s.tick);
  expect(s.people.filter(p => p.alarmRole)).toHaveLength(Math.min(2 * count, s.people.length));
  expect(s.people.filter(p => s.battles.alarms.enemy(p) === second).length).toBeGreaterThan(0);
  second.position.x = 1000;
  s.h.run(0.5, s.tick);
  expect(s.people.filter(p => p.alarmRole)).toHaveLength(count);
  s.stop();
});

it.each([
  [0, 1],
  [0.5, 2],
  [0.99, 3],
])('chooses %s random rolls as %s messengers and keeps other neighbours helping', (roll, count) => {
  const s = setup(roll);
  s.people[0]!.damage(1, s.enemy);
  expect(s.people.filter((p) => p.alarmRole === 'report')).toHaveLength(count);
  expect(s.people.filter((p) => p.alarmRole === 'help').length).toBeGreaterThan(1);
  expect(s.people.at(-1)!.alarmRole).toBeUndefined();
  expect(s.h.count('npc:alarm')).toBe(1);
  for (let i = 0; i < 10; i++) s.people[0]!.damage(1, s.enemy);
  expect(s.h.count('npc:alarm')).toBe(1);
  expect(s.people.filter((p) => p.alarmRole === 'report')).toHaveLength(count);
  s.stop();
});

it.each([false, true])(
  'runs to the altar before summoning distant villagers, with physical collision (wall=%s)',
  (wall) => {
    const s = setup(0, wall);
    s.people.slice(2, -1).forEach(p => p.position.set(1000, 0, 1000));
    s.people[0]!.damage(1, s.enemy);
    const runner = s.people.find((p) => p.alarmRole === 'report')!,
      far = s.people.at(-1)!;
    const from = runner.position.clone();
    s.h.run(1, s.tick);
    expect(runner.position.distanceTo(from)).toBeGreaterThan(3.5);
    expect(far.alarmRole).toBeUndefined();
    let relayed = false;
    for (let i = 0; i < 2400; i++) {
      s.h.run(1 / 30, s.tick);
      if (wall)
        expect(
          runner.position.x < 29.72 || runner.position.x > 35.28 || Math.abs(runner.position.z) > 15.28,
        ).toBe(true);
      if (s.h.count('npc:alarm') > 1) {
        relayed = true;
        break;
      }
    }
    expect(relayed).toBe(true);
    expect(Math.hypot(runner.position.x, runner.position.z)).toBeLessThan(5.3);
    expect(far.alarmRole).toBe('help');
    s.h.run(60, s.tick);
    expect(far.position.distanceTo(s.enemy.position)).toBeLessThan(3);
    expect(s.enemy.damage).toHaveBeenCalled();
    expect(s.h.count('npc:alarm')).toBe(2);
    s.end();
    s.h.run(0.1, s.tick);
    expect(s.people.every((p) => !p.busy)).toBe(true);
    s.stop();
  },
);

it('does not announce at the altar while a route is blocked, or recruit another village', () => {
  const s = setup();
  s.area.grid.walkable = () => false;
  const other = new NpcFighter(s.battles, s.h.physics, new Vector3(40, 0, 30));
  s.battles.alarms.enrol(other, { ...s.village, id: 'other', gather: () => [other] });
  s.people[0]!.damage(1, s.enemy);
  s.h.run(40, s.tick);
  expect(s.h.count('npc:alarm')).toBe(1);
  expect(other.alarmRole).toBeUndefined();
  s.battles.alarms.unregister(s.village);
  expect(s.people.every((p) => !p.alarmRole)).toBe(true);
  other.dispose();
  s.stop();
});

it('ignores ordinary damage and recruits neither dead villagers nor disposed actors', () => {
  const s = setup();
  s.people[1]!.dispose();
  s.people[2]!.damage(100);
  s.people[0]!.damage(1);
  expect(s.h.count('npc:alarm')).toBe(0);
  s.people[0]!.damage(1, s.enemy);
  expect(s.people[1]!.alarmRole).toBeUndefined();
  expect(s.people[2]!.alarmRole).toBeUndefined();
  s.end();
  s.h.run(0.1, s.tick);
  expect(s.people[0]!.alarmRole).toBeUndefined();
  s.stop();
});

it.each(['blot', 'spitter'] as const)(
  'real %s attacks trigger a village alarm through the combat damage path',
  (kind) => {
    const s = setup();
    s.battles.enemies.delete(s.enemy);
    const group = new MonsterGroup(s.h.ctx, s.h.physics, new Group(), new MeshBasicMaterial());
    s.people[0]!.facing = Math.PI;
    // Isolate the witness so the attacker stays to fight instead of retreating from a group.
    for (const person of s.people.slice(1)) person.position.z += 35;
    group.spawn(enemyIndex(kind), new Vector3(80, 0, -4), { tag: 'test' });
    s.h.run(5, (dt) => {
      s.tick(dt);
      group.update(dt);
    });
    expect(s.h.count('npc:alarm')).toBeGreaterThan(0);
    group.dispose();
    s.stop();
  },
);

it('sounds a fresh alarm when a new wave attacks during the sighting cooldown', () => {
  const s = setup();
  s.people[0]!.damage(1, s.enemy);
  s.end();
  s.h.run(0.1, s.tick);
  expect(s.people.every((p) => !p.alarmRole)).toBe(true);
  const next = { ...s.enemy, alive: () => true };
  s.battles.enemies.add(next);
  s.people[0]!.damage(1, next);
  expect(s.h.count('npc:alarm')).toBe(2);
  expect(s.people[0]!.alarmRole).toBe('help');
  expect(s.people.some((p) => p.alarmRole === 'report')).toBe(true);
  s.battles.enemies.delete(next);
  s.stop();
});

it('replans around a physical garden wall missing from the coarse village grid', () => {
  const s = setup();
  s.h.physics.addBox('garden', { x: 58, y: 0, z: -10 }, { x: 60, y: 2, z: 10 });
  s.people[0]!.damage(1, s.enemy);
  const runner = s.people.find((p) => p.alarmRole === 'report')!;
  for (let i = 0; i < 1800 && s.h.count('npc:alarm') < 2; i++) {
    s.h.run(1 / 30, s.tick);
    expect(
      runner.position.x < 57.72 || runner.position.x > 60.28 || Math.abs(runner.position.z) > 10.28,
    ).toBe(true);
  }
  expect(s.h.count('npc:alarm')).toBe(2);
  expect(Math.hypot(runner.position.x, runner.position.z)).toBeLessThan(5.3);
  s.stop();
});

it('leaves a thin fenced garden through its opening instead of crossing the first grid cell', () => {
  const s = setup();
  s.people[0]!.position.set(20, 0, 1);
  s.enemy.position.set(22, 0, 1);
  s.people[1]!.position.set(0.307, 0, 1.198);
  s.people.slice(2).forEach((p) => p.position.set(1000, 0, 1000));
  const village = { ...s.village, altar: { x: 120, z: 0 } };
  s.people.forEach((p) => s.battles.alarms.enrol(p, village));
  s.h.physics.addBox('house', { x: -8.5, y: 0, z: -7.7 }, { x: 0.22, y: 4, z: 0.097 });
  s.h.physics.addBox('front-fence', { x: -2.86, y: 0, z: 1.87 }, { x: 0.652, y: 1, z: 1.93 });
  s.h.physics.addBox('side-fence', { x: 0.592, y: 0, z: -0.333 }, { x: 0.652, y: 1, z: 1.93 });
  s.people[0]!.damage(1, s.enemy);
  const runner = s.people[1]!;
  let leftViaOpening = false;
  for (let i = 0; i < 2400 && s.h.count('npc:alarm') < 2; i++) {
    s.h.run(1 / 30, s.tick);
    if (runner.position.x < -3.14) leftViaOpening = true;
    expect(
      runner.position.x < 0.312 ||
        runner.position.x > 0.932 ||
        runner.position.z < -0.613 ||
        runner.position.z > 2.21,
    ).toBe(true);
  }
  expect(leftViaOpening).toBe(true);
  expect(s.h.count('npc:alarm')).toBe(2);
  s.stop();
});

it('does not re-gather every frame once alarm quotas and runners are filled, or while deferred planning runs', () => {
  vi.spyOn(Math, 'random').mockReturnValue(0);
  const h = headless();
  h.place(1000, 0, 1000);
  const battles = npcBattles(h.ctx);
  const people = Array.from({ length: 6 }, (_, i) => new NpcFighter(battles, h.physics, new Vector3(i * 2, 0, 0)));
  let gatherCalls = 0;
  const village: AlarmVillage = {
    id: 'no-thrash',
    physics: h.physics,
    altar: { x: 40, z: 0 },
    area: () => ({
      grid: { cell: 1, walkable: () => true },
      ground: () => 0,
      streets: [],
      sites: { guard: [], woodcutter: [], mage: [], villager: [] },
    }),
    gather: () => {
      gatherCalls++;
      return people;
    },
    gatherPending: () => true,
  };
  people.forEach((p) => battles.alarms.enrol(p, village));
  const threat: NpcEnemy = {
    physics: h.physics,
    position: new Vector3(0, 0, 3),
    radius: 0.5,
    alive: () => true,
    damage: vi.fn(),
  };
  try {
    battles.alarms.attacked(people[0]!, threat);
    const initialCalls = gatherCalls;
    for (let i = 0; i < 120; i++) {
      h.ctx.state.clock += 1 / 60;
      battles.alarms.update();
    }
    expect(gatherCalls).toBe(initialCalls);
  } finally {
    people.forEach((p) => p.dispose());
  }
});
