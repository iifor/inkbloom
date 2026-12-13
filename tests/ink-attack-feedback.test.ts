import { readFile } from 'node:fs/promises';
import { Mesh, MeshBasicMaterial, Bone } from 'three';
import { sharedGltfLoader } from '@/engine/render/gltf-loader';
import { InkAnimal } from '@/systems/combat/ink-animal';
import clips from '@/content/ink-clips';
import { STARTING_INK_MODEL } from '@/content/wild-models';
import { afterEach, expect, it, vi } from 'vitest';
import { Vector3 } from 'three';
import { TUNING } from '@/content/tuning';
import type { WildModelKey } from '@/content/wild-models';
import type { NpcJobKey } from '@/content/npc-jobs';
import type { GameContext } from '@/game/types';
import { InfectionSystem } from '@/systems/combat/infection';
import { MonsterFigures } from '@/systems/combat/monster-figure';
import { inkFighter } from '@/systems/combat/npc-combat';
import { headless } from './support/headless';

const cleanup: (() => void)[] = [];
afterEach(() => { cleanup.splice(0).forEach((f) => f()); vi.restoreAllMocks(); });
function setup(job: NpcJobKey = 'villager', kills = 0, model: WildModelKey = 'feiling') {
  const h = headless();
  h.place(0, 0, 0);
  h.ctx.state.infectedAt = { scene: { kind: 'wild' }, x: 0, y: 0, z: 0, kills };
  const npc = inkFighter(h.ctx, h.physics, new Vector3(0, 0, -1.5), 'resident:feedback', job);
  const sys = new InfectionSystem(h.ctx, undefined, true, () => model);
  const draw = vi.spyOn(MonsterFigures.prototype, 'draw');
  const tick = (seconds: number) => h.run(seconds, (dt) => sys.update(dt), 0.005);
  const attack = () => { h.held.add('use'); sys.update(0.005); h.held.clear(); };
  const impacts = () => h.log.filter((e) => e.type === 'ink:impact').map((e) => e.payload);
  cleanup.push(() => { sys.dispose(); npc.dispose(); });
  return { h, npc, sys, draw, tick, attack, impacts };
}

function extraPerson(h: ReturnType<typeof headless>, x: number, z: number) {
  const other = inkFighter(h.ctx, h.physics, new Vector3(x, 0, z), 'resident:extra-' + x + '-' + z, 'villager');
  cleanup.push(() => other.dispose());
  return other;
}

it('chains lightning from each previous victim once, attenuating and stopping at two jumps', () => {
  const { h, npc, attack, tick } = setup('villager', 0, 'mage');
  const others = [3,6,9].map(x => extraPerson(h, x, -1.5));
  attack(); tick(0.8);
  expect(npc.hp).toBe(43);
  expect(others[0]!.hp).toBeCloseTo(60 - 17*0.55);
  expect(others[1]!.hp).toBeCloseTo(60 - 17*0.35);
  expect(others[2]!.hp).toBe(60);
  expect(h.count('role:arc')).toBe(2);
});

it.each(['mage','rpg/Wizard'] as const)('does not apply secondary %s damage through cover', model => {
  const { h, npc, attack, tick } = setup('villager', 0, model);
  const other = extraPerson(h, 2, -1.5);
  h.physics.addBox('cover', new Vector3(0.9,0,-3), new Vector3(1.1,3,0));
  attack(); tick(0.8);
  expect(npc.hp).toBeLessThan(60);
  expect(other.hp).toBe(60);
  expect(h.count('role:arc')).toBe(0);
});

it('centres starfall on the target, without chaining or damaging the centre twice', () => {
  const { h, npc, attack, tick } = setup('villager', 0, 'rpg/Wizard');
  const near = extraPerson(h, 2.5, -1.5), far = extraPerson(h, 3, -1.5);
  attack(); tick(0.8);
  expect(npc.hp).toBe(36);
  expect(near.hp).toBeCloseTo(60 - 24*0.7);
  expect(far.hp).toBe(60);
  expect(h.count('role:arc')).toBe(0);
});

