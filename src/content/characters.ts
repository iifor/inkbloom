// The default player characters as data: names, fixed colours per part, and what a player may
// change (skin, hair, one accent colour). Shapes live in systems/figures/player-rig.ts. All
// characters share one hit box, so a look never changes how easy someone is to hit.
// design: docs/game-design.md section 11.3
import { CREW_CHARACTERS } from './crew-characters';
import { PACK_CHARACTERS, SPACE_CHARACTERS, type PackCharacterKey } from './quaternius-characters';
import { type ColorKey, color } from './palette';

export const SKIN_TONES = ['skinLight', 'skinWarm', 'skinDeep'] as const satisfies readonly ColorKey[];
export const SKIN_NAMES = ['浅', '暖', '深'] as const;
export const HAIR_COLORS = ['charcoal', 'brown', 'sand', 'cream'] as const satisfies readonly ColorKey[];
export const HAIR_NAMES = ['炭灰', '栗棕', '沙土', '米白'] as const;
export const COAT_COLORS = [
  'cream',
  'teal',
  'red',
  'blue',
  'green',
  'orange',
  'purple',
  'sky',
  'pink',
  'yellow',
  'charcoal',
  'brown',
] as const satisfies readonly ColorKey[];
export const PANTS_COLORS = [
  'charcoal',
  'blue',
  'brown',
  'bark',
  'sand',
  'cream',
  'teal',
  'green',
  'purple',
  'red',
] as const satisfies readonly ColorKey[];
export const BOOTS_COLORS = [
  'bark',
  'brown',
  'charcoal',
  'sand',
  'cream',
  'red',
  'teal',
  'yellow',
] as const satisfies readonly ColorKey[];

export type CharacterKey =
  | 'yanzhou'
  | 'zhutang'
  | 'courier'
  | 'knight'
  | 'mason'
  | 'apprentice'
  | 'ranger'
  | 'boatman'
  | 'gardener'
  | 'beach'
  | 'casual'
  | 'casual2'
  | 'farmer'
  | 'king'
  | 'punk'
  | 'spacesuit'
  | 'suit'
  | 'swat'
  | 'worker'
  | 'witch'
  | 'women-adventurer'
  | 'women-casual'
  | 'women-formal'
  | 'women-medieval'
  | 'women-punk'
  | 'women-scifi'
  | 'women-soldier'
  | 'women-suit'
  | 'women-worker'
  | PackCharacterKey
  | (typeof SPACE_CHARACTERS)[number]['key']
  | (typeof CREW_CHARACTERS)[number]['key'];

/** How one player looks: a character plus the colours they picked. */
export interface Look {
  readonly character: CharacterKey;
  /** Absent in older saves. The two original roles remain the defaults. */
  readonly profession?: import('./player-model-roster').HeroClass;
  /** Index into SKIN_TONES. */
  readonly skin: number;
  /** Index into HAIR_COLORS. */
  readonly hair: number;
  /** Palette index for the outfit accent. */
  readonly accent: number;
  /** Optional palette index overrides for upper garment, lower garment, and footwear. */
  readonly coat?: number;
  readonly pants?: number;
  readonly boots?: number;
}

export interface CharacterDef {
  readonly key: CharacterKey;
  readonly name: string;
  /** Imported outfit file. KayKit roles use the kaykit: prefix. */
  readonly model?: string;
  /** One line for the character select screen. */
  readonly blurb: string;
  /** The parts that keep their colour whatever the player picks. */
  readonly colors: Readonly<Record<string, ColorKey>>;
  readonly defaults: { readonly skin: number; readonly hair: number; readonly accent: ColorKey };
}

/** Parts every character has: eyes and cheeks. */
export const FACE_COLORS = { eye: 'charcoal', blush: 'pink' } as const satisfies Record<string, ColorKey>;

