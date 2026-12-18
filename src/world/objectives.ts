// "What should I do now?" as a pure function of the situation. The objectives system gathers
// the facts each tick; this decides the text and what to point at. Edit the wording or the
// order of the rules here.
import { defenceLabel, type StrongholdThreat } from './stronghold-status';
import { ALTAR_REPAIR_SECONDS, type liberation } from './city/liberation';

const CONTROL = {
  peaceful: { owner: 'villager', label: '明澜村落' },
  reclaimed: { owner: 'villager', label: '明澜村落 · 祭坛修过' },
  occupied: { owner: 'ink', label: '玄墨聚落' },
} as const;

/** A fallen garrison alone does not change who controls the village. */
export function villageControl(city: { completed: boolean; peaceful?: boolean }) {
  return city.completed ? CONTROL.reclaimed : city.peaceful ? CONTROL.peaceful : CONTROL.occupied;
}

export interface Point {
  readonly x: number;
  readonly z: number;
}

/** What a traveller has stood beside so far. Both sides are worth a look before choosing. */
export interface Sights {
  /** A Minglan village's altar. */
  readonly altar: boolean;
  /** A Xuanmo village's ink pool, or a seeping ink well. */
  readonly ink: boolean;
}

/** The side a traveller has yet to see; Minglan first, as they land beside one of its villages. */
export function unseenSide(sights: Sights): 'villager' | 'ink' | null {
  return !sights.altar ? 'villager' : !sights.ink ? 'ink' : null;
}

export interface Situation {
  readonly faction?: 'villager' | 'ink';
  /** Set while the player is still a traveller; `nextCity` is then a village of the unseen side. */
  readonly traveller?: Sights;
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
    readonly escaping?: boolean;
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

const CHOOSE = { id: 'traveller-choose', text: '随时可按 J 选一边' } as const;

/** A traveller is only shown the way to things worth seeing, in words for what can be seen. */
function travellerObjective(s: Situation, sights: Sights): Objective {
  const unseen = unseenSide(sights);
  if (!unseen) return { text: '两边都见过了 · 按 J 选一种活法，也可以站上祭坛、墨池或走进泉心', target: null };
  const elsewhere = unseen === 'ink' ? '去看看地面发黑的地方' : '去看看有炊烟的村子';
  if (s.scene === 'city' && s.city) {
    const c = s.city;
    const here = villageControl(c).owner;
    if (here !== unseen || !c.altar) return { text: `出村，${elsewhere}`, target: c.gate };
    return {
      text: here === 'ink' ? '往村子中间走，那里有一口墨池' : '往村子中间走，看看祭坛和村里的人',
      target: c.altar,
    };
  }
  if (!s.nextCity) return { text: `沿路走走，${elsewhere}`, target: null, teach: CHOOSE };
  const name = s.nextCity.name;
  return unseen === 'ink'
    ? { text: `前往${name || '那座村子'}，那里的地面是黑的`, target: s.nextCity, teach: CHOOSE }
    : { text: name ? `沿路走到${name}村口` : '沿路走到前面的村口', target: s.nextCity, teach: CHOOSE };
}

export function objective(s: Situation): Objective {
  if (s.traveller) return travellerObjective(s, s.traveller);
  if (s.drop && s.drop.ink > 0) return { text: `捡回掉落的 ${s.drop.ink} 墨`, target: s.drop };
  const ink = s.faction === 'ink';
  if (s.scene === 'city' && s.city) {
    const c = s.city;
    const friendly = villageControl(c).owner === (s.faction ?? 'villager');
    if (!friendly && c.escaping) return { text: '这里是敌方村庄 · 先从最近的村门出村', target: c.gate };
    if (c.altar === null) return {
      text: ink ? '这里没有可以相连的地方 · 出村，循着墨脉去别处' : '这里没有祭坛 · 出村去找下一座村子',
      target: c.gate,
    };
    if (friendly) {
      const site = ink ? '墨池' : '祭坛';
      if (c.threat?.count) return {
        text: defenceLabel(site, c.threat),
        target: c.threat.nearest ?? c.altar ?? c.gate,
      };
      return {
        text: ink ? '墨池仍有回应 · 出村，去找失去回应的地方' : '祭坛安稳 · 出村去找被墨漫过的村子',
        target: c.gate,
      };
    }
    if (ink) {
      // Only the authoritative change of control confirms a takeover. A quiet centre
      // may still have sheltered residents or defenders outside the loaded crowd.
      if (c.threat?.count) return {
        text: '祭坛边有人守着 · 击倒他们，让这里重新相连',
        target: c.threat.nearest ?? c.altar ?? c.gate,
        teach: { id: 'ink-assault', text: '落地后按住左键攻击' },
      };
      if (c.atCentre) return { text: '这里还没有回应 · 沿街走走，找到守着的人', target: c.gate };
      return {
        text: '靠近祭坛，找到守在那里的人',
        target: c.altar ?? c.gate,
        teach: { id: 'ink-approach', text: '落地后击倒守着的人，这里才会相连' },
      };
    }
    if (c.liberation) {
      const p = c.liberation;
      if (!p.unlocked) {
        if (!c.nearestGuard) return {
          text: `村里暂时不见墨怪 · 先出村，稍后再来（${p.defeated}/${p.required}）`,
          target: c.gate,
        };
        return {
          text: `打退村里的墨怪 ${p.defeated}/${p.required} · 到全村 50% 后去祭坛`,
          target: c.nearestGuard,
          teach: { id: 'altar-unlock', text: '按住左键攻击' },
        };
      }
      if (!p.captured) return {
        text: `祭坛边还有 ${p.remaining} 只墨怪 · 打退它们`, target: p.altar,
        teach: { id: 'altar-assault', text: '祭坛边的墨怪要全部打退' },
      };
      return {
        text: `长按 E ${ALTAR_REPAIR_SECONDS} 秒修好祭坛，让村里人回家`, target: p.altar,
        teach: { id: 'altar-repair', text: '站上祭坛，保持落地' },
      };
    }
    return c.nearestGuard
      ? { text: '打退村里的墨怪', target: c.nearestGuard, teach: { id: 'attack', text: '按住左键攻击' } }
      : { text: '离开村庄，继续探索', target: c.gate };
  }
  if (ink) {
    if (s.nearbyWell?.threat.count) return {
      text: defenceLabel('墨泉', s.nearbyWell.threat), target: s.nearbyWell.threat.nearest,
    };
    const status = s.nearbyWell ? '墨泉仍有回应 · ' : '';
    return s.nextCity
      ? { text: `${status}前往${s.nextCity.name}，那里失去了回应`, target: s.nextCity }
      : { text: `${status}沿路走走，去找失去回应的地方`, target: null };
  }
  if (!s.nextCity) return { text: '沿路探索，寻找下一座村庄', target: null };
  const action = s.nextCity.peaceful ? '看看祭坛' : '把祭坛修回来';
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
