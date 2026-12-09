import { readFile } from 'node:fs/promises';
import { Vector3 } from 'three';
import { sharedGltfLoader } from '@/engine/render/gltf-loader';
import { expect, it } from 'vitest';
import { combatJobForModel, NPC_SWINGS } from '@/content/npc-jobs';
import { ResidentFigure } from '@/systems/figures/kaykit-villager';
import { residentMotions, withVillageMotions, type ResidentModel } from '@/systems/figures/resident-models';
import { NpcFighter, npcBattles } from '@/systems/combat/npc-combat';
import { headless } from './support/headless';

async function asset(file: string) {
  const b = await readFile(new URL('../public/models/' + file + '.glb', import.meta.url));
  return sharedGltfLoader.parseAsync(b.buffer.slice(b.byteOffset, b.byteOffset + b.byteLength), '');
}
it.each([
  ['rpg/Ranger', 'Bow_Draw'],
  ['rpg/Warrior', 'Sword_Attack'],
  ['animated/KnightMale', 'Sword_Slash'],
  ['animated/WorkerMale', 'Sword_Slash'],
  ['animated/Witch', 'Shoot_1_Hand'],
  ['animated/Wizard', 'Shoot_1_Hand'],
  ['animated/BaseCharacter', 'Punch'],
  ['animated/DoctorFemaleYoung', 'Pickup'],
  ['rpg/Wizard', 'Spell1'],
] as const)('%s renders its job action and attached equipment', async (key, expected) => {
  let source = await asset('quaternius/' + key);
  if (key.startsWith('animated/'))
    source = withVillageMotions(source, await asset('quaternius/animated/BaseCharacter'));
  const h = headless(),
    fighter = new NpcFighter(npcBattles(h.ctx), h.physics, new Vector3(), undefined, combatJobForModel(key));
  const actor = new ResidentFigure(source, 0, residentMotions(key as ResidentModel));
  if (fighter.jobKey === 'doctor') fighter.healing = 0.5;
  else fighter.swing = 0.15;
  actor.combatPose(0.1, fighter);
  expect((actor as unknown as { current: { getClip(): { name: string } } }).current.getClip().name).toBe(
    expected,
  );
  if (key === 'rpg/Ranger') {
    fighter.swing = NPC_SWINGS.bow.contact;
    actor.combatPose(1/60, fighter);
    expect((actor as unknown as { current: { getClip(): { name: string } } }).current.getClip().name).toBe('Bow_Shoot');
  }
  if (key === 'animated/KnightMale') {
    expect(actor.model.getObjectByName('NPC_sword')?.parent?.name).toBe('Fist_R');
    expect(actor.model.getObjectByName('NPC_Shield')?.parent?.name).toBe('Fist_L');
  }
  if (key === 'animated/WorkerMale') expect(actor.model.getObjectByName('NPC_hammer')).toBeDefined();
  actor.dispose();
  fighter.dispose();
});
