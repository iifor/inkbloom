import type { Vec3 } from '@/world/net/protocol';

export type InkSpirit = 'yongchao' | 'feiling';
export const INK_LIFE = 9;
export const INK_WINDUP = 0.55;
export const INK_RECAST = 6;
export const INK_MAX = 3;
export const INK_TARGETS = 5;
export const INK_GAP = 1.5;
export const INK_ART = {
  yongchao: {
    name: '百川归海', mark: '泉眼', radius: 1.55, reach: 14,
    lore: '河道几经改易，涌潮仍记得每条支流回家的路。',
    place: '每次出手都会在脚下留下泉眼，即使没有命中。',
    cast: '按 G 让水浪依次流过泉眼，最后回到你按键时的位置。',
    tip: '边退边留下泉眼，把追兵引到水浪经过的路上。',
  },
  feiling: {
    name: '花开满庭', mark: '花印', radius: 2, reach: 18,
    lore: '花期一过，绯翎就把落花的颜色藏进尾羽，等下一场春雨。',
    place: '击中敌人或地面会留下花印，射向天空或墙面则不会。',
    cast: '按 G 让花印同时绽放。三枚花印围出足够大的三角形时，区域内也会开花。',
    tip: '先向空地布点，再用第三枚花印合围。',
  },
} as const;
export function isSpirit(model?: string): model is InkSpirit {
  return model === 'yongchao' || model === 'feiling';
}

export const inkMultiplier = (marks: number) => 1 + 0.4 * (Math.min(INK_MAX, Math.max(1, marks)) - 1);
export const inkTiming = `标记保留 ${INK_LIFE} 秒，最多 ${INK_MAX} 处。站在地面上释放，冷却 ${INK_RECAST} 秒。`;
export interface InkMark { readonly at: Vec3; readonly until: number }
export interface InkField {
  readonly model: InkSpirit;
  readonly marks: readonly Vec3[];
  /** The return destination is fixed when the warning appears. */
  readonly origin: Vec3;
}
export type InkCommand =
  | { t: 'inkPlace'; at: Vec3 }
  | { t: 'inkCast' }
  | { t: 'inkCancel' }
  | { t: 'inkPulse'; targets: readonly number[] };
export type InkSignal =
  | { stage: 'mark'; model: InkSpirit; at: Vec3; count: number }
  | { stage: 'cast'; field: InkField; remote?: number }
  | { stage: 'pulse'; field: InkField }
  | { stage: 'cancel'; remote?: number };

export const inkDistance = (a: Vec3, b: Vec3) => Math.hypot(a[0]-b[0], a[1]-b[1], a[2]-b[2]);
const cross = (a: Vec3, b: Vec3, p: Vec3) => (b[0]-a[0])*(p[2]-a[2]) - (b[2]-a[2])*(p[0]-a[0]);

/** Twice the projected area. A row of closely aligned buds still gives three blooms. */
export function garden(marks: readonly Vec3[]): boolean {
  return marks.length === INK_MAX && Math.abs(cross(marks[0]!, marks[1]!, marks[2]!)) >= 4;
}

function onReach(p: Vec3, a: Vec3, b: Vec3, radius: number): boolean {
  const x = b[0]-a[0], z = b[2]-a[2], length2 = x*x + z*z;
  const t = length2 ? Math.max(0, Math.min(1, ((p[0]-a[0])*x + (p[2]-a[2])*z) / length2)) : 0;
  return Math.abs(p[1] - a[1] - t*(b[1]-a[1])) <= 1.8 &&
    Math.hypot(p[0]-a[0]-x*t, p[2]-a[2]-z*t) <= radius;
}

/** The same footprint is tested on each client and by the world host. */
export function insideInk(field: InkField, p: Vec3): boolean {
  const { marks, origin, model } = field;
  const { reach, radius } = INK_ART[model];
  if (inkDistance(origin, p) > reach + radius) return false;
  if (model === 'yongchao')
    return marks.some((a, i) => onReach(p, a, marks[i+1] ?? origin, radius));
  if (marks.some(a => onReach(p, a, a, radius))) return true;
  if (!garden(marks)) return false;
  const a = marks[0]!, b = marks[1]!, c = marks[2]!;
  const area = cross(a, b, c), u = cross(b, c, p) / area, v = cross(c, a, p) / area, w = 1-u-v;
  return Math.min(u, v, w) >= -1e-6 && Math.abs(p[1] - u*a[1] - v*b[1] - w*c[1]) <= 1.8;
}

/** Temporary world-space marks. A new point replaces overlapping ink, never stacks it. */
export class InkPattern {
  readonly marks: InkMark[] = [];
  pending?: { field: InkField; due: number };
  readyAt = 0;
  castAt = -Infinity;

  prune(model: InkSpirit, now: number, origin: Vec3): void {
    for (let i = this.marks.length - 1; i >= 0; i--) {
      const mark = this.marks[i]!;
      if (mark.until <= now || inkDistance(mark.at, origin) > INK_ART[model].reach)
        this.marks.splice(i, 1);
    }
  }

  place(at: Vec3, now: number): void {
    for (let i = this.marks.length - 1; i >= 0; i--) {
      const p = this.marks[i]!.at;
      if (Math.hypot(at[0]-p[0], at[2]-p[2]) < INK_GAP) this.marks.splice(i, 1);
    }
    if (this.marks.length === INK_MAX) this.marks.shift();
    this.marks.push({ at: [...at], until: now + INK_LIFE });
  }

  cast(model: InkSpirit, now: number, origin: Vec3): InkField | undefined {
    this.prune(model, now, origin);
    if (this.pending || this.readyAt > now || !this.marks.length) return;
    const field: InkField = { model, marks: this.marks.map(m => m.at), origin: [...origin] };
    this.marks.length = 0;
    this.pending = { field, due: now + INK_WINDUP };
    this.readyAt = now + INK_RECAST;
    this.castAt = now;
    return field;
  }

  resolve(now: number): InkField | undefined {
    if (!this.pending || now < this.pending.due) return;
    const { field } = this.pending;
    this.pending = undefined;
    return field;
  }

  interrupt(): void {
    this.pending = undefined;
    this.castAt = -Infinity;
  }

  clear(): void {
    this.marks.length = 0;
    this.interrupt();
    // Keep the cooldown across death, scene changes and character swaps.
  }
}
