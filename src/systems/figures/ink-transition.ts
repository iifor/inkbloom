import { CONTACT_PHASE } from '@/content/attack-motion';
import { InkPattern, INK_WINDUP } from '@/content/ink-pattern';
import type { GameContext } from '@/game/types';

import { ENEMIES } from '@/content/enemies';
import { STARTING_INK_MODEL, type WildModelKey } from '@/content/wild-models';

/** Retime the model's native anticipation and recovery without scheduling a second hit. */
export function inkCastPose(age: number): number {
  if (age < 0 || age >= INK_WINDUP + 0.44) return -1;
  if (age < INK_WINDUP) return CONTACT_PHASE * age / INK_WINDUP;
  return CONTACT_PHASE + (1 - CONTACT_PHASE) * (age - INK_WINDUP) / 0.44;
}

const DURATION = 2.4;
function ease(value: number): number {
  const t = Math.max(0, Math.min(1, value));
  return t * t * (3 - 2 * t);
}

/** One reversible timeline. New arrivals and loaded saves start in their current form. */
export class InkTransition {
  readonly pattern = new InkPattern();
  alternate = false;
  model: WildModelKey = STARTING_INK_MODEL;
  /** Exact local animation state including hit stop. Used only for render interpolation. */
  localAction = '';
  localBody?: import('three').Object3D;
  view?: { height: number; forward: number };
  amount: number;
  kills = 0;
  private growth: number;
  private from: number;
  private target: number;
  private elapsed = 0;
  constructor(infected: boolean, kills = 0) {
    this.amount = Number(infected);
    this.kills = kills;
    this.growth = this.from = this.target = Math.min(5, Math.max(0, kills));
  }

  /** Intermediate infections contribute size even between skill unlocks. */
  grow(kills: number, dt: number): void {
    const next = Math.min(5, Math.max(0, kills));
    if (next !== this.target) {
      this.from = this.growth;
      this.target = next;
      this.elapsed = 0;
    }
    this.elapsed = Math.min(1.6, this.elapsed + Math.max(0, dt));
    this.growth = this.from + (this.target - this.from) * ease(this.elapsed / 1.6);
  }

  get height(): number {
    return ENEMIES[0].height + (ENEMIES[2].height - ENEMIES[0].height) * this.growth / 5;
  }
  get halfWidth(): number {
    return ENEMIES[0].halfWidth + (ENEMIES[2].halfWidth - ENEMIES[0].halfWidth) * this.growth / 5;
  }
  step(infected: boolean, dt: number): void {
    const delta = Math.max(0, dt) / DURATION;
    this.amount = infected ? Math.min(1, this.amount + delta) : Math.max(0, this.amount - delta);
  }
  get changing(): boolean { return this.amount > 0 && this.amount < 1; }
  get camera(): number { return ease(this.amount / 0.25); }
}

export const humanMelt = (amount: number) => ease(amount / 0.8);
export const monsterSize = (amount: number) => ease((amount - 0.4) / 0.6);
export const localInk = new WeakMap<GameContext, InkTransition>();
const arrivals = new WeakMap<GameContext, Map<string, number>>();
export function startNpcInk(ctx: GameContext, id: string): void {
  let times = arrivals.get(ctx);
  if (!times) arrivals.set(ctx, times = new Map());
  for (const [key, start] of times) if (ctx.state.clock - start >= DURATION) times.delete(key);
  if (!times.has(id)) times.set(id, ctx.state.clock);
}
export function recoveryMelt(ctx: GameContext, id: string, birth?: number): number {
  const record = ctx.state.infectedPeople.get(id);
  const start = record?.defeated ? record.returnedAt : birth;
  return start === undefined ? 0 : humanMelt(1 - Math.max(0, ctx.state.clock - start) / DURATION);
}
export function npcInk(ctx: GameContext, id: string): number {
  const start = arrivals.get(ctx)?.get(id);
  return start === undefined ? 1 : Math.max(0, Math.min(1, (ctx.state.clock - start) / DURATION));
}
