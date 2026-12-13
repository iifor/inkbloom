import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { runInNewContext } from 'node:vm';
import { defaultLook } from '@/content/characters';
import { contactPhase } from '@/content/attack-motion';
import { LEVEL_XP } from '@/content/progression';
import { Group, MeshBasicMaterial, Vector3 } from 'three';
import { ENEMIES, enemyIndex } from '@/content/enemies';
import { TUNING } from '@/content/tuning';
import { PLAYER_MODEL_ROSTER } from '@/content/player-model-roster';
import { ROLE_ATTACKS, roleMove, type ModelKey, type MoveVariant } from '@/content/role-combat';
import { CombatSystem } from '@/systems/combat/combat';
import { MonsterGroup } from '@/systems/combat/monsters';
import { InfectionSystem } from '@/systems/combat/infection';
import { inkFighter } from '@/systems/combat/npc-combat';
import { RoleAttackTool } from '@/systems/tools/role-attack';
import { factionCombatScale, inInkTurf } from '@/world/faction-combat';
import { WorldHost } from '@/world/net/host';
import { DASHING, GROUNDED, type Motion } from '@/world/net/protocol';
import { newSlice } from '@/world/net/slices';
import { createWorldState, newTide } from '@/world/state';
import { headless } from './support/headless';

const scene = { kind: 'wild' } as const;
const site = { scene, x: 0, y: 0, z: 0 };
const roster = PLAYER_MODEL_ROSTER;
type Human = typeof roster.human[number];
type Ink = typeof roster.ink[number];

function duel(human: Human, ink: Ink, level: number, stacks: number) {
  const humanSlice = newSlice(), inkSlice = newSlice();
  humanSlice.observing = inkSlice.observing = false;
  humanSlice.growth.xp = LEVEL_XP[level - 1]!;
  if (level > 1) humanSlice.growth.attrs = { health: 2, weapon: 2, armor: 2, skill: 0 };
  inkSlice.infectedAt = { ...site, infections: stacks, kills: stacks };
  const look = defaultLook(human.look);
  const host = new WorldHost(createWorldState('duel', 7), new Map([
    ['duel-human', { name: 'human', look, slice: humanSlice, seen: 0 }],
    ['duel-ink', { name: 'ink', look, slice: inkSlice, seen: 0 }],
  ]));
  const humanPeer = host.join('duel-human', 'human', look), inkPeer = host.join('duel-ink', 'ink', defaultLook(roster.human.find(h => h.ink === ink.key)!.look));
  if (!humanPeer.ok || !inkPeer.ok) throw Error('duel peers could not join');
  const humanId = humanPeer.id, inkId = inkPeer.id;
  const a = headless(), b = headless();
  a.ctx.state.growth = structuredClone(humanSlice.growth);
  b.ctx.state.infectedAt = { ...inkSlice.infectedAt };
  const humanHp = new CombatSystem(a.ctx, undefined, () => human.look);
  const inkHp = new CombatSystem(b.ctx, () => ink.key);
  const motion = (distance: number, extra?: Partial<Motion>) => {
    host.move(humanId, { p: [0, 0, 0], v: [0, 0, 0], yaw: 0, pitch: 0, f: GROUNDED, ...extra }, scene, null);
    host.move(inkId, { p: [0, 0, -distance], v: [0, 0, 0], inkModel: ink.key, yaw: Math.PI, pitch: 0, f: GROUNDED }, scene, null);
  };
  function hit(asInk: boolean, variant?: MoveVariant) {
    const attacker = asInk ? inkId : humanId, defender = asInk ? humanId : inkId;
    const blow = host.roleHit(attacker, defender, asInk, variant)[0]?.m;
    if (blow?.t !== 'inkBlow') return false;
    const victim = asInk ? humanHp : inkHp;
    const max = victim.maxHp;
    const lost = victim.damagePlayer(blow.damage, undefined, { duelMaxHp: blow.duelMaxHp, inkMonster: asInk });
    expect(host.inkReceipt(defender, blow.serial, lost / max * blow.duelMaxHp, 0, victim.hp / victim.maxHp)).not.toHaveLength(0);
    return true;
  }
  return { host, motion, hit, humanHp, inkHp };
}

// Each side sprints until its selected move reaches the opponent, then stands and attacks.
// Bows draw for 0.30 s per shot. No strafing, knockback, misses or external support.
function timing(key: ModelKey, gap: number) {
  const interval = ROLE_ATTACKS[key].interval;
  const draw = key === 'rpg/Ranger' ? 0.30 : 0;
  const other = roleMove(key, 'alternate');
  const variant = gap > ROLE_ATTACKS[key].range && other && other.range > ROLE_ATTACKS[key].range ? 'alternate' as const : undefined;
  return { first: interval * contactPhase(key, variant) + draw, period: interval + draw, variant,
    reach: roleMove(key, variant)!.range };
}

