import { ROLE_ATTACKS, MAX_CHARGE_SECONDS, roleMove, attackBinding, chargeSeconds, type ModelKey, type MoveVariant } from '@/content/role-combat';
import { roleStroke } from '@/systems/effects/role-stroke';
import type { GameContext } from '@/game/types';

export interface Windup { model: ModelKey; variant?: MoveVariant; fraction: number; heavy: boolean; remaining: number }
export const windups = new WeakMap<GameContext, Windup>();

export function windupHint(w: Windup): string {
  if (w.fraction >= 1) return `已蓄满 · ${Math.ceil(w.remaining * 10) / 10} 秒后自动${w.heavy ? '出招' : '放箭'}`;
  return w.heavy ? '强化蓄力 · 蓄满可松开右键' : '拉弓 · 松开放箭';
}

export class RoleTrigger {
  private model?: ModelKey;
  alternate = false;
  private winding?: Windup;
  private reserved = false;
  private waitAltUp = false;
  private waitPrimaryUp = false;

  cancel(ctx: GameContext): void {
    if (this.reserved) ctx.net?.roleCharge?.(false);
    this.reserved = false;
    if (this.winding) windups.delete(ctx);
    this.winding = undefined;
  }

  select(ctx: GameContext, model: ModelKey): void {
    if (model !== this.model) { this.cancel(ctx); this.alternate = false; this.model = model; }
    const input = ctx.input, main = ROLE_ATTACKS[model], other = roleMove(model, 'alternate');
    const mainKey = input.held(attackBinding(main).action);
    const otherKey = other && input.held(attackBinding(other).action);
    // Observe releases during attack recovery as well as while another charge can start.
    if (!input.held('alt')) this.waitAltUp = false;
    if (!input.held('use') && (other || !mainKey)) this.waitPrimaryUp = false;
    if (!this.winding) {
      if (otherKey) this.alternate = true;
      else if (mainKey) this.alternate = false;
    }
  }

  read(ctx: GameContext, model: ModelKey, dt: number): { variant?: MoveVariant } | undefined {
    const input = ctx.input, main = ROLE_ATTACKS[model], other = roleMove(model, 'alternate');
    const selected = this.alternate ? other! : main;
    const primary = !this.waitPrimaryUp && (input.held('use') || (!other && input.held(attackBinding(main).action)));
    const heavy = !this.waitAltUp && input.held('alt');
    if (this.winding && !this.winding.heavy && heavy) this.cancel(ctx);
    if (!this.winding) {
      if (!primary && !heavy) return;
      const variant = this.alternate ? heavy ? 'alternateHeavy' : 'alternate' : heavy ? 'heavy' : undefined;
      if (!heavy && model !== 'rpg/Ranger') return { variant };
      this.winding = { model, variant, fraction: 0, remaining: MAX_CHARGE_SECONDS, heavy };
      windups.set(ctx, this.winding);
      roleStroke(ctx, model, 'ready', ctx.player.eye, ctx.player.forward, undefined, variant);
      if (heavy) { this.reserved = true; ctx.net?.roleCharge?.(true); }
    }
    const w = this.winding;
    if (w.heavy ? heavy : primary) {
      w.remaining = Math.max(0, w.remaining - dt);
      const previous = w.fraction;
      w.fraction = Math.min(1, (MAX_CHARGE_SECONDS - w.remaining) / (w.heavy ? chargeSeconds(selected.kind) : 0.30));
      if (w.heavy && previous < 1 && w.fraction >= 1)
        roleStroke(ctx, model, 'charged', ctx.player.eye, ctx.player.forward, undefined, w.variant);
      if (w.remaining > 1e-8) return;
      this.waitAltUp ||= heavy;
      this.waitPrimaryUp ||= primary;
    } else if (w.heavy && w.fraction < 1) {
      this.cancel(ctx);
      return;
    }
    windups.delete(ctx);
    this.winding = undefined;
    return { variant: w.variant };
  }
}