export const PLAYER_PACK_NAMES = {
  classic: '原有角色',
  animated: 'Quaternius 动画角色包',
  rpg: 'Quaternius RPG 角色包',
  space: 'Quaternius 太空探险包',
  pirate: 'Quaternius 海盗包',
  kenney: 'Kenney 迷你人物包',
  outbreak: 'Quaternius 幸存者包',
  sushi: 'Quaternius 寿司店角色包',
  cube: 'Quaternius 方块世界包',
  cyber: 'Quaternius 赛博朋克包',
  platformer: 'Quaternius 平台冒险包',
} as const;

export const CHARACTERS = [
  { key: 'yanzhou', name: '砚舟', model: 'inkbloom/Yanzhou', blurb: '化形为枝角墨兽涌潮',
    colors: { coat: 'teal', trousers: 'charcoal', boots: 'brown' },
    defaults: { skin: 1, hair: 0, accent: 'orange' } },
  { key: 'zhutang', name: '朱棠', model: 'inkbloom/Zhutang', blurb: '化形为三尾墨兽绯翎',
    colors: { coat: 'red', trousers: 'charcoal', boots: 'brown' },
    defaults: { skin: 0, hair: 1, accent: 'teal' } },
  { key: 'knight', name: '守卫', model: 'kaykit:knight', blurb: '披甲执勤的明澜守卫',
    colors: { coat: 'charcoal', trousers: 'blue', boots: 'brown' },
    defaults: { skin: 0, hair: 0, accent: 'blue' } },
  {
    key: 'courier',
    name: '信使',
    model: 'adventurer',
    blurb: '背着旅行包，穿梭于各地村庄之间',
    colors: { coat: 'limewash', trousers: 'charcoal', boots: 'brown', bag: 'brown', plane: 'cream' },
    defaults: { skin: 0, hair: 1, accent: 'teal' },
  },
  {
    key: 'mason',
    name: '石匠',
    model: 'kaykit:barbarian',
    blurb: 'KayKit 村民 · 厚实护腕、皮革装束，常年在石料间忙碌',
    colors: {
      coat: 'limewash',
      overalls: 'sky',
      trousers: 'sky',
      boots: 'brown',
      pouch: 'brown',
      lamp: 'cream',
    },
    defaults: { skin: 2, hair: 0, accent: 'yellow' },
  },
  {
    key: 'apprentice',
    name: '学徒',
    model: 'kaykit:mage',
    blurb: 'KayKit 村民 · 身穿长袍，跟着师傅研习灵术',
    colors: {
      coat: 'limewash',
      trousers: 'charcoal',
      boots: 'brown',
      belt: 'brown',
    },
    defaults: { skin: 1, hair: 0, accent: 'purple' },
  },
  {
    key: 'ranger',
    name: '巡林人',
    model: 'kaykit:rogue-hooded',
    blurb: 'KayKit 村民 · 兜帽与短披风，熟悉林间的小路',
    colors: { coat: 'teal', vest: 'brown', trousers: 'sand', boots: 'brown', band: 'brown', goggles: 'sky' },
    defaults: { skin: 0, hair: 2, accent: 'orange' },
  },
  {
    key: 'boatman',
    name: '船夫',
    model: 'kaykit:rogue',
    blurb: 'KayKit 村民 · 轻装短衣，在河岸与渡口往返',
    colors: {
      coat: 'limewash',
      trousers: 'charcoal',
      boots: 'brown',
      hat: 'sand',
      rope: 'brown',
      towel: 'cream',
    },
    defaults: { skin: 1, hair: 0, accent: 'blue' },
  },
  {
    key: 'gardener',
    name: '园丁',
    model: 'kaykit:rogue',
    blurb: 'KayKit 村民 · 绿色轻装，照料村里的花草',
    colors: {
      coat: 'limewash',
      trousers: 'brown',
      boots: 'brown',
      hat: 'sand',
      petal: 'pink',
      bud: 'yellow',
    },
    defaults: { skin: 0, hair: 1, accent: 'green' },
  },
  {
    key: 'beach',
    name: '海滨旅人',
    model: 'beach',
    blurb: '短裤与凉鞋，轻装走过海岸',
    colors: { coat: 'cream', trousers: 'red', boots: 'sand' },
    defaults: { skin: 1, hair: 1, accent: 'red' },
  },
  {
    key: 'casual',
    name: '街头青年',
    model: 'casual',
    blurb: '宽松上衣、牛仔裤和运动鞋',
    colors: { coat: 'purple', trousers: 'blue', boots: 'cream' },
    defaults: { skin: 0, hair: 0, accent: 'purple' },
  },
  {
    key: 'casual2',
    name: '休闲旅人',
    model: 'casual2',
    blurb: '衬衣、长裤，随性出门',
    colors: { coat: 'cream', trousers: 'blue', boots: 'sand' },
    defaults: { skin: 1, hair: 1, accent: 'red' },
  },
  {
    key: 'farmer',
    name: '农夫',
    model: 'farmer',
    blurb: '草帽、背带裤和工作靴',
    colors: { coat: 'limewash', trousers: 'blue', boots: 'bark' },
    defaults: { skin: 1, hair: 1, accent: 'blue' },
  },
  {
    key: 'king',
    name: '国王',
    model: 'king',
    blurb: '王冠、铠甲与披风',
    colors: { coat: 'blue', trousers: 'charcoal', boots: 'bark' },
    defaults: { skin: 0, hair: 3, accent: 'blue' },
  },
  {
    key: 'punk',
    name: '朋克',
    model: 'punk',
    blurb: '醒目发型、皮衣和长靴',
    colors: { coat: 'ink', trousers: 'blue', boots: 'ink' },
    defaults: { skin: 0, hair: 1, accent: 'red' },
  },
  {
    key: 'spacesuit',
    name: '宇航员',
    model: 'spacesuit',
    blurb: '密封头盔与厚实太空服',
    colors: { coat: 'cream', trousers: 'teal', boots: 'charcoal' },
    defaults: { skin: 0, hair: 0, accent: 'orange' },
  },
  {
    key: 'suit',
    name: '绅士',
    model: 'suit',
    blurb: '整齐西装、领带与皮鞋',
    colors: { coat: 'charcoal', trousers: 'charcoal', boots: 'ink' },
    defaults: { skin: 0, hair: 0, accent: 'blue' },
  },
  {
    key: 'swat',
    name: '特勤',
    model: 'swat',
    blurb: '头盔、护目镜与战术装备',
    colors: { coat: 'charcoal', trousers: 'charcoal', boots: 'ink' },
    defaults: { skin: 1, hair: 0, accent: 'charcoal' },
  },
  {
    key: 'worker',
    name: '工人',
    model: 'worker',
    blurb: '安全帽、反光背心和工具腰带',
    colors: { coat: 'sand', trousers: 'bark', boots: 'ink' },
    defaults: { skin: 1, hair: 1, accent: 'orange' },
  },
  {
    key: 'witch',
    name: '游历女巫',
    model: 'witch',
    blurb: '戴着尖帽，沿途探访各地的遗迹',
    colors: { coat: 'purple', trousers: 'bark', boots: 'brown' },
    defaults: { skin: 1, hair: 0, accent: 'purple' },
  },
  {
    key: 'women-adventurer',
    model: 'women-adventurer',
    name: '女冒险家',
    blurb: '旅行皮靴和绿色短衫，适合长途跋涉',
    colors: { coat: 'green', trousers: 'charcoal', boots: 'brown' },
    defaults: { skin: 1, hair: 1, accent: 'green' },
  },
  {
    key: 'women-casual',
    model: 'women-casual',
    name: '街头旅人',
    blurb: '橙色休闲装与运动鞋',
    colors: { coat: 'orange', trousers: 'charcoal', boots: 'brown' },
    defaults: { skin: 0, hair: 2, accent: 'orange' },
  },
  {
    key: 'women-formal',
    model: 'women-formal',
    name: '礼服宾客',
    blurb: '亮色礼服配金色饰物',
    colors: { coat: 'green', trousers: 'charcoal', boots: 'brown' },
    defaults: { skin: 1, hair: 1, accent: 'green' },
  },
  {
    key: 'women-medieval',
    model: 'women-medieval',
    name: '古镇旅人',
    blurb: '皮革束腰与长靴',
    colors: { coat: 'cream', trousers: 'charcoal', boots: 'brown' },
    defaults: { skin: 1, hair: 1, accent: 'cream' },
  },
  {
    key: 'women-punk',
    model: 'women-punk',
    name: '朋克乐手',
    blurb: '粉色装饰与深色皮衣',
    colors: { coat: 'pink', trousers: 'charcoal', boots: 'brown' },
    defaults: { skin: 0, hair: 0, accent: 'pink' },
  },
  {
    key: 'women-scifi',
    model: 'women-scifi',
    name: '星际技师',
    blurb: '蓝色护甲与金属部件',
    colors: { coat: 'sky', trousers: 'charcoal', boots: 'brown' },
    defaults: { skin: 0, hair: 0, accent: 'sky' },
  },
  {
    key: 'women-soldier',
    model: 'women-soldier',
    name: '女侦察兵',
    blurb: '战术制服与深色护具',
    colors: { coat: 'teal', trousers: 'charcoal', boots: 'brown' },
    defaults: { skin: 1, hair: 1, accent: 'teal' },
  },
  {
    key: 'women-suit',
    model: 'women-suit',
    name: '女办事员',
    blurb: '深色西装与浅色衬衣',
    colors: { coat: 'cream', trousers: 'charcoal', boots: 'brown' },
    defaults: { skin: 0, hair: 2, accent: 'cream' },
  },
  {
    key: 'women-worker',
    model: 'women-worker',
    name: '女工程师',
    blurb: '安全帽与反光背心',
    colors: { coat: 'orange', trousers: 'charcoal', boots: 'brown' },
    defaults: { skin: 1, hair: 1, accent: 'orange' },
  },
  ...[...PACK_CHARACTERS, ...SPACE_CHARACTERS, ...CREW_CHARACTERS].map(({ key, name }) => ({
    key,
    name,
    model: key,
    blurb: PLAYER_PACK_NAMES[playerPack(key)],
    colors: { coat: 'cream', trousers: 'charcoal', boots: 'bark' } as const,
    defaults: { skin: 0, hair: 0, accent: 'teal' } as const,
  })),
] as const satisfies readonly CharacterDef[];

