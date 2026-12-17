// Poetic, deterministic place names for wilderness regions and village subtitles in 弥澜.
import { BIOMES } from '@/content/biomes';
import { hashAt } from '../math/hash';
import { type Entrance, type Wilderness } from './generator';
import { isGrandHubCity } from '../planet/continent-gates';
import { aridityAt, treelineAt, waterKindAt } from './ecology-rules';

export interface WildernessPlace {
  /** Stable regional key so crossing into a new named region can trigger a title card once. */
  readonly key: string;
  /** Display name, e.g. "洄禾 · 清风原" or "赭泉 · 鸣沙海". */
  readonly name: string;
  /** Short poetic subtitle, e.g. "河谷平川". */
  readonly sub: string;
}

const REGION_SPAN = 480;

const PLAIN_PREFIX = ['清风', '青禾', '朝露', '碧川', '溪柳', '浅草', '白鹭', '疏影', '云水', '春涧'] as const;
const PLAIN_SUFFIX = ['原', '草野', '平川', '河谷', '坪'] as const;
const FOREST_PREFIX = ['苍梧', '翠微', '深松', '青杉', '听涛', '幽篁', '栖鹤', '碧荫', '浮岚', '古柏'] as const;
const FOREST_SUFFIX = ['林', '林海', '幽谷', '密林', '森野'] as const;
const MOUNTAIN_PREFIX = ['栖云', '浮岚', '青崖', '叠翠', '望海', '孤烟', '断霞', '苍岭', '听风', '云岫'] as const;
const MOUNTAIN_SUFFIX = ['岭', '山谷', '崖', '高地', '峰'] as const;
const SNOW_PREFIX = ['听雪', '寒岚', '素云', '飞霜', '玉峰', '琼台', '冰川', '皓雪'] as const;
const SNOW_SUFFIX = ['雪岭', '寒峰', '雪原', '冰巅'] as const;
const DESERT_PREFIX = ['鸣沙', '赤霞', '长风', '落日', '赭石', '流金', '孤烟', '瀚海', '苍漠', '红砂'] as const;
const DESERT_SUFFIX = ['沙原', '荒原', '戈壁', '沙海', '大漠'] as const;
const OASIS_PREFIX = ['椰影', '甘泉', '月牙', '金穗', '绿荫', '沙柳', '清渠', '枣林'] as const;
const OASIS_SUFFIX = ['绿洲', '河湾', '泉谷', '沃野'] as const;
const COAST_PREFIX = ['落霞', '听涛', '白鸥', '晴汐', '珊瑚', '浮光', '星潮', '碧湾'] as const;
const COAST_SUFFIX = ['沙湾', '海岸', '浅滩', '长滩'] as const;

const SUBS = {
  sea: ['海阔天空', '碧波万顷', '潮平岸阔'],
  coast: ['潮声拍岸', '海风拂沙', '浪卷白滩'],
  desert: ['黄沙漫漫', '大漠孤烟', '风沙起伏'],
  oasis: ['河绕绿洲', '棕影摇曳', '沙岸田畴'],
  snow: ['雪覆云巅', '银装素裹', '寒风凛冽'],
  mountain: ['层峦叠翠', '云雾缭绕', '山高水长'],
  forest: ['林深鸟鸣', '绿荫如海', '松风入耳'],
  plain: ['风吹草低', '河谷平川', '烟波田野'],
} as const;

const TOWN_SUBS = {
  desert: ['绿洲驿镇', '沙海商埠', '大漠泉乡', '红岩聚落', '风沙古镇'],
  alpine: ['云岭山镇', '雪麓聚落', '岚间石村', '翠微高寨', '松风山村'],
  coast: ['海湾渔镇', '灯火港村', '潮汐小埠', '听涛渔乡', '碧海岛村'],
  valley: ['烟火水乡', '炊烟古村', '河畔青镇', '稻香田舍', '溪谷人家', '林间小邑'],
  returned: ['巷有人声', '灶火又起', '炊烟复起', '夜灯复明'],
  ink: ['墨脉交汇', '墨脉轻鸣', '墨脉相连', '墨脉潮生'],
} as const;

function pick<T>(list: readonly T[], h: number): T {
  return list[h % list.length]!;
}

/** A peaceful origin takes precedence over an old save's completion flag. */
export function settlementKind(peaceful: boolean, completed: boolean) {
  return peaceful ? 'home' : completed ? 'returned' : 'ink';
}

