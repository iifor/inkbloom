import { readFileSync } from 'node:fs';
import { AnimationMixer, Box3, Mesh } from 'three';
import { expect, it, vi } from 'vitest';
import { MAX_CHARGE_SECONDS, ROLE_ATTACKS, roleMove, attackBinding } from '@/content/role-combat';
import { RoleTrigger, windups } from '@/systems/tools/role-trigger';
import { ToolBelt } from '@/systems/tools/tool';
import { KEYS } from '@/content/bindings';
import { RoleAttackTool } from '@/systems/tools/role-attack';
import { headless } from './support/headless';
import { sharedGltfLoader } from '@/engine/render/gltf-loader';
import { PLAYER_MODEL_ROSTER, NPC_MODEL_ROSTER } from '@/content/player-model-roster';
import { WILD_MODELS } from '@/content/wild-models';
import { isPlayableInkModel } from '@/content/continent-unlocks';
import { ResidentFigure } from '@/systems/figures/kaykit-villager';
import { isKayKit, residentMotions, residentModelForCharacter, type ResidentModel } from '@/systems/figures/resident-models';

async function read(key: ResidentModel) {
  const folder = isKayKit(key) ? 'kaykit' : 'quaternius';
  const bytes = readFileSync(new URL(`../public/models/${key.startsWith('inkbloom/') ? key : `${folder}/${key}`}.glb`, import.meta.url));
  return sharedGltfLoader.parseAsync(bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength), '');
}

it('assigns two human and two ink assets and excludes every wild model from player selection', () => {
  const { human, ink } = PLAYER_MODEL_ROSTER;
  expect(new Set([...human, ...ink].map(m => m.key)).size).toBe(4);
  for (const m of human) expect(residentModelForCharacter(m.look)).toBe(m.key);
  for (const m of ink) expect(isPlayableInkModel(m.key)).toBe(true);
  for (const m of WILD_MODELS) expect(isPlayableInkModel(m.key)).toBe(false);
});

it.each([...NPC_MODEL_ROSTER.human, ...NPC_MODEL_ROSTER.ink])('$name offers exactly the clips in its original file', async ({ key }) => {
  const source = await read(key);
  const names = source.animations.map(a => a.name);
  for (const variant of [undefined, 'follow', 'alternate', 'heavy', 'alternateHeavy'] as const) {
    const move = roleMove(key, variant);
    if (move) expect(names, key + '/' + variant).toContain(move.clip);
  }
  for (const basic of [/^Idle$/, /^Walk/, /^Run/, /^Jump/, /Attack|Punch|Sword_Slash/, /Hit/i, /^Death$/, /^Swim$/, /^TreadWater$/, /^Flying$/, /^Hover$/])
    expect(names.some(n => basic.test(n)), key + ' ' + basic).toBe(true);
  expect(new Set(names).size).toBe(names.length);
  const mixer = new AnimationMixer(source.scene);
  const height = new Box3().setFromObject(source.scene, true);
  const standingHeight = height.max.y - height.min.y;
  for (const clip of source.animations.filter(c => ['TreadWater','Swim','Hover','Flying','Jump','Hit_React','Death'].includes(c.name))) {
    const action = mixer.clipAction(clip).play();
    for (const phase of [0.25, 0.75]) {
      mixer.setTime(phase * clip.duration);
      const bounds = new Box3().setFromObject(source.scene, true);
      expect(bounds.max.y - bounds.min.y, key + '/' + clip.name).toBeGreaterThan(standingHeight * 0.12);
      expect(bounds.max.y - bounds.min.y, key + '/' + clip.name).toBeLessThan(standingHeight * 2.5);
    }
    action.stop();
  }
  expect(Object.values(residentMotions(key)).map(m => m!.clip).sort())
    .toEqual(source.animations.map(a => a.name).sort());
});

it.each(PLAYER_MODEL_ROSTER.human)('$name resolves one native hit at contact with its configured reach and power', ({ key, look }) => {
  const h = headless();
  const attack = ROLE_ATTACKS[key];
  const tool = new RoleAttackTool(h.ctx, () => look);
  const strike = vi.spyOn(h.combat, 'strike');
  const shoot = vi.spyOn(h.combat, 'shoot');
  const method = attack.kind === 'melee' ? strike : shoot;
  h.held.add('use');
  tool.update();
  expect(method).not.toHaveBeenCalled();
  h.held.clear();
  tool.tick(attack.interval * 0.4);
  tool.update();
  tool.update();
  expect(method.mock.calls).toHaveLength(1);
  expect(method.mock.calls[0]![2]).toBe(attack.range);
  expect(method.mock.calls[0]![attack.kind === 'melee' ? 4 : 3]).toBe(attack.damage);
  expect(h.count('player:attack')).toBe(1);
});

