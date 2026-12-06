import { afterEach, expect, it, vi } from 'vitest';
import { Vector3 } from 'three';
import { TUNING } from '@/content/tuning';
import type { NpcJobKey } from '@/content/npc-jobs';
import type { GameContext } from '@/game/types';
import { InfectionSystem } from '@/systems/combat/infection';
import { MonsterFigures } from '@/systems/combat/monster-figure';
import { inkFighter } from '@/systems/combat/npc-combat';
import { headless } from './support/headless';

const cleanup: (() => void)[] = [];
afterEach(() => { cleanup.splice(0).forEach((f) => f()); vi.restoreAllMocks(); });
function setup(job: NpcJobKey = 'villager', kills = 0) {
  const h = headless();
  h.place(0, 0, 0);
  h.ctx.state.infectedAt = { scene: { kind: 'wild' }, x: 0, y: 0, z: 0, kills };
  const npc = inkFighter(h.ctx, h.physics, new Vector3(0, 0, -1.5), 'resident:feedback', job);
  const sys = new InfectionSystem(h.ctx, undefined, true);
  const draw = vi.spyOn(MonsterFigures.prototype, 'draw');
  const tick = (seconds: number) => h.run(seconds, (dt) => sys.update(dt), 0.005);
  const attack = () => { h.held.add('use'); sys.update(0.005); h.held.clear(); };
  const impacts = () => h.log.filter((e) => e.type === 'ink:impact').map((e) => e.payload);
  cleanup.push(() => { sys.dispose(); npc.dispose(); });
  return { h, npc, sys, draw, tick, attack, impacts };
}

it('winds up before applying one hit, then holds the contact pose without freezing the world', () => {
  const { h, npc, draw, tick, attack, impacts } = setup();
  attack(); tick(0.08);
  expect(npc.hp).toBe(60);
  expect(impacts()).toHaveLength(0);
  tick(0.05);
  expect(npc.hp).toBe(43);
  expect(impacts()).toEqual([{ at: { x: 0, y: 1.1, z: -1.5 }, result: 'hit' }]);
  const phase = draw.mock.lastCall![1].attack;
  const clock = h.ctx.state.clock;
  tick(0.02);
  expect(draw.mock.lastCall![1].attack).toBe(phase);
  expect(h.ctx.state.clock).toBeGreaterThan(clock);
  tick(0.4);
  expect(draw.mock.lastCall![1].attack).toBe(-1);
  expect(h.count('villager:hit')).toBe(1);
  expect(impacts()).toHaveLength(1);
});

it('reports shield reduction and the actual damage once', () => {
  const { h, npc, attack, tick, impacts } = setup('guard');
  attack(); tick(0.35);
  expect(npc.hp).toBeCloseTo(93.2);
  expect(impacts()[0]).toMatchObject({ result: 'blocked' });
  expect(h.count('villager:hit')).toBe(1);
  expect(h.log.find((e) => e.type === 'villager:hit')!.payload).toMatchObject({ amount: expect.closeTo(6.8) });
});

it('shows a finishing hit even when a shield reduced lethal damage', () => {
  const { npc, attack, tick, impacts } = setup('guard');
  npc.hp = 3;
  attack(); tick(0.4);
  expect(npc.alive).toBe(false);
  expect(impacts()[0]).toMatchObject({ result: 'down' });
});

it.each(['away', 'behind', 'wall'] as const)('has a swing but no hit feedback when the target is %s at contact', (reason) => {
  const { h, npc, attack, tick, impacts } = setup();
  attack(); tick(0.05);
  if (reason === 'away') npc.position.z = -4;
  if (reason === 'behind') npc.position.z = 1.5;
  if (reason === 'wall') vi.spyOn(npc.battles, 'visible').mockReturnValue(false);
  tick(0.35);
  expect(npc.hp).toBe(60);
  expect(impacts()).toHaveLength(0);
  expect(h.log.filter((e) => e.type === 'ink:attack').map((e) => e.payload)).toEqual([
    expect.objectContaining({ stage: 'windup' }), expect.objectContaining({ stage: 'swing' }),
  ]);
});

it('keeps held attacks on the existing cycle with one hit per swing', () => {
  const { h, npc, sys, tick, impacts } = setup();
  h.held.add('use'); sys.update(0.005);
  tick(0.75);
  expect(impacts()).toHaveLength(2);
  expect(npc.hp).toBe(26);
});

it.each([0, 2, 5])('aligns form %s with its own contact pose and preserves its damage', (kills) => {
  const { npc, draw, attack, tick } = setup('villager', kills);
  const feel = TUNING.combat.feel.inkAttack;
  const contact = feel.animation * (kills === 2 ? feel.lungeContact : feel.slamContact);
  attack(); tick(contact - 0.01);
  expect(npc.hp).toBe(60);
  tick(0.02);
  expect(npc.hp).toBe(60 - (kills === 5 ? 30 : kills === 2 ? 18 : 17));
  expect(draw.mock.lastCall![1].attack).toBeCloseTo(contact / feel.animation);
});

it.each(['cure', 'death', 'arena'] as const)('cancels a pending strike on %s', (reason) => {
  const { h, npc, attack, tick, impacts } = setup();
  attack(); tick(0.05);
  if (reason === 'cure') h.ctx.state.infectedAt = null;
  if (reason === 'death') h.combat.damagePlayer(10000);
  if (reason === 'arena') Object.assign(h.ctx, { arena: { inside: true } });
  tick(0.4);
  expect(npc.hp).toBe(60);
  expect(impacts()).toHaveLength(0);
});

it('does not claim a confirmed hit or damage an NPC when a peer request takes priority', () => {
  const { h, npc, attack, tick, impacts } = setup();
  const touchInkPeer = vi.fn(() => true);
  Object.assign(h.ctx, { net: { touchInkPeer } as unknown as GameContext['net'] });
  attack(); tick(0.08);
  expect(touchInkPeer).not.toHaveBeenCalled();
  tick(0.08);
  expect(touchInkPeer).toHaveBeenCalledExactlyOnceWith(false, 1.5);
  expect(npc.hp).toBe(60);
  expect(impacts()).toHaveLength(0);
});

it('flinches and flashes the player monster when it is struck, then recovers', () => {
  const { h, sys, draw, tick } = setup();
  sys.update(0.005);
  h.combat.damagePlayer(5, new Vector3(1, 0, 0), { melee: true });
  tick(0.02);
  expect(draw.mock.lastCall![1].hurt).toBeGreaterThan(0.8);
  expect(draw.mock.lastCall![1].flash).toBe(true);
  tick(0.3);
  expect(draw.mock.lastCall![1].hurt).toBe(0);
  expect(draw.mock.lastCall![1].flash).toBe(false);
});