it('resolves the area on terrain even when the centre ray misses every NPC', () => {
  const { h, npc, attack, tick } = setup('villager', 0, 'rpg/Wizard');
  h.physics.ground = () => 0;
  npc.position.set(1.7, 0, -5);
  h.place(0, 0, 0, new Vector3(0, -1.6, -5));
  attack(); tick(0.8);
  expect(npc.hp).toBeLessThan(60);
});

it('only sweeps visible targets in front of the warrior', () => {
  const { h, npc, attack, tick } = setup('villager', 0, 'rpg/Warrior');
  const side = extraPerson(h, 1.8, -1.2), behind = extraPerson(h, 0, 1.3);
  attack(); tick(0.8);
  expect(npc.hp).toBe(33);
  expect(side.hp).toBeCloseTo(60 - 27*0.75);
  expect(behind.hp).toBe(60);
});

it('gives a ward on a confirmed shadow hit only', () => {
  const { h, npc, attack, tick } = setup('villager', 0, 'rogue-hooded');
  npc.position.z = -6;
  attack(); tick(1.2);
  expect(h.combat.shieldLeft).toBe(0);
  npc.position.z = -1.5;
  attack(); tick(0.8);
  expect(h.combat.shieldLeft).toBe(6);
});

const duration = clips[STARTING_INK_MODEL].Attack!;
const contact = duration * TUNING.combat.feel.inkAttack.slamContact;

it.each(['big/Orc', 'skeleton/Skeleton_Rogue', 'skeleton/Skeleton_Mage'] as const)('uses the attack exported by %s without adding a dash or projectile', model => {
  const { h, npc, attack, tick, draw } = setup('villager', 0, model);
  const dash = vi.spyOn(h.ctx.player, 'dash');
  npc.position.z = -6;
  attack();
  expect(draw.mock.lastCall?.[0].key).toBe(model);
  expect(draw.mock.lastCall?.[1]).toMatchObject({ nativeOnly: true, attack: 0 });
  expect(h.log.find(e => e.type === 'player:attack')?.payload).toEqual({ seconds: clips[model].Attack });
  tick(clips[model].Attack! + 0.1);
  expect(npc.hp).toBe(60);
  expect(dash).not.toHaveBeenCalled();
});

it.each(['flying/Demon', 'outbreak/Zombie_Ribcage'] as const)('requires an exported attack before starting a swing for %s', model => {
  const original = clips[model];
  Object.assign(clips, { [model]: { ...original, Attack: undefined } });
  cleanup.push(() => { Object.assign(clips, { [model]: original }); });
  const { h, npc, tick } = setup('villager', 12, model);
  h.held.add('use');
  tick(2);
  expect(h.count('player:attack')).toBe(0);
  expect(npc.hp).toBe(60);
});

it('winds up before applying one hit, then holds the contact pose without freezing the world', () => {
  const { h, npc, draw, tick, attack, impacts } = setup();
  attack(); tick(contact - 0.015);
  expect(npc.hp).toBe(60);
  expect(impacts()).toHaveLength(0);
  tick(0.02);
  expect(npc.hp).toBe(43);
  expect(impacts()).toEqual([{ at: { x: 0, y: 1.1, z: -1.5 }, result: 'hit' }]);
  const phase = draw.mock.lastCall![1].attack;
  const clock = h.ctx.state.clock;
  tick(0.02);
  expect(draw.mock.lastCall![1].attack).toBe(phase);
  expect(h.ctx.state.clock).toBeGreaterThan(clock);
  tick(duration + 0.1);
  expect(draw.mock.lastCall![1].attack).toBe(-1);
  expect(h.count('villager:hit')).toBe(1);
  expect(impacts()).toHaveLength(1);
});

it('reports shield reduction and the actual damage once', () => {
  const { h, npc, attack, tick, impacts } = setup('guard');
  attack(); tick(duration);
  expect(npc.hp).toBeCloseTo(93.2);
  expect(impacts()[0]).toMatchObject({ result: 'blocked' });
  expect(h.count('villager:hit')).toBe(1);
  expect(h.log.find((e) => e.type === 'villager:hit')!.payload).toMatchObject({ amount: expect.closeTo(6.8) });
});

