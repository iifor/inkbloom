import { Vector3, Group, MeshBasicMaterial } from 'three';
import { afterEach, expect, it, vi } from 'vitest';
import { combatJobForModel, type NpcJobKey } from '@/content/npc-jobs';
import { NpcFighter, npcBattles, type NpcEnemy } from '@/systems/combat/npc-combat';
import { PhysicsWorld } from '@/engine/physics/world';
import { headless } from './support/headless';
import { MonsterGroup } from '@/systems/combat/monsters';
import type { AlarmVillage } from '@/systems/combat/village-alarm';

afterEach(() => vi.restoreAllMocks());

function setup() {
  const h = headless();
  h.physics.ground = () => 0;
  h.place(200, 0, 200);
  const battles = npcBattles(h.ctx),
    people: NpcFighter[] = [];
  const person = (job: NpcJobKey, x = 0, z = 0) => {
    const p = new NpcFighter(battles, h.physics, new Vector3(x, 0, z), undefined, job);
    people.push(p);
    return p;
  };
  const enemy = (x = 0, z = 20) => {
    const e: NpcEnemy = {
      physics: h.physics,
      position: new Vector3(x, 0, z),
      radius: 0.45,
      height: 1.6,
      alive: () => true,
      damage: vi.fn(),
    };
    battles.enemies.add(e);
    return e;
  };
  const tick = (dt: number) => {
    for (const p of people) p.update(dt);
    battles.update(dt);
  };
  return { h, battles, person, enemy, tick };
}

it.each([
  ['knight', 'guard'],
  ['animated/KnightGoldenFemale', 'guard'],
  ['rpg/Warrior', 'swordsman'],
  ['rpg/Ranger', 'archer'],
  ['animated/DoctorMaleOld', 'doctor'],
  ['rpg/Cleric', 'doctor'],
  ['mage', 'mage'],
  ['barbarian', 'woodcutter'],
  ['animated/ChefHat', 'cook'],
  ['animated/WorkerFemale', 'smith'],
  ['rpg/Monk', 'skirmisher'],
  ['animated/CasualMale', 'villager'],
] as const)('assigns %s its combat job without changing daily occupation', (model, job) => {
  expect(combatJobForModel(model)).toBe(job);
});

it('shields reduce each enemy hit and swords deal higher timed melee damage', () => {
  const s = setup(),
    guard = s.person('guard'),
    civilian = s.person('villager', 10),
    sword = s.person('swordsman', 20);
  const e = s.enemy(20, 1);
  guard.damage(20, e);
  civilian.damage(20, e);
  expect(guard.maxHp - guard.hp).toBeCloseTo(8);
  expect(civilian.maxHp - civilian.hp).toBe(20);
  expect(guard.blocking).toBeGreaterThan(0);
  s.h.run(0.25, s.tick);
  expect(e.damage).not.toHaveBeenCalled();
  s.h.run(0.2, s.tick);
  expect(e.damage).toHaveBeenCalledWith(26, sword.position, sword);
});

it('fires arrows at long range and applies damage only after actual flight', () => {
  const s = setup(),
    archer = s.person('archer'),
    e = s.enemy();
  s.h.run(0.5, s.tick);
  expect(archer.swing).toBeGreaterThanOrEqual(0);
  expect(archer.position.z).toBe(0);
  expect(s.battles.projectiles.shots.size).toBe(1);
  expect(e.damage).not.toHaveBeenCalled();
  s.h.run(1, s.tick);
  expect(e.damage).toHaveBeenCalledWith(18, archer.position, archer);
  const cues = s.h.log.filter(e => e.type === 'npc:strike').map(e => e.payload as {stage: string; target: Vector3});
  expect(cues.map(c => c.stage)).toEqual(['ready', 'release', 'impact']);
  expect(cues[2]!.target.distanceTo(e.position)).toBeLessThan(1.3);
  expect(s.battles.projectiles.shots.size).toBe(0);
});

