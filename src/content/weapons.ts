// Weapons as data. The weapon slot holds every weapon owned; Q/R (or the wheel) cycles them and
// G uses the current weapon's skill. Saves store weapon keys, so keys must never change.
// design: section 8 (tools replace classes; each weapon carries the old class skill)
import { color } from './palette';

export type WeaponKind = 'gun' | 'melee' | 'launcher';

export type Unlock =
  | { readonly kind: 'start' }
  | { readonly kind: 'milestone'; readonly id: string; readonly text: string }
  | { readonly kind: 'level'; readonly level: number; readonly text: string }
  | { readonly kind: 'restored'; readonly count: number; readonly text: string };

export interface SkillDef {
  readonly name: string;
  readonly cooldown: number;
  readonly help: string;
}

/** How a shot looks and feels in hand. Pure presentation: no effect on damage or aim. */
export interface ShotLook {
  /** Muzzle position in the viewmodel's own space (metres). */
  readonly muzzle: readonly [number, number, number];
  /** Muzzle flash size; 0 for none. */
  readonly flash: number;
  /** Viewmodel kick per shot (1 = rifle). */
  readonly recoil: number;
  /** The visible bullet, flying from the muzzle to where the shot landed. Hits are instant. */
  readonly tracer?: {
    /** Metres per second; slower reads as heavier and is easier to see. */
    readonly speed: number;
    /** Streak length and thickness, metres. */
    readonly length: number;
    readonly width: number;
    readonly color: number;
  };
}

export interface WeaponDef {
  readonly key: string;
  readonly name: string;
  readonly kind: WeaponKind;
  readonly damage: number;
  /** Seconds between attacks. */
  readonly interval: number;
  /** 0 = no magazine (melee). */
  readonly magazine: number;
  readonly reload: number;
  readonly range: number;
  readonly spread: number;
  /** Launcher: blast radius. Melee: half-angle of the swing, radians. */
  readonly area: number;
  readonly skill: SkillDef;
  readonly unlock: Unlock;
  /** Viewmodel: main and accent colours. */
  readonly look: readonly [number, number];
  readonly shot?: ShotLook;
  /** Against other players (the arena), out of 100 health; `head` multiplies a head hit.
   * Growth does not raise it, so a newcomer and a veteran hit as hard. design: 9.3 */
  readonly pvp: { readonly damage: number; readonly head: number };
}

export const WEAPONS = [
  {
    key: 'rifle',
    name: '流彩弩',
    kind: 'gun',
    damage: 20,
    interval: 0.11,
    magazine: 24,
    reload: 1.3,
    range: 120,
    spread: 0.012,
    area: 0,
    skill: { name: '踏浪步', cooldown: 7, help: '向移动方向掠影闪避，凝聚 4 秒水幕护盾' },
    unlock: { kind: 'start' },
    pvp: { damage: 9, head: 1.5 },
    look: [color('charcoal'), color('brown')],
    shot: {
      muzzle: [0, 0.003, -0.63],
      flash: 1,
      recoil: 1,
      tracer: { speed: 320, length: 3.5, width: 0.02, color: color('sky') },
    },
  },
  {
    key: 'katana',
    name: '青锋笔刃',
    kind: 'melee',
    damage: 38,
    interval: 0.42,
    magazine: 0,
    reload: 0,
    range: 2.8,
    spread: 0,
    area: 0.9,
    skill: { name: '破墨斩', cooldown: 6, help: '向前疾掠 9 米，斩破沿途墨怪' },
    unlock: { kind: 'milestone', id: 'first-block', text: '第一次让街区重现色彩' },
    pvp: { damage: 28, head: 1 },
    look: [color('cream'), color('red')],
  },
  {
    key: 'sniper',
    name: '惊鸿长弓',
    kind: 'gun',
    damage: 90,
    interval: 1.1,
    magazine: 5,
    reload: 2,
    range: 220,
    spread: 0.001,
    area: 0,
    skill: { name: '凝神一箭', cooldown: 10, help: '4 秒内伤害 ×1.5，视野凝远' },
    unlock: { kind: 'level', level: 3, text: '升到 3 级' },
    pvp: { damage: 55, head: 2 },
    look: [color('teal'), color('charcoal')],
    shot: {
      muzzle: [0, 0.004, -0.96],
      flash: 1.7,
      recoil: 2.6,
      tracer: { speed: 520, length: 9, width: 0.03, color: color('cream') },
    },
  },
  {
    key: 'launcher',
    name: '泼彩竹炮',
    kind: 'launcher',
    damage: 55,
    interval: 1,
    magazine: 4,
    reload: 2.2,
    range: 60,
    spread: 0,
    area: 4.5,
    skill: { name: '惊澜泼墨', cooldown: 10, help: '掷出蓄力彩球，范围与伤害翻倍' },
    unlock: { kind: 'milestone', id: 'first-tide', text: '第一次平息墨潮' },
    pvp: { damage: 40, head: 1 },
    look: [color('orange'), color('charcoal')],
    shot: { muzzle: [0, -0.01, -0.62], flash: 2.2, recoil: 2.2 },
  },
  {
    key: 'staff',
    name: '弥澜灵杖',
    kind: 'gun',
    damage: 36,
    interval: 0.45,
    magazine: 0,
    reload: 0,
    range: 80,
    spread: 0.004,
    area: 0,
    skill: { name: '澜韵法阵', cooldown: 8, help: '在凝望处展开 4 秒色韵法阵，持续净化墨怪' },
    unlock: { kind: 'restored', count: 1, text: '唤醒第一座城' },
    pvp: { damage: 18, head: 1.5 },
    look: [color('purple'), color('yellow')],
    shot: {
      muzzle: [0, -0.27, -0.33],
      flash: 0.9,
      recoil: 0.5,
      tracer: { speed: 140, length: 1.6, width: 0.07, color: color('purple') },
    },
  },
] as const satisfies readonly WeaponDef[];

export type WeaponKey = (typeof WEAPONS)[number]['key'];
