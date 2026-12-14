import { readFileSync } from 'node:fs';
import { runInNewContext } from 'node:vm';
import { WorldHost } from '@/world/net/host';
import { GROUNDED } from '@/world/net/protocol';
import { newSlice } from '@/world/net/slices';
import { createWorldState } from '@/world/state';
import { expect, it, vi } from 'vitest';
import { defaultLook } from '@/content/characters';
import { HERO_CLASSES, PLAYER_MODEL_ROSTER, heroClass, heroCombatKey, type HeroClass } from '@/content/player-model-roster';
import { chargeSeconds, heroProfession, humanAttack, roleMove, type MoveVariant } from '@/content/role-combat';
import { RoleAttackTool } from '@/systems/tools/role-attack';
import { windups } from '@/systems/tools/role-trigger';
import { CombatSystem } from '@/systems/combat/combat';
import { loadProfile, saveProfile, validLook } from '@/world/profile';
import { MemoryKeyValue } from '@/world/store';
import { headless } from './support/headless';

const loadouts = HERO_CLASSES.flatMap(profession => PLAYER_MODEL_ROSTER.human.map(hero => ({ hero, profession })));
it.each(loadouts)('keeps $hero.name and ink form when loading $profession', ({ hero, profession }) => {
  const kv = new MemoryKeyValue();
  const look = { ...defaultLook(hero.look), profession, boots: 7 };
  saveProfile(kv, { name: hero.name, look });
  const profile = loadProfile(kv)!;
  expect(profile.look).toEqual(look);
  expect(profile.inkModel).toBe(hero.ink);
  const key = heroCombatKey(profile.look);
  expect(humanAttack(profile.look)).toEqual(roleMove(key));
  expect(heroProfession(key)?.weapon).toBe({ swordsman: '长剑', assassin: '双刃', archer: '长弓', mage: '法杖' }[profession]);
  expect(new Set([roleMove(key)?.name, roleMove(key, 'follow')?.name, roleMove(key, 'heavy')?.name]).size).toBe(3);
});

it('inherits the original hero role for old saves and discards unrecognised professions', () => {
  for (const hero of PLAYER_MODEL_ROSTER.human) {
    for (const profession of [undefined, 'constructor', 'knight', 0, false]) {
      const look = validLook({ ...defaultLook(hero.look), profession })!;
      expect(look.profession).toBeUndefined();
      expect(heroCombatKey(look)).toBe(hero.key);
      expect(heroClass(look)).toBe(hero.look === 'yanzhou' ? 'swordsman' : 'mage');
    }
  }
});

function player(profession: HeroClass) {
  const h = headless();
  const look = { ...defaultLook('zhutang'), profession };
  const tool = new RoleAttackTool(h.ctx, () => look);
  const strike = vi.spyOn(h.combat, 'strike'), shoot = vi.spyOn(h.combat, 'shoot');
  const run = (seconds: number) => h.run(seconds, dt => { tool.tick(dt); tool.update(dt); }, 0.01);
  const variants = () => h.log.filter(e => e.type === 'player:attack').map(e => (e.payload as { variant?: MoveVariant }).variant);
  const key = heroCombatKey(look), main = roleMove(key)!;
  return { h, look, tool, strike, shoot, run, variants, key, main };
}

it.each(HERO_CLASSES)('%s alternates only while held, with a single contact per stroke', job => {
  const { h, run, strike, shoot, variants, main, key } = player(job);
  h.held.add('use');
  run(main.interval * 2.1);
  h.held.clear();
  run(main.interval * 1.4);
  expect(variants()).toEqual([undefined, 'follow', undefined]);
  const damage = [main.damage, roleMove(key, 'follow')!.damage, main.damage];
  if (main.kind === 'melee') {
    expect(shoot).not.toHaveBeenCalled();
    expect(strike.mock.calls.map(c => c[4])).toEqual(damage);
    expect(strike.mock.calls.map(c => c[5]?.knock)).toEqual(job === 'swordsman' ? [1.5, 10, 1.5] : [0.75, 0.75, 0.75]);
  } else {
    expect(strike).not.toHaveBeenCalled();
    expect(shoot.mock.calls.map(c => c[3])).toEqual(damage);
    expect(shoot.mock.calls.map(c => c[4]?.field?.radius)).toEqual([undefined, job === 'mage' ? 1.7 : undefined, undefined]);
  }
});