it('blocks an arrow with a wall added after release, and moving targets can evade it', () => {
  const s = setup();
  s.person('archer');
  const e = s.enemy();
  s.h.run(0.5, s.tick);
  s.h.physics.addBox('wall', { x: -3, y: 0, z: 10 }, { x: 3, y: 4, z: 11 });
  s.h.run(1, s.tick);
  expect(e.damage).not.toHaveBeenCalled();
  expect(s.battles.projectiles.shots.size).toBe(0);
  s.h.physics.removeGroup('wall');
  s.h.run(0.8, s.tick);
  expect(s.battles.projectiles.shots.size).toBeGreaterThan(0);
  e.position.x = 10;
  s.h.run(1, s.tick);
  expect(e.damage).not.toHaveBeenCalled();
});

it('does not shoot through cover or acquire targets beyond bow range', () => {
  const s = setup(),
    archer = s.person('archer');
  const e = s.enemy(0, 50);
  s.h.run(1, s.tick);
  expect(archer.target).toBeUndefined();
  e.position.z = 20;
  s.h.physics.addBox('wall', { x: -10, y: 0, z: 8 }, { x: 10, y: 5, z: 9 });
  s.h.run(2, s.tick);
  expect(s.h.count('npc:skill')).toBe(0);
  expect(e.damage).not.toHaveBeenCalled();
});

it('archers back away from melee without moving through walls', () => {
  const s = setup(),
    archer = s.person('archer');
  s.enemy(0, 3);
  s.h.run(1, s.tick);
  expect(archer.position.z).toBeLessThan(-1);
});

it('terrain intercepts arrows even when it has no raycast box', () => {
  const s = setup();
  s.person('archer');
  const e = s.enemy();
  s.h.run(0.5, s.tick);
  s.h.physics.ground = (_x, z) => (z > 9 && z < 11 ? 3 : 0);
  s.h.run(1, s.tick);
  expect(e.damage).not.toHaveBeenCalled();
  expect(s.battles.projectiles.shots.size).toBe(0);
});

it('doctors continuously heal nearby living NPCs, respecting walls, range and scene', () => {
  const s = setup();
  s.person('doctor');
  const patient = s.person('guard', 2);
  patient.hp = 30;
  const dead = s.person('villager', -2);
  dead.damage(1000);
  const far = s.person('villager', 30);
  far.hp = 30;
  const behind = s.person('villager', 0, 5);
  behind.hp = 30;
  s.h.physics.addBox('wall', { x: -3, y: 0, z: 3 }, { x: 3, y: 3, z: 4 });
  const other = new NpcFighter(s.battles, new PhysicsWorld(), new Vector3(1, 0, 0));
  other.hp = 30;
  s.h.run(2, s.tick);
  expect(patient.hp).toBeGreaterThanOrEqual(38);
  expect(patient.hp).toBeLessThanOrEqual(40);
  expect(dead.hp).toBe(0);
  expect(far.hp).toBe(30);
  expect(behind.hp).toBe(30);
  expect(other.hp).toBe(30);
  expect(s.h.count('npc:skill')).toBeGreaterThan(0);
  patient.hp = patient.maxHp - 1;
  s.h.run(1, s.tick);
  expect(patient.hp).toBe(patient.maxHp);
});

it('doctors move to wounded allies and stop when nobody needs treatment', () => {
  const s = setup(),
    doctor = s.person('doctor'),
    patient = s.person('guard', 15);
  patient.hp = 40;
  s.h.run(2, s.tick);
  expect(doctor.position.x).toBeGreaterThan(2);
  expect(doctor.busy).toBe(true);
  patient.hp = patient.maxHp;
  s.h.run(1, s.tick);
  expect(doctor.patient).toBeUndefined();
  expect(doctor.busy).toBe(false);
});

it('a defeated or disposed doctor cannot heal', () => {
  const s = setup(),
    doctor = s.person('doctor'),
    patient = s.person('guard', 2);
  patient.hp = 30;
  doctor.damage(1000);
  s.h.run(2, s.tick);
  expect(patient.hp).toBe(30);
  doctor.dispose();
  s.h.run(2, s.tick);
  expect(patient.hp).toBe(30);
});