export function playerPack(key: CharacterKey): keyof typeof PLAYER_PACK_NAMES {
  const prefix = key.split('/')[0]!;
  return Object.hasOwn(PLAYER_PACK_NAMES, prefix) ? (prefix as keyof typeof PLAYER_PACK_NAMES) : 'classic';
}

export const CHARACTER_KEYS: readonly CharacterKey[] = CHARACTERS.map((c) => c.key);

export function characterDef(key: CharacterKey): CharacterDef {
  return CHARACTERS.find((c) => c.key === key)!;
}

export function characterModel(key: CharacterKey): string | undefined {
  // Native duo actors have no modular courier skeleton or sleeve rig.
  const model = characterDef(key).model;
  return model?.startsWith('inkbloom/') ? undefined : model;
}

export function characterModelPath(key: CharacterKey): string | undefined {
  const model = characterDef(key).model;
  if (!model) return undefined;
  if (model.startsWith('inkbloom/')) return `models/${model}.glb`;
  if (key.startsWith('kenney/')) return `models/kenney/players/${key.slice(7)}.glb`;
  if (playerPack(key) !== 'classic') return `models/quaternius/players/${model}.glb`;
  return model.startsWith('kaykit:')
    ? `models/kaykit/player-${model.slice(7)}.glb`
    : `models/quaternius/modular-${model}.glb`;
}

/** A character with its default colours. */
export function defaultLook(key: CharacterKey): Look {
  const d = characterDef(key).defaults;
  return { character: key, skin: d.skin, hair: d.hair, accent: color(d.accent) };
}
