import { heroCombatKey, humanPlayerModel, PLAYER_MODEL_ROSTER, NPC_MODEL_ROSTER, type HeroCombatKey, type HeroSelection } from './player-model-roster';

type RosterKey<T> = T extends readonly { key: infer K }[] ? K : never;
export type ModelKey = HeroCombatKey | RosterKey<(typeof NPC_MODEL_ROSTER)[keyof typeof NPC_MODEL_ROSTER]> | (typeof PLAYER_MODEL_ROSTER)[keyof typeof PLAYER_MODEL_ROSTER][number]['key'];

interface RoleAttack {
  name: string;
  clip: string;
  kind: 'melee' | 'ranged';
  hp: number;
  damage: number;
  range: number;
  /** Seconds per attack, including recovery. */
  interval: number;
}

export const ROLE_ATTACKS = {
  'inkbloom/Yanzhou': { name: '断浪斩', clip: 'Sword_Slash', kind: 'melee', hp: 100, damage: 25, range: 2.3, interval: 0.92 },
  'inkbloom/Zhutang': { name: '绯星', clip: 'Shoot_1_Hand', kind: 'ranged', hp: 90, damage: 20, range: 24, interval: 1.0 },
  assassin: { name: '疾刺', clip: 'Punch', kind: 'melee', hp: 85, damage: 15, range: 1.9, interval: 0.61 },
  archer: { name: '流矢', clip: 'Shoot_1_Hand', kind: 'ranged', hp: 85, damage: 18, range: 32, interval: 0.84 },
  yongchao: { name: '踏浪', clip: 'Attack', kind: 'melee', hp: 105, damage: 27, range: 2.1, interval: 0.94 },
  feiling: { name: '绯焰', clip: 'Attack', kind: 'ranged', hp: 90, damage: 17, range: 16, interval: 0.94 },
  rogue: { name: '流风横斩', clip: '1H_Melee_Attack_Chop', kind: 'melee', hp: 100, damage: 25, range: 2.3, interval: 1.07 },
  barbarian: { name: '撼地重劈', clip: '1H_Melee_Attack_Chop', kind: 'melee', hp: 115, damage: 34, range: 2.4, interval: 1.45 },
  knight: { name: '盾卫斩', clip: '1H_Melee_Attack_Chop', kind: 'melee', hp: 130, damage: 24, range: 2.5, interval: 1.20 },
  'animated/BaseCharacter': { name: '震退拳', clip: 'Punch', kind: 'melee', hp: 110, damage: 20, range: 1.7, interval: 0.80 },
  'rpg/Cleric': { name: '法杖敲击', clip: 'Staff_Attack', kind: 'melee', hp: 105, damage: 21, range: 2.8, interval: 0.95 },
  'rpg/Ranger': { name: '逐风箭', clip: 'Bow_Shoot', kind: 'ranged', hp: 85, damage: 22, range: 30, interval: 1.15 },
  mage: { name: '连锁雷印', clip: 'Interact', kind: 'ranged', hp: 90, damage: 17, range: 16, interval: 1.07 },
  'rogue-hooded': { name: '汲影斩', clip: '1H_Melee_Attack_Chop', kind: 'melee', hp: 105, damage: 27, range: 2.1, interval: 1.07 },
  'rpg/Rogue': { name: '双闪突刺', clip: 'Dagger_Attack', kind: 'melee', hp: 95, damage: 20, range: 1.9, interval: 0.75 },
  'rpg/Warrior': { name: '烈焰横扫', clip: 'Sword_Attack', kind: 'melee', hp: 125, damage: 27, range: 2.7, interval: 1.15 },
  'rpg/Wizard': { name: '星陨法阵', clip: 'Spell1', kind: 'ranged', hp: 85, damage: 24, range: 24, interval: 1.35 },
} satisfies Record<ModelKey, RoleAttack>;

export type MoveVariant = 'follow' | 'alternate' | 'heavy' | 'alternateHeavy';
export const HEAVY_POWER = 1.65;
/** Total hold time from button-down, including the aiming window after full charge. */
export const MAX_CHARGE_SECONDS = 2;
export const chargeSeconds = (kind: RoleAttack['kind']) => kind === 'melee' ? 0.75 : 1.20;
export const isHeavy = (v?: MoveVariant) => v === 'heavy' || v === 'alternateHeavy';
export const isAlternate = (v?: MoveVariant) => v === 'alternate' || v === 'alternateHeavy';