it('mages splash nearby monsters while an axe swing cleaves several close enemies', () => {
  const s = setup(),
    mage = s.person('mage'),
    direct = s.enemy(0, 18),
    nearby = s.enemy(1.5, 18);
  s.h.run(1.6, s.tick);
  expect(direct.damage).toHaveBeenCalledWith(20, mage.position, mage);
  expect(nearby.damage).toHaveBeenCalledWith(10, mage.position, mage);
  const axe = s.person('woodcutter', 40),
    first = s.enemy(40, 1),
    second = s.enemy(41.5, 1);
  s.h.run(0.5, s.tick);
  expect(first.damage).toHaveBeenCalledWith(28, axe.position, axe);
  expect(second.damage).toHaveBeenCalledWith(14, axe.position, axe);
});

it('cooks and smiths support allies without stacking copies, and buffs expire away from them', () => {
  const s = setup(),
    ally = s.person('swordsman');
  s.person('cook', 2);
  s.person('cook', -2);
  s.person('smith', 3);
  s.person('smith', -3);
  const e = s.enemy(0, 1);
  s.h.run(0.5, s.tick);
  expect(ally.attackDamage).toBeCloseTo(31.2);
  const hp = ally.hp;
  ally.damage(20, e);
  expect(hp - ally.hp).toBeCloseTo(16);
  for (const p of [...s.battles.people]) if (p !== ally) p.dispose();
  s.h.run(1.5, s.tick);
  expect(ally.attackDamage).toBe(26);
  const after = ally.hp;
  ally.damage(20, e);
  expect(after - ally.hp).toBe(20);
});

it('clears projectiles on owner disposal and advances shots once per world frame', () => {
  const s = setup(),
    archer = s.person('archer');
  s.person('villager', 40);
  const e = s.enemy();
  s.battles.projectiles.fire(archer, e);
  const shot = [...s.battles.projectiles.shots][0]!;
  s.h.run(0.1, s.tick);
  expect(shot.position.distanceTo(new Vector3(0, 1.2, 0))).toBeCloseTo(2.4, 1);
  archer.dispose();
  expect(s.battles.projectiles.shots.size).toBe(0);
});

it('an arrow can kill a real monster with NPC attribution and no player loot', () => {
  const s = setup();
  s.person('archer');
  const defeated = vi.fn();
  const group = new MonsterGroup(s.h.ctx, s.h.physics, new Group(), new MeshBasicMaterial());
  group.spawn(0, new Vector3(0, 0, 20), { tag: 'archery', onDefeat: defeated });
  s.h.run(8, s.tick);
  expect(defeated).toHaveBeenCalledExactlyOnceWith(true, expect.any(Vector3));
  expect(group.living()).toHaveLength(0);
  expect(s.h.count('monster:died')).toBe(0);
  group.dispose();
});

it('a doctor assigned to report prioritizes the altar over nearby wounded NPCs', () => {
  vi.spyOn(Math, 'random').mockReturnValue(0);
  const s = setup(),
    victim = s.person('guard', 80),
    doctor = s.person('doctor', 84, 4),
    patient = s.person('villager', 86, 4);
  const enemy = s.enemy(81, 0);
  patient.hp = 30;
  const village: AlarmVillage = {
    id: 'jobs',
    physics: s.h.physics,
    altar: { x: 0, z: 0 },
    area: () => ({
      grid: { cell: 1, walkable: (x, z) => Math.abs(x) < 300 && Math.abs(z) < 300 },
      ground: () => 0,
      streets: [],
      sites: { guard: [], mage: [], woodcutter: [], villager: [] },
    }),
    gather: () => [victim, doctor, patient],
  };
  for (const person of [victim, doctor, patient]) s.battles.alarms.enrol(person, village);
  victim.facing = Math.PI / 2;
  victim.damage(1, enemy);
  expect(doctor.alarmRole).toBe('report');
  s.h.run(3, s.tick);
  expect(doctor.position.x).toBeLessThan(75);
  expect(patient.hp).toBe(30);
  expect(doctor.healing).toBe(0);
});
