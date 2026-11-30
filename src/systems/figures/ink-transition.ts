import type { GameContext } from '@/game/types';

const DURATION = 2.4;
function ease(value: number): number {
  const t = Math.max(0, Math.min(1, value));
  return t * t * (3 - 2 * t);
}

/** One reversible timeline. New arrivals and loaded saves start in their current form. */
export class InkTransition {
  amount: number;
  kills = 0;
  skillCooldown = 0;
  constructor(infected: boolean) { this.amount = Number(infected); }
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
