import { Group, MeshBasicMaterial, Vector3 } from 'three';
import { expect, it, vi } from 'vitest';
import { ENEMIES, enemyIndex } from '@/content/enemies';
import { TUNING } from '@/content/tuning';
import type { NpcJobKey } from '@/content/npc-jobs';
import { MonsterGroup } from '@/systems/combat/monsters';
import { NpcFighter, npcBattles, type NpcEnemy } from '@/systems/combat/npc-combat';
import type { AlarmVillage } from '@/systems/combat/village-alarm';
import { headless } from './support/headless';

function setup() {
  const h = headless();
  h.physics.ground = () => 5;
  h.place(500, 5, 500);
  const battles = npcBattles(h.ctx);
  const people: NpcFighter[] = [];
  const village: AlarmVillage = {
    id: 'v', physics: h.physics, altar: null, contains: () => true, outsideDistance: () => -1,
    gather: () => [...people],
    area: () => ({ ground: () => 5, streets: [], sites: { guard: [], woodcutter: [], mage: [], villager: [] },
      grid: { cell: 1, walkable: () => true } }),
  };
  const person = (job: NpcJobKey, x = 0, z = 0, resident = false) => {
    const p = new NpcFighter(battles, h.physics, new Vector3(x, 5, z), undefined, job);
    people.push(p);
    if (resident) battles.alarms.enrol(p, village);
    return p;
  };
  const enemy = (x: number, z: number, more: Partial<NpcEnemy> = {}) => {
    const e: NpcEnemy = { physics: h.physics, position: new Vector3(x, 5, z), radius: 0.5,
      alive: () => true, damage: vi.fn(), ...more };
    battles.enemies.add(e);
    return e;
  };
  const group = new MonsterGroup(h.ctx, h.physics, new Group(), new MeshBasicMaterial());
  const tick = (dt: number) => {
    for (const p of people) p.update(dt);
    group.update(dt);
  };
  return { h, battles, person, enemy, group, tick };
}

it('a badly hurt villager runs, waits out the danger, recovers and then stops fleeing', () => {
  const s = setup();
  const p = s.person('villager');
  const foe = s.enemy(0, 2);
  p.damage(35, foe);
  s.h.run(2, s.tick);
  expect(p.fleeing).toBe(true);
  expect(p.running).toBe(true);
  expect(p.position.z).toBeLessThan(-6);
  expect(foe.damage).not.toHaveBeenCalled();
  s.battles.enemies.delete(foe);
  s.h.run(12, s.tick);
  expect(p.fleeing).toBe(false);
  expect(p.busy).toBe(false);
});

it('fighters hold on longer than civilians', () => {
  const s = setup();
  const guard = s.person('swordsman'), cook = s.person('cook', 40);
  const a = s.enemy(0, 2), b = s.enemy(40, 2);
  guard.damage(guard.maxHp * 0.6, a);
  cook.damage(cook.maxHp * 0.6, b);
  s.h.run(0.2, s.tick);
  expect(guard.fleeing).toBe(false);
  expect(cook.fleeing).toBe(true);
  guard.damage(guard.maxHp * 0.2, a);
  s.h.run(0.2, s.tick);
  expect(guard.fleeing).toBe(true);
});

it('hides in a house it can reach first, never one behind the enemy, and heals inside', () => {
  const s = setup();
  const p = s.person('villager');
  const foe = s.enemy(0, 4);
  s.battles.addShelter(s.h.physics, new Vector3(0, 5, 6), new Vector3(0, 5, 8));
  s.battles.addShelter(s.h.physics, new Vector3(0, 5, -8), new Vector3(0, 5, -10));
  p.damage(40, foe);
  s.h.run(4, s.tick);
  expect(p.sheltered).toBe(true);
  expect(p.position.z).toBe(-10);
  s.h.run(4, s.tick);
  expect(p.hp).toBeGreaterThan(p.maxHp * 0.6);
});

it('turns to fight when there is nowhere left to run', () => {
  const s = setup();
  const p = s.person('villager');
  const foe = s.enemy(0, 1.5);
  for (const [i, [x, z]] of [[0, -0.6], [-0.6, 0], [0.6, 0]].entries())
    s.h.physics.addBox('wall' + i, { x: x! - (z ? 2 : 0.1), y: 5, z: z! - (z ? 0.1 : 2) },
      { x: x! + (z ? 2 : 0.1), y: 8, z: z! + (z ? 0.1 : 2) });
  p.damage(40, foe);
  s.h.run(4, s.tick);
  expect(foe.damage).toHaveBeenCalled();
  expect(p.position.z).toBeLessThan(1);
});

it('a healthy villager runs after one blow from a giant', () => {
  const s = setup();
  const p = s.person('villager');
  const foe = s.enemy(0, 3, { elite: true });
  p.damage(ENEMIES[enemyIndex('giant')]!.attack.damage, foe);
  s.h.run(0.2, s.tick);
  expect(p.fleeing).toBe(true);
});

