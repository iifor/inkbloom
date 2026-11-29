import { Vector3, Group, MeshBasicMaterial } from 'three';
import { afterEach, expect, it, vi } from 'vitest';
import { TUNING } from '@/content/tuning';
import { NpcFighter, npcBattles, type NpcEnemy } from '@/systems/combat/npc-combat';
import type { AlarmVillage } from '@/systems/combat/village-alarm';
import { MonsterGroup } from '@/systems/combat/monsters';
import { enemyIndex } from '@/content/enemies';
import { headless } from './support/headless';

afterEach(() => vi.restoreAllMocks());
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
  people.forEach((p) => battles.alarms.enrol(p, village));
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

it('still summons defenders for a new wave during the shout cooldown', () => {
  const s = setup();
  s.people[0]!.damage(1, s.enemy);
  s.end();
  s.h.run(0.1, s.tick);
  expect(s.people.every((p) => !p.alarmRole)).toBe(true);
  const next = { ...s.enemy, alive: () => true };
  s.battles.enemies.add(next);
  s.people[0]!.damage(1, next);
  expect(s.h.count('npc:alarm')).toBe(1);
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
