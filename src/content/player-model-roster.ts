/** Former playable models remain available to residents and their combat effects. */
export const NPC_MODEL_ROSTER = {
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

export const PLAYER_MODEL_ROSTER = {
  human: [
    { key: 'inkbloom/Yanzhou', look: 'yanzhou', name: '砚舟', ink: 'yongchao' },
    { key: 'inkbloom/Zhutang', look: 'zhutang', name: '朱棠', ink: 'feiling' },
  ],
  ink: [
    { key: 'yongchao', name: '涌潮', file: 'Yanzhou-Ink' },
    { key: 'feiling', name: '绯翎', file: 'Zhutang-Ink' },
  ],
} as const;

/** A hero keeps the same rig, wardrobe and paired ink form across all loadouts. */
export const HERO_CLASSES = ['swordsman', 'assassin', 'archer', 'mage'] as const;
export type HeroClass = typeof HERO_CLASSES[number];
export type HeroSelection = { readonly character: string; readonly profession?: HeroClass };

// Keep the original two combat keys for saved profiles and older peers.
const combatKeys = {
  swordsman: 'inkbloom/Yanzhou',
  assassin: 'assassin',
  archer: 'archer',
  mage: 'inkbloom/Zhutang',
} as const satisfies Record<HeroClass, string>;
export type HeroCombatKey = typeof combatKeys[HeroClass];

export function isHeroClass(value: unknown): value is HeroClass {
  return typeof value === 'string' && HERO_CLASSES.some(id => id === value);
}

export function heroClass(look: HeroSelection): HeroClass {
  return isHeroClass(look.profession) ? look.profession : look.character === 'zhutang' ? 'mage' : 'swordsman';
}

export function combatKeyForClass(id: HeroClass): HeroCombatKey {
  return combatKeys[id];
}

export function heroCombatKey(look: HeroSelection): HeroCombatKey {
  return combatKeyForClass(heroClass(look));
}

export function humanCombatModel(look: string | HeroSelection) {
  const character = typeof look === 'string' ? look : look.character;
  const hero = humanPlayerModel(character);
  if (!hero) return NPC_MODEL_ROSTER.human.find(model => model.look === character);
  if (typeof look === 'string') return hero;
  const key = heroCombatKey(look);
  return key === hero.key ? hero : { ...hero, key };
}

export function pairedInk(look: string) {
  return (humanPlayerModel(look) ?? PLAYER_MODEL_ROSTER.human[0]).ink;
}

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
export function inkCombatModel(key: unknown) {
  return inkPlayerModel(key) ?? NPC_MODEL_ROSTER.ink.find(model => model.key === key);
}

export function inkPlayerModel(key: unknown) {
  return PLAYER_MODEL_ROSTER.ink.find(model => model.key === key);
}