it('one villager backs off from an elite, while three stand together against it', () => {
  const s = setup();
  const lone = s.person('villager');
  const lead = s.person('villager', 100);
  for (const x of [98, 102]) s.person('villager', x);
  s.enemy(0, 3, { elite: true });
  const second = s.enemy(100, 3, { elite: true });
  s.h.run(1.5, s.tick);
  expect(lone.position.z).toBeLessThan(-2);
  expect(lead.position.z).toBeGreaterThan(0);
  expect(second.damage).toHaveBeenCalled();
});

it('an alarm sends nearby fighters before civilians, and replaces a defender who flees', () => {
  vi.spyOn(Math, 'random').mockReturnValue(0);
  const s = setup();
  const caller = s.person('villager', 0, 0, true);
  const civilians = [4, 5, 6, 7].map(x => s.person('villager', x, 0, true));
  const guards = [20, 22].map(x => s.person('guard', x, 0, true));
  const foe = s.enemy(0, 3);
  caller.damage(1, foe);
  expect(guards.every(p => p.alarmRole === 'help')).toBe(true);
  expect(civilians.every(p => !p.alarmRole)).toBe(true);
  guards[0]!.hp = 5;
  guards[0]!.position.set(3, 5, 0);
  s.h.run(0.5, s.tick);
  expect(guards[0]!.fleeing).toBe(true);
  expect(guards[0]!.alarmRole).toBeUndefined();
  expect(civilians.filter(p => p.alarmRole)).toHaveLength(1);
  vi.restoreAllMocks();
});

it('keeps its eyes on the enemy while falling back, instead of turning to and fro', () => {
  const s = setup();
  const p = s.person('villager', 0, 0, true);
  s.enemy(0, 4, { elite: true });
  let turns = 0, last = p.facing;
  s.h.run(5, dt => {
    s.tick(dt);
    if (p.approachHeading !== undefined) p.facing = p.approachHeading;
    if (Math.cos(p.facing - last) < 0) turns++;
    last = p.facing;
  });
  expect(p.position.z).toBeLessThan(-3);
  expect(turns).toBeLessThan(4);
});

it('calls a recovered defender back while the enemy is still there', () => {
  const s = setup();
  const p = s.person('guard', 0, 0, true);
  const foe = s.enemy(0, 3);
  p.damage(1, foe);
  p.hp = 5;
  s.h.run(0.2, s.tick);
  expect(p.fleeing).toBe(true);
  p.hp = p.maxHp;
  s.h.run(0.2, s.tick);
  expect(p.fleeing).toBe(false);
  expect(p.alarmRole).toBe('help');
});

it.each([['archer', 20], ['mage', 20]] as const)('a resident %s shoots from range', (job, range) => {
  const s = setup();
  const p = s.person(job, 0, 0, true);
  const foe = s.enemy(0, range);
  s.h.run(4, s.tick);
  expect(foe.damage).toHaveBeenCalled();
  expect(p.position.distanceTo(foe.position)).toBeGreaterThan(range - 1);
});

it.each([60, 100])('a monster sniped from %s m closes in and strikes back', range => {
  const s = setup();
  s.h.place(0, 5, 0);
  s.group.spawn(enemyIndex('giant'), new Vector3(0, 5, range), { tag: '0,0' });
  const at = s.group.living()[0]!;
  let next = 0;
  s.h.run(60, dt => {
    if (s.h.ctx.state.clock >= next) {
      next += 5;
      s.group.inSphere(at, 1)[0]?.damage(5, new Vector3());
    }
    s.group.update(dt);
  });
  expect(s.h.count('player:hurt')).toBeGreaterThan(0);
  s.group.dispose();
});

it('gives up beyond its extended leash, walks home and recovers', () => {
  const s = setup();
  s.h.place(0, 5, 0);
  s.group.spawn(enemyIndex('giant'), new Vector3(0, 5, 100), { tag: '0,0' });
  const at = s.group.living()[0]!;
  s.group.inSphere(at, 1)[0]!.damage(100, new Vector3());
  s.h.run(10, dt => s.group.update(dt));
  expect(at.z).toBeLessThan(85);
  s.h.place(0, 5, -400);
  s.h.run(60, dt => s.group.update(dt));
  expect(Math.abs(at.z - 100)).toBeLessThan(12);
  expect(s.group['monsters'][0]!.hp).toBe(ENEMIES[enemyIndex('giant')]!.hp);
  s.group.dispose();
});

it('goes for the archer shooting it, not a distant human player', () => {
  const s = setup();
  s.h.place(0, 5, -15);
  const archer = s.person('archer', 20, 30);
  s.group.spawn(enemyIndex('blot'), new Vector3(0, 5, 10), { tag: '0,0' });
  const foe = [...s.battles.enemies][0]!;
  foe.damage(5, archer.position, archer);
  s.h.run(1, dt => s.group.update(dt));
  expect(foe.attacking).toBe(archer);
  s.group.dispose();
});