// Rig selection stays independent of the combat loadout.
export const LANDSCAPE_WARD = 16;
interface Profession {
  name: string;
  weapon: string;
  specialty: string;
  chargedEffect: string;
  heavyPower?: number;
  follow: Pick<RoleAttack, 'name' | 'clip' | 'damage'>;
  heavy: string;
}

const professions: Record<HeroCombatKey, Profession> = {
  'inkbloom/Yanzhou': {
    name: '剑士', weapon: '长剑', specialty: '近战 · 击退与护盾',
    chargedEffect: `扩大横扫范围，获得 ${LANDSCAPE_WARD} 点对怪护盾，持续 2 秒`,
    follow: { name: '回锋', clip: 'Punch', damage: 29 }, heavy: '山河印',
  },
  'inkbloom/Zhutang': {
    name: '法师', weapon: '法杖', specialty: '远程 · 范围绽放',
    chargedEffect: '在落点绽放，波及附近至多 4 个目标',
    follow: { name: '飞花', clip: 'Shoot_1_Hand', damage: 20 }, heavy: '百花绽',
  },
  assassin: {
    name: '刺客', weapon: '双刃', specialty: '近战 · 快速连击',
    heavyPower: 2.8, chargedEffect: '集中突击，对正前方目标造成 2.8 倍伤害',
    follow: { name: '掠影', clip: 'Sword_Slash', damage: 22 }, heavy: '破影',
  },
  archer: {
    name: '弓箭手', weapon: '长弓', specialty: '远程 · 远距追击',
    chargedEffect: '在落点激起冲击波，波及附近至多 2 个目标',
    follow: { name: '连珠', clip: 'Shoot_1_Hand', damage: 22 }, heavy: '穿云',
  },
};

export function heroProfession(model: ModelKey): Profession | undefined {
  return Object.prototype.hasOwnProperty.call(professions, model) ? professions[model as HeroCombatKey] : undefined;
}

/** Grace time after the opener recovers. Shared by the tool and the host. */
export const FOLLOW_WINDOW = 0.45;

const followClips: Partial<Record<ModelKey, string>> = {
  'rpg/Rogue': 'Dagger_Attack2',
  'rpg/Warrior': 'Sword_Attack2',
  'rpg/Wizard': 'Spell2',
};

export function canFollow(model: ModelKey): boolean { return !!heroProfession(model) || !!followClips[model]; }

export function roleMove(model: ModelKey, variant?: MoveVariant): RoleAttack | undefined {
  const main = ROLE_ATTACKS[model];
  if (!variant) return main;
  const profession = heroProfession(model);
  if (profession) {
    if (variant === 'follow') return { ...main, ...profession.follow };
    if (variant === 'heavy') return { ...main, name: profession.heavy, damage: main.damage * (profession.heavyPower ?? HEAVY_POWER) };
    return undefined;
  }
  if (isHeavy(variant)) {
    const base = isAlternate(variant) ? roleMove(model, 'alternate') : main;
    return base && { ...base, clip: isAlternate(variant) ? base.clip : followClips[model] ?? base.clip, damage: base.damage * HEAVY_POWER };
  }
  if (variant === 'follow') {
    const clip = followClips[model];
    return clip ? { ...main, clip, damage: main.damage * (model === 'rpg/Rogue' ? 1.3 : 1) } : undefined;
  }
  if (model === 'rpg/Cleric')
    return { ...main, name: '圣光护印', clip: 'Spell1', kind: 'ranged', range: 16 };
  if (model === 'rpg/Wizard')
    return { ...main, name: '法杖敲击', clip: 'Staff_Attack', kind: 'melee', range: 2.8 };
  return undefined;
}

/** Only local monster damage consumes wards. Outdoor duels retain their normalized HP rules. */
export function wardFor(model: ModelKey, variant?: MoveVariant) {
  if (model === 'inkbloom/Yanzhou' && variant === 'heavy') return LANDSCAPE_WARD;
  if (model === 'knight' && isHeavy(variant)) return 18;
  if (model === 'rpg/Cleric' && isAlternate(variant)) return isHeavy(variant) ? 14 : 7;
  return 0;
}

