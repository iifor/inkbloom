import { humanPlayerModel, PLAYER_MODEL_ROSTER } from './player-model-roster';

export type ModelKey = (typeof PLAYER_MODEL_ROSTER)[keyof typeof PLAYER_MODEL_ROSTER][number]['key'];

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
  rogue: { name: '轻装劈击', clip: '1H_Melee_Attack_Chop', kind: 'melee', hp: 100, damage: 25, range: 2.3, interval: 1.07 },
  barbarian: { name: '重劈', clip: '1H_Melee_Attack_Chop', kind: 'melee', hp: 115, damage: 34, range: 2.4, interval: 1.45 },
  knight: { name: '守卫劈斩', clip: '1H_Melee_Attack_Chop', kind: 'melee', hp: 130, damage: 24, range: 2.5, interval: 1.20 },
  'animated/BaseCharacter': { name: '直拳', clip: 'Punch', kind: 'melee', hp: 110, damage: 20, range: 1.7, interval: 0.80 },
  'rpg/Cleric': { name: '法杖敲击', clip: 'Staff_Attack', kind: 'melee', hp: 105, damage: 21, range: 2.8, interval: 0.95 },
  'rpg/Ranger': { name: '射箭', clip: 'Bow_Shoot', kind: 'ranged', hp: 85, damage: 22, range: 30, interval: 1.15 },
  mage: { name: '单手射击', clip: '1H_Ranged_Shoot', kind: 'ranged', hp: 90, damage: 17, range: 16, interval: 1.07 },
  'rogue-hooded': { name: '近身劈砍', clip: '1H_Melee_Attack_Chop', kind: 'melee', hp: 105, damage: 27, range: 2.1, interval: 1.07 },
  'rpg/Rogue': { name: '匕首突刺', clip: 'Dagger_Attack', kind: 'melee', hp: 95, damage: 20, range: 1.9, interval: 0.75 },
  'rpg/Warrior': { name: '长剑斩击', clip: 'Sword_Attack', kind: 'melee', hp: 125, damage: 27, range: 2.7, interval: 1.15 },
  'rpg/Wizard': { name: '法杖施法', clip: 'Spell1', kind: 'ranged', hp: 85, damage: 24, range: 24, interval: 1.35 },
} satisfies Record<ModelKey, RoleAttack>;

export type MoveVariant = 'follow' | 'alternate' | 'heavy' | 'alternateHeavy';
export const HEAVY_POWER = 1.65;
/** Total hold time from button-down, including the aiming window after full charge. */
export const MAX_CHARGE_SECONDS = 2;
export const chargeSeconds = (kind: RoleAttack['kind']) => kind === 'melee' ? 0.75 : 1.20;
export const isHeavy = (v?: MoveVariant) => v === 'heavy' || v === 'alternateHeavy';
export const isAlternate = (v?: MoveVariant) => v === 'alternate' || v === 'alternateHeavy';

const followClips: Partial<Record<ModelKey, string>> = {
  'rpg/Rogue': 'Dagger_Attack2',
  'rpg/Warrior': 'Sword_Attack2',
  'rpg/Wizard': 'Spell2',
};

export function canFollow(model: ModelKey): boolean { return !!followClips[model]; }

export function roleMove(model: ModelKey, variant?: MoveVariant): RoleAttack | undefined {
  const main = ROLE_ATTACKS[model];
  if (!variant) return main;
  if (isHeavy(variant)) {
    const base = isAlternate(variant) ? roleMove(model, 'alternate') : main;
    return base && { ...base, clip: isAlternate(variant) ? base.clip : followClips[model] ?? base.clip, damage: base.damage * HEAVY_POWER };
  }
  if (variant === 'follow') {
    const clip = followClips[model];
    return clip ? { ...main, clip } : undefined;
  }
  if (model === 'rpg/Cleric')
    return { ...main, name: '法杖施法', clip: 'Spell1', kind: 'ranged', range: 16 };
  if (model === 'rpg/Wizard')
    return { ...main, name: '法杖敲击', clip: 'Staff_Attack', kind: 'melee', range: 2.8 };
  return undefined;
}

export type ControlEntry = [keys: string, action: string, detail?: string];

export function roleControlEntries(model: ModelKey): ControlEntry[] {
  const main = ROLE_ATTACKS[model];
  const alt = roleMove(model, 'alternate');
  const detail = model === 'rpg/Ranger' ? `按住拉弓，松开或满 ${MAX_CHARGE_SECONDS} 秒放箭`
    : canFollow(model) ? '两段连击' : undefined;
  const rows: ControlEntry[] = [[attackBinding(main).label + ' / 左键', main.name, detail]];
  if (alt) {
    rows[0] = [attackBinding(main).label, '选用' + main.name];
    rows.push([attackBinding(alt).label, '选用' + alt.name], ['左键', '当前招式普通攻击']);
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

export function humanAttack(look: string | undefined) {
  const model = humanPlayerModel(look ?? '');
  return model && ROLE_ATTACKS[model.key];
}