function trade(human: Human, ink: Ink, level: number, stacks: number, gap = 1.5) {
  const pair = duel(human, ink, level, stacks);
  const a = timing(human.key, gap), b = timing(ink.key, gap);
  const humanSpeed = TUNING.player.sprintSpeed;
  const inkSpeed = TUNING.player.inkSprintSpeed;
  const firstRange = Math.min(gap, Math.max(a.reach, b.reach));
  const approach = (gap - firstRange) / (humanSpeed + inkSpeed);
  const humanStops = approach + Math.max(0, firstRange - a.reach) / humanSpeed;
  const inkStops = approach + Math.max(0, firstRange - b.reach) / inkSpeed;
  let humanAt = humanStops + a.first, inkAt = inkStops + b.first, now = 0;
  while (pair.humanHp.alive && pair.inkHp.alive && now < 30) {
    const next = Math.min(humanAt, inkAt);
    pair.host.tick(next - now + 1e-8);
    const distance = gap - humanSpeed * Math.min(next, humanStops) - inkSpeed * Math.min(next, inkStops);
    pair.motion(distance - 1e-8);
    if (humanAt <= next + 1e-8) {
      expect(pair.hit(false, a.variant)).toBe(true);
      humanAt += a.period;
    }
    if (inkAt <= next + 1e-8) {
      expect(pair.hit(true, b.variant)).toBe(true);
      inkAt += b.period;
    }
    now = next;
  }
  expect(pair.humanHp.alive && pair.inkHp.alive).toBe(false);
  return pair.humanHp.alive ? 'human' : pair.inkHp.alive ? 'ink' : 'tie';
}