it('shows a finishing hit even when a shield reduced lethal damage', () => {
  const { npc, attack, tick, impacts } = setup('guard');
  npc.hp = 3;
  attack(); tick(duration + 0.1);
  expect(npc.alive).toBe(false);
  expect(impacts()[0]).toMatchObject({ result: 'down' });
});

it.each(['away', 'behind', 'wall'] as const)('has a swing but no hit feedback when the target is %s at contact', (reason) => {
  const { h, npc, attack, tick, impacts } = setup();
  attack(); tick(0.05);
  if (reason === 'away') npc.position.z = -17;
  if (reason === 'behind') npc.position.z = 1.5;
  if (reason === 'wall') h.physics.addBox('cover', {x:-1,y:0,z:-0.6}, {x:1,y:3,z:-0.5});
  tick(duration);
  expect(npc.hp).toBe(60);
  expect(impacts()).toHaveLength(0);
  expect(h.log.filter((e) => e.type === 'ink:attack').map((e) => e.payload)).toEqual([
    expect.objectContaining({ stage: 'windup' }), expect.objectContaining({ stage: 'swing' }),
  ]);
});

it('keeps held attacks on the existing cycle with one hit per swing', () => {
  const { h, npc, sys, tick, impacts } = setup();
  h.held.add('use'); sys.update(0.005);
  tick(duration * 1.8 + 0.06);
  expect(impacts()).toHaveLength(2);
  expect(npc.hp).toBe(26);
});

it.each([0, 2, 5])('aligns form %s with its own contact pose and preserves its damage', (kills) => {
  const { npc, draw, attack, tick } = setup('villager', kills);
  const feel = TUNING.combat.feel.inkAttack;
  attack(); tick(contact - 0.01);
  expect(npc.hp).toBe(60);
  tick(0.02);
  expect(npc.hp).toBe(60 - (kills === 5 ? 30 : kills === 2 ? 18 : 17));
  expect(draw.mock.lastCall![1].attack).toBeCloseTo(feel.slamContact);
});

it.each(['cure', 'death', 'arena'] as const)('cancels a pending strike on %s', (reason) => {
  const { h, npc, attack, tick, impacts } = setup();
  attack(); tick(0.05);
  if (reason === 'cure') h.ctx.state.infectedAt = null;
  if (reason === 'death') h.combat.damagePlayer(10000);
  if (reason === 'arena') Object.assign(h.ctx, { arena: { inside: true } });
  tick(duration + 0.1);
  expect(npc.hp).toBe(60);
  expect(impacts()).toHaveLength(0);
});

it('does not claim a confirmed hit or damage an NPC when a peer request takes priority', () => {
  const { h, npc, attack, tick, impacts } = setup();
  const touchInkPeer = vi.fn(() => true);
  Object.assign(h.ctx, { net: { touchInkPeer } as unknown as GameContext['net'] });
  attack(); tick(contact - 0.015);
  expect(touchInkPeer).not.toHaveBeenCalled();
  tick(0.08);
  const entry = 1.5 - Math.sqrt(0.8 ** 2 - (h.ctx.player.eye.y - 1.1) ** 2);
  expect(touchInkPeer).toHaveBeenCalledExactlyOnceWith(false, expect.closeTo(entry, 6), undefined);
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
  tick(clips[STARTING_INK_MODEL].Hit!);
  expect(draw.mock.lastCall![1].hurt).toBe(0);
  expect(draw.mock.lastCall![1].flash).toBe(false);
});