it.each([['knight', true, 18], ['rpg/Cleric', false, 7], ['rpg/Cleric', true, 14]] as const)(
  '%s grants its ward at contact (charged %s)', (look, heavy, amount) => {
    const h = headless();
    const tool = new RoleAttackTool(h.ctx, () => look);
    if (look === 'rpg/Cleric') h.held.add('roleRanged');
    h.held.add(heavy ? 'alt' : 'use');
    tool.update(1.3);
    expect(h.combat.shieldLeft).toBe(0);
    h.held.clear(); tool.update();
    tool.tick(0.55); tool.update();
    expect(h.combat.shieldLeft).toBe(amount);
  });

it.each(PLAYER_MODEL_ROSTER.human)('$name retains hand geometry and restores the original meshes after switching views', async ({ key }) => {
  const source = await read(key);
  const actor = new ResidentFigure(source, 0, residentMotions(key));
  const meshes: Mesh[] = [];
  actor.model.traverse(o => { if (o instanceof Mesh) meshes.push(o); });
  const indices = meshes.map(m => m.geometry.index);
  const vertices = () => meshes.reduce((n, m) => n + (m.visible ? (m.geometry.index?.count ?? m.geometry.attributes.position!.count) : 0), 0);
  const total = vertices();
  actor.previewMotion('walk', true, 0.1);
  expect(vertices()).toBeGreaterThan(0);
  expect(vertices()).toBeLessThan(total);
  actor.previewMotion('walk', false, 0.1);
  expect(vertices()).toBe(total);
  meshes.forEach((m, i) => expect(m.geometry.index).toBe(indices[i]));
  actor.dispose();
});

it('moves a clipless NPC without changing its authored bone pose', async () => {
  const key = 'animated/CasualFemale';
  const source = await read(key);
  expect(source.animations).toHaveLength(0);
  const actor = new ResidentFigure(source, 0, residentMotions(key));
  const bones = actor.model.getObjectsByProperty('isBone', true);
  const pose = () => bones.map(b => [...b.position.toArray(), ...b.quaternion.toArray()]);
  const before = pose();
  actor.root.position.x = 8;
  actor.update(0.1, false, 'walk');
  actor.workPose('farm', 0.5);
  expect(actor.root.position.x).toBe(8);
  expect(pose()).toEqual(before);
  actor.dispose();
});

it.each([...PLAYER_MODEL_ROSTER.human, ...NPC_MODEL_ROSTER.human])('$name can draw and attack with its keyboard shortcut', ({ key, look }) => {
  const h = headless();
  const tool = new RoleAttackTool(h.ctx, () => look);
  const other = { id: 'marker', name: '标记', update: vi.fn(), hud: tool.hud.bind(tool) };
  const belt = new ToolBelt(h.ctx, [other, tool]);
  vi.spyOn(h.ctx.input, 'pressed').mockImplementation(action => h.held.has(action));
  const ranged = ROLE_ATTACKS[key].kind === 'ranged';
  h.held.add(KEYS[ranged ? 'KeyV' : 'KeyB']!);
  belt.update(0);
  expect(belt.active).toBe(key === 'rpg/Cleric' ? tool : other);
  h.held.clear();
  h.held.add(KEYS[ranged ? 'KeyB' : 'KeyV']!);
  if (key === 'rpg/Cleric') h.held.add('use');
  belt.update(0);
  if (key === 'rpg/Ranger') { h.held.clear(); belt.update(0.01); }
  expect(belt.active).toBe(tool);
  expect(h.count('player:attack')).toBe(1);
});

it.each(PLAYER_MODEL_ROSTER.human)('$name cancels an early heavy release, then hits exactly once after full charge', ({key,look}) => {
  const h = headless(), tool = new RoleAttackTool(h.ctx, () => look);
  const main = ROLE_ATTACKS[key];
  const method = vi.spyOn(h.combat, main.kind === 'ranged' ? 'shoot' : 'strike');
  const tick = (s: number) => h.run(s, dt => { tool.tick(dt); tool.update(dt); }, 0.01);
  h.held.add('alt'); tick(0.15); h.held.clear(); tick(0.1);
  expect(h.count('player:attack')).toBe(0);
  h.held.add('alt'); tick(1.5);
  expect(tool.hud().progress).toBe(1);
  expect(method).not.toHaveBeenCalled();
  h.held.clear(); tick(main.interval + 0.1);
  expect(method).toHaveBeenCalledTimes(1);
  expect(method.mock.calls[0]?.[main.kind === 'melee' ? 4 : 3]).toBeCloseTo(main.damage * 1.65);
});