/** Keep the same place name when control changes. Only the subtitle reflects the current inhabitants. */
export function townSubtitle(
  w: Wilderness,
  e: Entrance,
  peaceful: boolean,
  completed: boolean,
): string {
  const h = hashAt(w.seed, 'town-sub', e.seed);
  const region = w.planet?.region(e.x, e.z)?.name;
  const grand = isGrandHubCity(e.chunks);
  const kind = settlementKind(peaceful, completed);
  const hub = grand ? `${region ?? '弥澜'}大城 · ` : '';
  if (kind === 'ink') return `${hub}玄墨 · ${pick(TOWN_SUBS.ink, h)}`;
  if (kind === 'returned') return `${hub}明澜 · ${pick(TOWN_SUBS.returned, h)}${grand ? '（跨洲传送阵）' : ''}`;
  if (grand) return `${hub}明澜村落 · 跨洲传送阵`;
  const arid = aridityAt(w, e.x, e.z);
  const y = w.heightAt(e.x, e.z);
  const shore = w.planet?.shore(e.x, e.z) ?? Infinity;
  // Named for where the town actually stands, not for its continent's theme: a 落灯 town a
  // hundred kilometres inland is no fishing harbour, and a 枕岚 valley town is not a snow village.
  if (arid >= 0.4 || region === '赭泉') return '明澜 · ' + pick(TOWN_SUBS.desert, h);
  if (y > treelineAt(w, e.x, e.z) - 18) return '明澜 · ' + pick(TOWN_SUBS.alpine, h);
  if (shore < 260) return '明澜 · ' + pick(TOWN_SUBS.coast, h);
  return '明澜 · ' + pick(TOWN_SUBS.valley, h);
}

/** Named wilderness region at (x, z), stable across 480 m cells so names don't flicker while walking. */
export function wildernessPlaceAt(w: Wilderness, x: number, z: number): WildernessPlace {
  const rx = Math.floor(x / REGION_SPAN);
  const rz = Math.floor(z / REGION_SPAN);
  const h = hashAt(w.seed, 'wild-region', rx, rz);
  const continent = w.planet?.region(x, z)?.name;
  const prefixTag = continent ? `${continent} · ` : '';

  if (waterKindAt(w, x, z) === 'sea') {
    const ocean = w.planet?.ocean(x, z) ?? '弥澜';
    const name = `${ocean}海域`;
    return { key: `sea:${ocean}`, name, sub: pick(SUBS.sea, h) };
  }

  const shore = w.planet?.shore(x, z) ?? Infinity;
  const y = w.heightAt(x, z);
  const arid = aridityAt(w, x, z);
  const snowLine = treelineAt(w, x, z);

  let kind: keyof typeof SUBS;
  let local: string;
  if (shore <= 110) {
    kind = 'coast';
    local = `${pick(COAST_PREFIX, h)}${pick(COAST_SUFFIX, h >>> 5)}`;
  } else if (arid >= 0.45) {
    kind = 'desert';
    local = `${pick(DESERT_PREFIX, h)}${pick(DESERT_SUFFIX, h >>> 5)}`;
  } else if ((w.planet?.dryClimate(x, z) ?? 0) > 0.5) {
    // green, watered ground in dry country: the river's oasis
    kind = 'oasis';
    local = `${pick(OASIS_PREFIX, h)}${pick(OASIS_SUFFIX, h >>> 5)}`;
  } else if (y > snowLine - 6) {
    kind = 'snow';
    local = `${pick(SNOW_PREFIX, h)}${pick(SNOW_SUFFIX, h >>> 5)}`;
  } else {
    const biome = BIOMES[w.biomeAt(x, z)]?.key;
    if (biome === 'mountain') {
      kind = 'mountain';
      local = `${pick(MOUNTAIN_PREFIX, h)}${pick(MOUNTAIN_SUFFIX, h >>> 5)}`;
    } else if (biome === 'forest') {
      kind = 'forest';
      local = `${pick(FOREST_PREFIX, h)}${pick(FOREST_SUFFIX, h >>> 5)}`;
    } else {
      kind = 'plain';
      local = `${pick(PLAIN_PREFIX, h)}${pick(PLAIN_SUFFIX, h >>> 5)}`;
    }
  }

  return {
    key: `${continent ?? 'wild'}:${kind}:${rx},${rz}`,
    name: `${prefixTag}${local}`,
    sub: pick(SUBS[kind], h >>> 11),
  };
}