it.each(['big/Orc', 'cute/YellowDragon'] as const)('matches gameplay bones to the exported Attack preview for %s', async model => {
  const bytes = await readFile(new URL('../public/models/wild/' + model + '.glb', import.meta.url));
  const asset = await sharedGltfLoader.parseAsync(bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength), '');
  const material = new MeshBasicMaterial();
  const animal = new InkAnimal(model, asset, material);
  const phase = 0.47;
  const pose = { nativeOnly: true, x: 0, y: 0, z: 0, yaw: 0, walk: 0, stride: 0, air: false, hurt: 0, dying: -1, colors: [], t: 0 };
  const bones = () => animal.root.getObjectsByProperty('isBone', true).flatMap(node => (node as Bone).quaternion.toArray());
  try {
    animal.pose({ ...pose, attack: -1 }, 1);
    const idle = bones();
    animal.pose({ ...pose, attack: phase }, 1);
    const attack = bones();
    expect(attack.length).toBeGreaterThan(0);
    expect(attack).not.toEqual(idle);
    animal.pose({ ...pose, attack: -1, clipName: 'Attack', t: phase * clips[model].Attack! }, 1);
    const preview = bones();
    expect(Math.max(...attack.map((value, index) => Math.abs(value - preview[index]!)))).toBeLessThan(0.00001);
    const eye = animal.firstPersonAnchor();
    expect(eye.height).toBeGreaterThan(0);
    expect(eye.forward).toBeGreaterThanOrEqual(0);
    let visible = 0, hidden = 0;
    animal.root.traverse(node => {
      if (!(node instanceof Mesh)) return;
      const mask = node.geometry.getAttribute('aFirstPersonWeight');
      for (let i = 0; i < mask.count; i++) {
        if (mask.getX(i) >= 0.65) visible++;
        else hidden++;
      }
    });
    expect(hidden).toBeGreaterThan(0);
    if (model === 'big/Orc') expect(visible).toBeGreaterThan(0);
    else expect(visible).toBe(0); // The yellow dragon has a head, body and wings, but no arms.
  } finally {
    animal.dispose();
    material.dispose();
  }
});

it.each(['mage', 'rogue-hooded', 'rpg/Rogue', 'rpg/Warrior', 'rpg/Wizard'] as const)('uses the model shortcut for %s', model => {
  const { h, tick } = setup('villager', 0, model);
  const ranged = model === 'mage' || model === 'rpg/Wizard';
  h.held.add(ranged ? 'roleMelee' : 'roleRanged');
  tick(0.05);
  expect(h.count('player:attack')).toBe(0);
  h.held.clear();
  h.held.add(ranged ? 'roleRanged' : 'roleMelee');
  if (model === 'rpg/Wizard') h.held.add('use');
  tick(0.05);
  expect(h.count('player:attack')).toBe(1);
});

it.each(['rpg/Rogue','rpg/Warrior','rpg/Wizard'] as const)('chains two native clips for %s and restarts after a pause', model => {
  const {h, tick} = setup('villager',0,model);
  h.held.add('use'); tick(clips[model].Attack! * 0.1);
  tick(model === 'rpg/Rogue' ? 0.8 : model === 'rpg/Warrior' ? 1.2 : 1.4);
  h.held.clear(); tick(2);
  h.held.add('use'); tick(0.01);
  const stages = h.log.filter(e => e.type === 'ink:attack').map(e => e.payload as {stage: string; variant?: string});
  expect(stages.filter(s => s.stage === 'windup').map(s => s.variant)).toEqual([undefined,'follow',undefined]);
});

it.each(['mage','rogue-hooded','rpg/Rogue','rpg/Warrior','rpg/Wizard'] as const)('withholds the charged hit for %s until release', model => {
  const {h,npc,tick} = setup('villager',0,model);
  h.held.add('alt'); tick(1.5);
  expect(npc.hp).toBe(60);
  expect(h.count('player:attack')).toBe(0);
  h.held.clear(); tick(1.6);
  expect(h.count('ink:impact')).toBe(1);
  expect(h.log.filter(e=>e.type==='role:stroke').map(e=>e.payload)).toContainEqual(expect.objectContaining({variant:'heavy',stage:'release'}));
});

it('switches a wizard to staff reach and back to spell reach', () => {
  const {h,npc,tick} = setup('villager',0,'rpg/Wizard');
  npc.position.z = -6;
  h.held.add('roleMelee'); tick(0.01); h.held.clear(); h.held.add('use'); tick(0.01); h.held.clear(); tick(1.5);
  expect(npc.hp).toBe(60);
  h.held.add('roleRanged'); tick(0.01); h.held.clear(); h.held.add('use'); tick(0.01); h.held.clear(); tick(1.5);
  expect(npc.hp).toBeLessThan(60);
});