it.each(HERO_CLASSES)('%s has a cancellable charge and a distinct heavy effect', job => {
  const { h, run, strike, shoot, variants, main, key } = player(job);
  h.held.add('alt'); run(0.2); h.held.clear(); run(0.1);
  expect(variants()).toEqual([]);
  h.held.add('alt'); run(chargeSeconds(main.kind) + 0.03);
  expect(variants()).toEqual([]);
  h.held.clear(); run(main.interval + 0.1);
  expect(variants()).toEqual(['heavy']);
  expect(h.combat.shieldLeft).toBe(job === 'swordsman' ? 16 : 0);
  const power = roleMove(key, 'heavy')!.damage;
  if (main.kind === 'melee') {
    expect(strike).toHaveBeenCalledTimes(1);
    expect(strike.mock.calls[0]![4]).toBeCloseTo(power);
    expect(strike.mock.calls[0]![3]).toBe(job === 'assassin' ? 0.56 : 1.42);
    if (job === 'assassin') expect(power).toBe(42);
  } else {
    expect(shoot).toHaveBeenCalledTimes(1);
    expect(shoot.mock.calls[0]![3]).toBeCloseTo(power);
    expect(shoot.mock.calls[0]![4]?.field?.radius).toBe(job === 'archer' ? 1.6 : 3.2);
  }
});

it('buffers a second tap during recovery just once, with no follow on a single tap', () => {
  const { h, run, variants } = player('swordsman');
  const tap = () => { h.held.add('use'); run(0.06); h.held.clear(); run(0.05); };
  tap(); run(2);
  expect(variants()).toEqual([undefined]);
  tap(); tap(); tap(); run(2.3);
  expect(variants()).toEqual([undefined, undefined, 'follow']);
});

it('drops queued contacts and winding up on tool or profession change', () => {
  const { h, run, look, strike, shoot, tool } = player('assassin');
  h.held.add('use'); run(0.04); h.held.clear(); run(0.03);
  h.held.add('use'); run(0.03); h.held.clear(); tool.onUnequip(); run(1.5);
  expect(strike).not.toHaveBeenCalled();
  h.held.add('alt'); run(0.8);
  expect(windups.has(h.ctx)).toBe(true);
  look.profession = 'mage';
  h.held.clear(); run(1.4);
  expect(windups.has(h.ctx)).toBe(false);
  expect(shoot).not.toHaveBeenCalled();
  expect(strike).not.toHaveBeenCalled();
});

it('preserves the health fraction instead of healing when the player changes profession', () => {
  const { h, look } = player('swordsman');
  const combat = new CombatSystem(h.ctx, undefined, () => look);
  combat.hp = combat.maxHp * 0.6;
  for (const job of HERO_CLASSES) {
    look.profession = job;
    combat.update(0);
    expect(combat.maxHp).toBe(humanAttack(look)!.hp);
    expect(combat.hp / combat.maxHp).toBeCloseTo(0.6);
  }
});

it('preserves profession reach, damage and the earned follow in the embedded multiplayer bundle', () => {
  const scene = { kind: 'wild' } as const;
  const look = { ...defaultLook('zhutang'), profession: 'archer' as const };
  const opponent = defaultLook('yanzhou');
  const human = newSlice(), ink = newSlice();
  human.observing = ink.observing = false;
  ink.infectedAt = { scene, x: 0, y: 0, z: -30 };
  const host = new WorldHost(createWorldState('classes', 9), new Map([
    ['duo-hero', { name: 'hero', look, slice: human, seen: 0 }],
    ['duo-target', { name: 'target', look: opponent, slice: ink, seen: 0 }],
  ]));
  const bundle = readFileSync(new URL('../internal/multiplayer/rules.js', import.meta.url), 'utf8');
  const rules = runInNewContext(bundle + '\nRules') as typeof import('../internal/multiplayer/rules');
  rules.init('classes', 9, 2, host.save());
  const a = JSON.parse(rules.join('duo-hero', JSON.stringify({ name: 'hero', look }), ''));
  const b = JSON.parse(rules.join('duo-target', JSON.stringify({ name: 'target', look: opponent }), ''));
  expect(a.player.look.profession).toBe('archer');
  const move = { t: 'move', scene, town: null, v: [0, 0, 0], pitch: 0, f: GROUNDED };
  for (const variant of [undefined, 'follow'] as const) {
    rules.command(a.id, JSON.stringify({ ...move, p: [0, 0, 0], yaw: 0 }));
    rules.command(b.id, JSON.stringify({ ...move, p: [0, 0, -30], yaw: Math.PI, inkModel: 'yongchao' }));
    const hits = JSON.parse(rules.command(a.id, JSON.stringify({ t: 'roleHit', variant, target: b.id })));
    expect(hits[0]?.message.damage).toBeCloseTo(roleMove('archer', variant)!.damage);
    rules.tick(roleMove('archer')!.interval + 0.01, false);
  }
});