for (const {key} of [...PLAYER_MODEL_ROSTER.human, ...PLAYER_MODEL_ROSTER.ink]) {
  for (const alternate of roleMove(key, 'alternate') ? [false, true] : [false]) {
    it(`${key} ${alternate ? 'alternate ' : ''}heavy fires once at the deadline and rearms on release`, () => {
      const h = headless(), trigger = new RoleTrigger();
      if (alternate) h.held.add(attackBinding(roleMove(key, 'alternate')!).action);
      h.held.add('alt');
      const fires: {time: number; variant?: string}[] = [];
      for (let frame = 1; frame <= 360; frame++) {
        trigger.select(h.ctx, key);
        const move = trigger.read(h.ctx, key, 1 / 60);
        if (move) fires.push({time: frame / 60, variant: move.variant});
      }
      expect(fires).toEqual([{time: MAX_CHARGE_SECONDS, variant: alternate ? 'alternateHeavy' : 'heavy'}]);
      expect(windups.has(h.ctx)).toBe(false);
      h.held.clear(); trigger.select(h.ctx, key);
      h.held.add('alt'); trigger.select(h.ctx, key); trigger.read(h.ctx, key, 0.01);
      expect(windups.get(h.ctx)?.remaining).toBeCloseTo(MAX_CHARGE_SECONDS - 0.01);
    });
  }
}
it.each(['use', 'roleRanged'] as const)('releases a held normal bow once at the deadline via %s', binding => {
  const h = headless(), tool = new RoleAttackTool(h.ctx, () => 'rpg/Ranger');
  const shoot = vi.spyOn(h.combat, 'shoot');
  h.held.add(binding);
  const tick = (dt: number) => { tool.tick(dt); tool.update(dt); };
  h.run(MAX_CHARGE_SECONDS - 0.05, tick, 0.01);
  expect(shoot).not.toHaveBeenCalled();
  h.run(4, tick, 0.01);
  expect(shoot).toHaveBeenCalledTimes(1);
  expect(shoot.mock.calls[0]![3]).toBe(22);
});

it('keeps the cleric in casting stance for both mouse buttons', () => {
  const h = headless(), tool = new RoleAttackTool(h.ctx, () => 'rpg/Cleric');
  const shoot = vi.spyOn(h.combat, 'shoot');
  const tick = (s: number) => h.run(s, dt => { tool.tick(dt); tool.update(dt); }, 0.01);
  h.held.add('roleRanged'); tick(0.1); h.held.clear();
  expect(h.count('player:attack')).toBe(0);
  h.held.add('use'); tick(0.05); h.held.clear(); tick(1.0);
  h.held.add('alt'); tick(1.3); h.held.clear(); tick(1.0);
  expect(shoot.mock.calls.map(args => args[2])).toEqual([16,16]);
  expect(shoot.mock.calls.map(args => args[3])).toEqual([21,21*1.65]);
});

it('switches from a drawn normal arrow to a heavy draw without releasing a stray arrow', () => {
  const h = headless(), tool = new RoleAttackTool(h.ctx, () => 'rpg/Ranger');
  const shoot = vi.spyOn(h.combat, 'shoot');
  h.held.add('use'); tool.update(0.2);
  h.held.add('alt'); tool.update(0.1);
  h.held.delete('use'); tool.update(1.2);
  expect(shoot).not.toHaveBeenCalled();
  h.held.clear(); tool.update(0.01);
  expect(shoot).toHaveBeenCalledTimes(1);
  expect(shoot.mock.calls[0]![3]).toBeCloseTo(22 * 1.65);
});

it('cancels a drawn bow on unequip without firing on return', () => {
  const h = headless(), tool = new RoleAttackTool(h.ctx, () => 'rpg/Ranger');
  const shoot = vi.spyOn(h.combat, 'shoot');
  h.held.add('alt'); tool.update(0.1); tool.update(1.2); tool.onUnequip();
  h.held.clear(); tool.update(0.1);
  expect(shoot).not.toHaveBeenCalled();
});