it('a monster goes for the player hitting it rather than a bystander standing a little closer', () => {
  const s = setup();
  s.h.place(0, 5, 0);
  const bystander = s.person('villager', 0, 12);
  s.group.spawn(enemyIndex('blot'), new Vector3(0, 5, 6.5), { tag: '0,0' });
  const at = s.group.living()[0]!;
  let n = 0;
  s.h.run(4, dt => {
    if (n++ % 30 === 0) s.group.inSphere(at, 1)[0]?.damage(1, new Vector3());
    s.group.update(dt);
    bystander.hp = bystander.maxHp;
  });
  expect([...s.battles.enemies][0]!.attacking).toBeUndefined();
  expect(s.h.count('player:hurt')).toBeGreaterThan(0);
  s.group.dispose();
});

it('a monster turns on the villager hurting it most when the player only stands by', () => {
  const s = setup();
  s.h.place(0, 5, 0);
  const fighter = s.person('swordsman', 0, 10);
  s.group.spawn(enemyIndex('blot'), new Vector3(0, 5, 7), { tag: '0,0' });
  const foe = [...s.battles.enemies][0]!;
  foe.damage(20, fighter.position, fighter);
  s.h.run(0.5, dt => s.group.update(dt));
  expect(foe.attacking).toBe(fighter);
  s.group.dispose();
});

function sentry(s: ReturnType<typeof setup>) {
  const guard = s.person('guard');
  guard.defends = p => Math.hypot(p.x, p.z) <= 11;
  guard.sallies = p => Math.hypot(p.x, p.z) <= 32;
  return guard;
}

it('a sentry shot at from beyond its post goes out after the shooter, then returns to guarding', () => {
  const s = setup();
  const guard = sentry(s);
  const foe = s.enemy(0, 16);
  guard.damage(10, foe);
  s.h.run(6, s.tick);
  expect(foe.damage).toHaveBeenCalled();
  s.h.run(12, s.tick);
  expect(guard.target).toBeUndefined();
  expect(guard.busy).toBe(false);
});

it('a sentry does not chase a shooter far from its post', () => {
  const s = setup();
  const guard = sentry(s);
  const foe = s.enemy(0, 40);
  guard.damage(10, foe);
  s.h.run(4, s.tick);
  expect(Math.hypot(guard.position.x, guard.position.z)).toBeLessThan(1);
});

it('during an alarm, residents not called up hide or keep away, fighters stand ready, and all resume afterwards', () => {
  vi.spyOn(Math, 'random').mockReturnValue(0);
  const s = setup();
  const caller = s.person('guard', 0, 0, true);
  const helpers = [2, 3, 4, 5].map(x => s.person('guard', x, 0, true));
  const cook = s.person('cook', -12, 0, true);
  const archer = s.person('archer', -14, 2, true);
  let alive = true;
  const foe = s.enemy(0, 3, { alive: () => alive });
  caller.damage(1, foe);
  expect(helpers.some(p => p.alarmRole)).toBe(true);
  expect(cook.alarmRole).toBeUndefined();
  expect(archer.alarmRole).toBeUndefined();
  const cookStart = cook.position.distanceTo(foe.position);
  const archerStart = archer.position.clone();
  s.h.run(2, s.tick);
  expect(cook.busy).toBe(true);
  expect(cook.position.distanceTo(foe.position)).toBeGreaterThan(cookStart + 4);
  expect(archer.alert).toBe(foe);
  expect(archer.position.distanceTo(archerStart)).toBeLessThan(0.1);
  alive = false;
  s.h.run(1, s.tick);
  expect(cook.busy).toBe(false);
  expect(archer.busy).toBe(false);
  vi.restoreAllMocks();
});

it('a resident left out of the defence still fights back when the enemy turns on them', () => {
  vi.spyOn(Math, 'random').mockReturnValue(0);
  const s = setup();
  const caller = s.person('guard', 0, 0, true);
  for (const x of [2, 3, 4, 5]) s.person('guard', x, 0, true);
  const left = s.person('swordsman', -6, 0, true);
  const foe = s.enemy(-6, 1.2, { attacking: undefined });
  caller.damage(1, foe);
  expect(left.alarmRole).toBeUndefined();
  Object.defineProperty(foe, 'attacking', { get: () => left });
  s.h.run(2, s.tick);
  expect(foe.damage).toHaveBeenCalled();
  vi.restoreAllMocks();
});

it('residents spot an enemy further off by day than at night', () => {
  const s = setup();
  const p = s.person('villager', 0, 0, true);
  const foe = s.enemy(0, 15);
  const day = TUNING.day;
  const at = (hour: number) => {
    s.h.ctx.state.calendarOffset = ((hour - day.startHour + 24) % 24) / 24 * day.length;
    s.h.ctx.state.clock += 0.01;
  };
  at(12);
  expect(s.battles.alarms.canNotice(p, foe)).toBe(true);
  at(0);
  expect(s.battles.alarms.canNotice(p, foe)).toBe(false);
  foe.position.z = 9;
  expect(s.battles.alarms.canNotice(p, foe)).toBe(true);
});
