/** Keys refer to the original animated models, including the KayKit NPC meshes. */
export const PLAYER_MODEL_ROSTER = {
  human: [
    { key: 'rogue', look: 'boatman', name: '轻装村民' },
    { key: 'barbarian', look: 'mason', name: '伐木工' },
    { key: 'knight', look: 'knight', name: '守卫' },
    { key: 'animated/BaseCharacter', look: 'animated/BaseCharacter', name: '素模村民' },
    { key: 'rpg/Cleric', look: 'rpg/Cleric', name: '牧师' },
    { key: 'rpg/Ranger', look: 'rpg/Ranger', name: '弓手' },
  ],
  ink: [
    { key: 'mage', name: '法师' },
    { key: 'rogue-hooded', name: '兜帽村民' },
    { key: 'rpg/Rogue', name: '游荡者' },
    { key: 'rpg/Warrior', name: '战士' },
    { key: 'rpg/Wizard', name: '持杖法师' },
  ],
} as const;

export function humanPlayerModel(look: string) {
  return PLAYER_MODEL_ROSTER.human.find(model => model.look === look);
}
type GarmentSlot = 'coat' | 'pants' | 'boots';

/** Editable regions present in each playable model's dye mask. */
export function humanGarmentSlots(look: string): readonly GarmentSlot[] {
  if (look === 'rpg/Cleric') return ['pants'];
  if (look === 'rpg/Ranger') return ['coat', 'pants'];
  return ['coat', 'pants', 'boots'];
}
export function inkPlayerModel(key: unknown) {
  return PLAYER_MODEL_ROSTER.ink.find(model => model.key === key);
}
