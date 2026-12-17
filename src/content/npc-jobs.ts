/** Combat jobs are separate from daily occupations, so existing homes/routines stay stable. */
export interface NpcJob {
  readonly name: string;
  readonly hp: number;
  readonly damage: number;
  readonly cooldown: number;
  readonly reach: number;
  readonly notice: number;
  readonly speed: number;
  readonly weapon: 'fist' | 'sword' | 'axe' | 'bow' | 'staff' | 'hammer';
  readonly shield?: number;
  readonly projectile?: 'arrow' | 'magic';
  readonly projectileSpeed?: number;
  readonly standOff?: number;
  readonly splash?: number;
  readonly support?: 'heal' | 'encourage' | 'armour';
  readonly supportRadius?: number;
  readonly supportPower?: number;
  /** Not a trained fighter: breaks off earlier, and answers an alarm after nearby fighters. */
  readonly civilian?: true;
}

/** Share of health below which an NPC runs for safety, and at which it dares come back. */
export const NPC_NERVE = { civilian: 0.5, fighter: 0.25, recovered: 0.6 } as const;

export const NPC_JOBS = {
  villager: {
    name: '村民',
    civilian: true,
    hp: 60,
    damage: 8,
    cooldown: 1.4,
    reach: 1.5,
    notice: 9,
    speed: 2.8,
    weapon: 'fist',
  },
  guard: {
    name: '盾卫',
    hp: 100,
    damage: 18,
    cooldown: 1.45,
    reach: 1.8,
    notice: 14,
    speed: 2.8,
    weapon: 'sword',
    shield: 0.6,
  },
  swordsman: {
    name: '剑士',
    hp: 80,
    damage: 26,
    cooldown: 1.25,
    reach: 2,
    notice: 14,
    speed: 3,
    weapon: 'sword',
  },
  archer: {
    name: '弓手',
    hp: 60,
    damage: 18,
    cooldown: 1.8,
    reach: 32,
    notice: 36,
    speed: 3.1,
    weapon: 'bow',
    projectile: 'arrow',
    projectileSpeed: 24,
    standOff: 11,
  },
  doctor: {
    name: '医师',
    civilian: true,
    hp: 60,
    damage: 4,
    cooldown: 1.7,
    reach: 1.5,
    notice: 16,
    speed: 3,
    weapon: 'fist',
    standOff: 7,
    support: 'heal',
    supportRadius: 10,
    supportPower: 4,
  },
  mage: {
    name: '法师',
    hp: 60,
    damage: 20,
    cooldown: 2.2,
    reach: 24,
    notice: 28,
    speed: 2.8,
    weapon: 'staff',
    projectile: 'magic',
    projectileSpeed: 18,
    standOff: 9,
    splash: 3,
  },
  woodcutter: {
    name: '斧手',
    hp: 85,
    damage: 28,
    cooldown: 1.8,
    reach: 2,
    notice: 12,
    speed: 2.8,
    weapon: 'axe',
    splash: 2.6,
  },
  skirmisher: {
    name: '游侠',
    hp: 65,
    damage: 12,
    cooldown: 0.8,
    reach: 1.5,
    notice: 14,
    speed: 3.6,
    weapon: 'fist',
  },
  cook: {
    name: '厨师',
    civilian: true,
    hp: 65,
    damage: 6,
    cooldown: 1.5,
    reach: 1.5,
    notice: 14,
    speed: 2.8,
    weapon: 'fist',
    standOff: 5,
    support: 'encourage',
    supportRadius: 8,
    supportPower: 0.2,
  },
  smith: {
    name: '工匠',
    hp: 85,
    damage: 16,
    cooldown: 1.6,
    reach: 1.7,
    notice: 12,
    speed: 2.8,
    weapon: 'hammer',
    support: 'armour',
    supportRadius: 8,
    supportPower: 0.2,
  },
} as const satisfies Record<string, NpcJob>;
export type NpcJobKey = keyof typeof NPC_JOBS;

/** Seconds from an NPC starting its swing. Contact is shared by the simulation and the rig. */
export const NPC_SWINGS = {
  fist:   { contact: 0.24, end: 0.56, beat: 0.43 },
  sword:  { contact: 0.35, end: 0.74, beat: 0.53 },
  axe:    { contact: 0.43, end: 0.90, beat: 0.58 },
  hammer: { contact: 0.40, end: 0.84, beat: 0.54 },
  bow:    { contact: 0.46, end: 0.78, beat: 0.27 },
  staff:  { contact: 0.48, end: 0.88, beat: 0.60 },
} satisfies Record<NpcJob['weapon'], { contact: number; end: number; beat: number }>;

export function combatJobForModel(model: string): NpcJobKey {
  if (/Doctor|Cleric/.test(model)) return 'doctor';
  if (/Ranger/.test(model)) return 'archer';
  if (/knight|Knight/.test(model)) return 'guard';
  if (/Warrior|Soldier|Pirate/.test(model)) return 'swordsman';
  if (/mage|Witch|Wizard/.test(model)) return 'mage';
  if (/barbarian|Viking/.test(model)) return 'woodcutter';
  if (/Worker/.test(model)) return 'smith';
  if (/Chef/.test(model)) return 'cook';
  if (/rogue|Rogue|Ninja|Monk/.test(model)) return 'skirmisher';
  return 'villager';
}
