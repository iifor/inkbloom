// "What should I do now?" as a pure function of the situation. The objectives system gathers
// the facts each tick; this decides the text and what to point at. Edit the wording or the
// order of the rules here.
import { defenceLabel, type StrongholdThreat } from './stronghold-status';
import { ALTAR_REPAIR_SECONDS, type liberation } from './city/liberation';

const CONTROL = {
  peaceful: { owner: 'villager', label: '明澜守护' },
  reclaimed: { owner: 'villager', label: '明澜已夺回' },
  occupied: { owner: 'ink', label: '玄墨占领' },
} as const;

/** A fallen garrison alone does not change who controls the village. */
export function villageControl(city: { completed: boolean; peaceful?: boolean }) {
  return city.completed ? CONTROL.reclaimed : city.peaceful ? CONTROL.peaceful : CONTROL.occupied;
}

export interface Point {
  readonly x: number;
  readonly z: number;
}

export interface Situation {
  readonly faction?: 'villager' | 'ink';
  readonly nearbyWell?: Point & { readonly threat: StrongholdThreat };
  readonly scene: 'wild' | 'city';
  /** Any city entered before. */
  readonly visitedCity: boolean;
  /** Ink dropped on death in this scene, if any. */
  readonly drop: (Point & { readonly ink: number }) | null;
  /** Nearest village entrance for this faction's next objective. */
  readonly nextCity: (Point & { readonly name: string; readonly peaceful?: boolean }) | null;
  /** Inside a city: */
  readonly city?: {
    readonly threat?: StrongholdThreat;
    readonly altar?: Point | null;
    /** The player has reached the central area of an opposing village. */
    readonly atCentre?: boolean;
    readonly name: string;
    readonly completed: boolean;
    readonly peaceful?: boolean;
    readonly gate: Point;
    readonly nearestGuard: Point | null;
    readonly liberation?: ReturnType<typeof liberation> & { readonly altar: Point };
  };
}

export interface Objective {
  /** What to do, in a few words. */
  readonly text: string;
  readonly target: Point | null;
  /** How to do it, for the first time or two only (the HUD keeps count; see shell/hints.ts). */
  readonly teach?: { readonly id: string; readonly text: string };
}

export function objective(s: Situation): Objective {
  if (s.drop && s.drop.ink > 0) return { text: `捡回掉落的 ${s.drop.ink} 墨`, target: s.drop };
  const ink = s.faction === 'ink';
  if (s.scene === 'city' && s.city) {
    const c = s.city;
    const friendly = villageControl(c).owner === (s.faction ?? 'villager');
    if (c.altar === null) return { text: '这里没有祭坛 · 出村寻找下一处据点', target: c.gate };
    if (friendly) {
      const site = ink ? '墨池' : '祭坛';
      if (c.threat?.count) return {
        text: defenceLabel(site, c.threat),
        target: c.threat.nearest ?? c.altar ?? c.gate,
      };
      return {
        text: ink ? '墨池暂时安全 · 出村寻找明澜据点' : '祭坛暂时安全 · 出村寻找被占领的村庄',
        target: c.gate,
      };
    }
    if (ink) {
      // Only the authoritative change of control confirms a takeover. A quiet centre
      // may still have sheltered residents or defenders outside the loaded crowd.
      if (c.threat?.count) return {
        text: '击退祭坛附近的明澜守卫，扩张领地',
        target: c.threat.nearest ?? c.altar ?? c.gate,
        teach: { id: 'ink-assault', text: '落地后按住左键攻击' },
      };
      if (c.atCentre) return { text: '祭坛仍属明澜 · 沿街巡查，寻找守卫', target: c.gate };
      return {
        text: '接近祭坛，寻找明澜守卫',
        target: c.altar ?? c.gate,
        teach: { id: 'ink-approach', text: '落地后击退守卫，争夺村庄' },
      };
    }
    if (c.liberation) {
      const p = c.liberation;
      if (!p.unlocked) {
        if (!c.nearestGuard) return {
          text: `村内暂无守军 · 先出村，稍后再来（${p.defeated}/${p.required}）`,
          target: c.gate,
        };
        return {
          text: `击退墨怪 ${p.defeated}/${p.required} · 达到全村 50% 后进攻祭坛`,
          target: c.nearestGuard,
          teach: { id: 'altar-unlock', text: '按住左键攻击' },
        };
      }
      if (!p.captured) return {
        text: `夺回祭坛 · 驻守墨怪剩 ${p.remaining} 只`, target: p.altar,
        teach: { id: 'altar-assault', text: '击退全部驻守墨怪' },
      };
      return {
        text: `长按 E ${ALTAR_REPAIR_SECONDS} 秒修复祭坛，夺回村庄`, target: p.altar,
        teach: { id: 'altar-repair', text: '站上祭坛，保持落地' },
      };
    }
    return c.nearestGuard
      ? { text: '击退村里的墨怪', target: c.nearestGuard, teach: { id: 'attack', text: '按住左键攻击' } }
      : { text: '离开村庄，继续探索', target: c.gate };
  }
  if (ink) {
    if (s.nearbyWell?.threat.count) return {
      text: defenceLabel('墨泉', s.nearbyWell.threat), target: s.nearbyWell.threat.nearest,
    };
    const status = s.nearbyWell ? '墨泉暂时安全 · ' : '';
    return s.nextCity
      ? { text: `${status}前往明澜据点${s.nextCity.name}，扩张领地`, target: s.nextCity }
      : { text: `${status}沿路探索，寻找明澜据点`, target: null };
  }
  if (!s.nextCity) return { text: '沿路探索，寻找下一座村庄', target: null };
  const action = s.nextCity.peaceful ? '巡守祭坛' : '夺回祭坛';
  return {
    text: `${s.visitedCity ? '前往' : '走进'}${s.nextCity.name}，${action}`,
    target: s.nextCity,
    teach: s.visitedCity ? undefined : { id: 'enter-city', text: '跟着箭头穿过村口' },
  };
}

const ARROWS = ['↑', '↖', '←', '↙', '↓', '↘', '→', '↗'] as const;

/**
 * Arrow and distance from the player to a target, relative to where the player faces. Yaw
 * follows the camera: 0 looks towards -z, positive turns left.
 */
export function bearing(from: Point, yaw: number, to: Point): { arrow: string; metres: number } {
  const dx = to.x - from.x;
  const dz = to.z - from.z;
  const toward = Math.atan2(-dx, -dz);
  let rel = toward - yaw;
  rel = Math.atan2(Math.sin(rel), Math.cos(rel));
  const sector = ((Math.round(rel / (Math.PI / 4)) % 8) + 8) % 8;
  return { arrow: ARROWS[sector]!, metres: Math.round(Math.hypot(dx, dz)) };
}