describe('outdoor faction combat', () => {
  it('uses level and net infection thresholds even after death or extreme PvE growth', () => {
    const { growth } = newSlice();
    expect(LEVEL_XP.map(xp => factionCombatScale({ ...growth, xp }, null)))
      .toEqual([1, 1, 1.05, 1.05, 1.05, 1.10, 1.10, 1.10, 1.10, 1.10]);
    for (const [infections, lostStacks, scale] of [[0,0,1], [3,1,1], [5,2,1.05], [6,1,1.05], [6,0,1.10], [200,0,1.10]] as const)
      expect(factionCombatScale(growth, { ...site, kills: 100, infections, lostStacks })).toBe(scale);
  });

  it('detects Xuanmo home turf in fallen towns, wild ink areas, and active occupations', () => {
    const state = createWorldState('turf', 7);
    expect(inInkTurf(state, undefined, scene, { x: 0, z: 0 })).toBe(false);
    state.inkAreas.set('wild:0:0', site);
    expect(inInkTurf(state, undefined, scene, { x: 10, z: 0 })).toBe(true);
    expect(inInkTurf(state, undefined, scene, { x: 100, z: 0 })).toBe(false);
    const cityBase = {
      fingerprint: null, states: new Uint8Array(), stainFingerprint: null, stains: new Uint8Array(),
      completed: false, restoredAt: null, monsterFingerprint: null, defeated: new Uint8Array(),
      coloredOnce: new Uint8Array(), stockFrom: [], tide: newTide(),
    };
    state.cities.set('c0_0', { ...cityBase, peaceful: false });
    expect(inInkTurf(state, undefined, { kind: 'city', id: 'c0_0' }, { x: 0, z: 0 })).toBe(true);
    state.cities.set('c1_0', { ...cityBase, peaceful: true });
    expect(inInkTurf(state, undefined, { kind: 'city', id: 'c1_0' }, { x: 0, z: 0 })).toBe(false);
  });

  it('preserves the outcome of all four base matchups at matched tiers and limits a growth lead', () => {
    const totals: Record<string, number[]> = {};
    let baseline: string[] = [];
    for (const [level, stacks] of [[1, 0], [3, 3], [6, 6], [5, 6], [10, 80]] as const) {
      const outcomes = roster.human.flatMap(human => roster.ink.map(ink => trade(human, ink, level, stacks)));
      totals[level + '/' + stacks] = ['human', 'ink', 'tie'].map(who => outcomes.filter(result => result === who).length);
      if (level === 1) baseline = outcomes;
      if (level !== 5) expect(outcomes).toEqual(baseline);
    }
    console.info('four native matchups [Minglan, Xuanmo, draw]', totals);
    expect(totals['5/6']!.slice(0, 2).every(n => n > 0)).toBe(true);
  });

  it('keeps prior wounds and bypasses PvE armour and a pre-cast shield only for player hits', () => {
    const pair = duel(roster.human[0], roster.ink[0], 7, 50);
    const { humanHp, inkHp } = pair;
    pair.motion(1.5);
    humanHp.hp = humanHp.maxHp * 0.75;
    humanHp.shield(40, 4);
    expect(pair.hit(true)).toBe(true);
    expect(humanHp.hp / humanHp.maxHp).toBeCloseTo(0.75 - 27 / 100, 8);
    expect(humanHp.shieldLeft).toBe(40);
    expect(humanHp.damagePlayer(10)).toBe(0);
    expect(humanHp.shieldLeft).toBeCloseTo(40 - 10 * 152 / 164);
    expect(inkHp.maxHp).toBe(605);
    expect(inkHp.damagePlayer(35)).toBeCloseTo(10);
    expect(pair.hit(false)).toBe(true);
    expect(inkHp.hp / inkHp.maxHp).toBeCloseTo(595 / 605 - 25 / 105, 8);
  });

  it('trades all four matchups from near, medium and long starts on open ground', () => {
    for (const [level, stacks] of [[1, 0], [3, 3], [6, 6]] as const) {
      for (const gap of [2, 12, 26]) {
        const outcomes = roster.human.flatMap(h => roster.ink.map(i => trade(h, i, level, stacks, gap)));
        const tally = ['human', 'ink', 'tie'].map(who => outcomes.filter(result => result === who).length);
        expect(tally[0]).toBeGreaterThan(0);
        expect(tally[1]).toBeGreaterThan(0);
        console.info('open approach [level, stacks, distance, Minglan, Xuanmo, draw]', [level, stacks, gap, ...tally]);
      }
    }
  });

  it('accepts only native hits with empty hands outside a weapon dash', () => {
    const pair = duel(roster.human[1], roster.ink[0], 1, 0);
    pair.motion(15, { h: 'rifle' });
    expect(pair.hit(false)).toBe(false);
    pair.motion(15, { f: GROUNDED | DASHING });
    expect(pair.hit(false)).toBe(false);
    pair.motion(15);
    expect(pair.hit(false)).toBe(true);
  });

  it('uses full world growth for a guard attacking a monster and an ink warrior attacking a resident', () => {
    const h = headless();
    h.ctx.state.growth.xp = LEVEL_XP[9];
    h.ctx.state.growth.attrs.weapon = 10;
    const monsters = new MonsterGroup(h.ctx, h.physics, new Group(), new MeshBasicMaterial());
    monsters.spawn(enemyIndex('giant'), new Vector3(0, 0, -1.5), { tag: 'village' });
    const guard = new RoleAttackTool(h.ctx, () => 'knight');
    h.held.add('use');
    guard.update();
    guard.tick(0.6);
    guard.update();
    const hit = h.log.find(e => e.type === 'monster:hit');
    expect(hit?.payload).toMatchObject({ amount: expect.closeTo(24 * 1.77) });
    guard.dispose();
    monsters.dispose();

    const b = headless();
    b.ctx.state.infectedAt = { ...site, infections: 5, kills: 5 };
    const npc = inkFighter(b.ctx, b.physics, new Vector3(0, 0, -1.5), 'resident:duel-test', 'villager');
    const warrior = new InfectionSystem(b.ctx, undefined, false, () => 'rpg/Warrior');
    b.held.add('use');
    b.run(0.7, dt => warrior.update(dt));
    expect(npc.maxHp - npc.hp).toBe(50);
    warrior.dispose();
    npc.dispose();
  });

  it('restores saved characters and applies the same caps in the rules embedded by Go', () => {
    const pair = duel(roster.human[1], roster.ink[0], 10, 80);
    const bundle = readFileSync(new URL('../internal/multiplayer/rules.js', import.meta.url), 'utf8');
    const rules = runInNewContext(bundle + '\nRules') as typeof import('../internal/multiplayer/rules');
    rules.init('duel', 7, 2, pair.host.save());
    const profile = JSON.stringify({ name: 'duel', look: defaultLook('zhutang') });
    const a = JSON.parse(rules.join('duel-human', profile, '')).id;
    const b = JSON.parse(rules.join('duel-ink', JSON.stringify({ name: 'duel', look: defaultLook('yanzhou') }), '')).id;
    const motion = { t: 'move', scene, town: null, v: [0,0,0], pitch: 0, f: GROUNDED };
    rules.command(a, JSON.stringify({ ...motion, p: [0,0,0], yaw: 0 }));
    rules.command(b, JSON.stringify({ ...motion, p: [0,0,-2], yaw: Math.PI, inkModel: 'yongchao' }));
    const attack = (id: number, command: object) => JSON.parse(rules.command(id, JSON.stringify(command)))[0].message;
    expect(attack(b, { t: 'inkTouch', target: a, cure: false })).toMatchObject({ damage: 27 * 1.1, duelMaxHp: 90 * 1.1 });
    expect(attack(a, { t: 'roleHit', target: b })).toMatchObject({ damage: 20 * 1.1, duelMaxHp: 105 * 1.1 });
  });
});