export function meleeAngle(model: ModelKey, variant?: MoveVariant) {
  switch (model) {
    case 'inkbloom/Yanzhou': return variant === 'heavy' ? 1.42 : variant === 'follow' ? 0.75 : 1.05;
    case 'assassin': return variant === 'heavy' ? 0.56 : variant === 'follow' ? 1.02 : 0.68;
    case 'rogue': return isHeavy(variant) ? 1.48 : 1.12;
    case 'barbarian': return 0.65;
    case 'animated/BaseCharacter': return 0.72;
    case 'rpg/Warrior': return isHeavy(variant) ? 1.48 : 1.18;
    case 'rpg/Rogue': return 0.78;
    default: return 0.85;
  }
}

export const ROLE_TRAITS = {
  'inkbloom/Yanzhou': '横扫后以回锋击退墨怪',
  assassin: '快速衔接双刃，第二击伤害提高',
  archer: '远距连射，第二击伤害提高',
  'inkbloom/Zhutang': '远程点射，第二击在落点绽开',
  yongchao: '近身扑击',
  feiling: '墨焰在相邻目标间传递，最多命中 3 人，蓄力 5 人',
  rogue: '大范围横斩，蓄力扩大扇面',
  barbarian: '集中重劈，蓄力大幅击退怪物',
  knight: '蓄力获得 18 点护盾，抵挡怪物伤害 2 秒',
  'animated/BaseCharacter': '快速出拳，近身震退怪物',
  'rpg/Cleric': '近身快速敲击',
  'rpg/Ranger': `远程单体，按住拉弓，松开或满 ${MAX_CHARGE_SECONDS} 秒放箭`,
  mage: '雷电依次跳向附近敌人，最多命中 3 人，蓄力 5 人',
  'rogue-hooded': '命中 NPC 获得 6 点护盾，蓄力 12 点，持续 1.5 秒',
  'rpg/Rogue': '两段连击，第二击伤害提高 30%',
  'rpg/Warrior': '两段横扫，最多命中 3 人，蓄力 5 人',
  'rpg/Wizard': '命中目标或地面展开法阵，半径 2.6 米，蓄力 4 米',
} satisfies Record<ModelKey, string>;

export type ControlEntry = [keys: string, action: string, detail?: string];

export function roleControlEntries(model: ModelKey): ControlEntry[] {
  const main = ROLE_ATTACKS[model];
  const alt = roleMove(model, 'alternate');
  const detail = ROLE_TRAITS[model];
  const profession = heroProfession(model);
  if (profession) {
    const effect = profession.chargedEffect;
    return [
      [attackBinding(main).label + ' / 左键', main.name + ' → ' + profession.follow.name, '连按或按住，' + detail],
      ['按住右键', profession.heavy, `蓄力 ${chargeSeconds(main.kind)} 秒后松开，${effect}。按满 ${MAX_CHARGE_SECONDS} 秒自动出招`],
    ];
  }
  const rows: ControlEntry[] = [[attackBinding(main).label + ' / 左键', main.name, detail]];
  if (alt) {
    rows[0] = [attackBinding(main).label, '选用' + main.name, detail];
    rows.push([attackBinding(alt).label, '选用' + alt.name,
      model === 'rpg/Cleric' ? '远程圣印，获得 7 点对怪护盾，蓄力 14 点' : '近身防卫'], ['左键', '当前招式普通攻击']);
  }
  rows.push(['按住右键', alt ? '当前招式强化攻击' : main.kind === 'melee' ? '蓄力重击' : model === 'rpg/Ranger' ? '强力射箭' : '强化施法',
    `蓄满后松开，或按满 ${MAX_CHARGE_SECONDS} 秒自动出招`]);
  return rows;
}

export function roleControls(model: ModelKey): [string, string][] {
  return roleControlEntries(model).map(([keys, action, detail]) => [keys, detail ? `${action}（${detail}）` : action]);
}

const ATTACK_BINDINGS = {
  melee: { action: 'roleMelee', label: 'V' },
  ranged: { action: 'roleRanged', label: 'B' },
} as const;

export function attackBinding(attack: Pick<RoleAttack, 'kind'>) {
  return ATTACK_BINDINGS[attack.kind];
}

export function humanAttack(look: string | HeroSelection | undefined) {
  if (typeof look === 'string') {
    const model = humanPlayerModel(look);
    return model && ROLE_ATTACKS[model.key];
  }
  return look && humanPlayerModel(look.character) ? ROLE_ATTACKS[heroCombatKey(look)] : undefined;
}
