import { RoleTrigger, windupHint, windups } from './role-trigger';
import { roleStroke } from '@/systems/effects/role-stroke';
import { humanPlayerModel } from '@/content/player-model-roster';
import { contactPhase } from '@/content/attack-motion';
import { ROLE_ATTACKS, isHeavy, meleeAngle, wardFor, attackBinding, roleMove, type ModelKey, type MoveVariant } from '@/content/role-combat';
import type { GameContext } from '@/game/types';
import { stats } from '@/world/progression';
import type { Tool } from './tool';

export class RoleAttackTool implements Tool {
  readonly id = 'role-attack';
  private remaining = 0;
  private pending = false;
  private readonly trigger = new RoleTrigger();
  private startedAs?: ModelKey;
  private variant?: MoveVariant;
  constructor(private readonly ctx: GameContext, private readonly character: () => string) {}
  private get model() { return humanPlayerModel(this.character())?.key; }
  get name() { return this.model ? ROLE_ATTACKS[this.model].name : '角色攻击'; }
  get shortcut() { return this.model && attackBinding(ROLE_ATTACKS[this.model]).action; }
  get secondShortcut() {
    const alt = this.model && roleMove(this.model, 'alternate');
    return alt && attackBinding(alt).action;
  }
  tick(dt: number) { this.remaining = Math.max(0, this.remaining - dt); }
  inHand() { return { item: null, aiming: windups.has(this.ctx), painting: false }; }
  onUnequip() { this.pending = false; this.trigger.cancel(this.ctx); }

  private contact(model: ModelKey) {
    const { combat, player } = this.ctx;
    const move = roleMove(model, this.variant)!;
    const ward = wardFor(model, this.variant);
    if (ward) combat.shield(ward, 2);
    if (this.ctx.net?.hitInkRole?.(move.range, move.kind === 'ranged', this.variant)) { this.trigger.cancel(this.ctx); return; }
    const power = move.damage * stats(this.ctx.state.growth).weapon / 100;
    const feel = { heavy: isHeavy(this.variant), onContact: (at: import('@/game/events').Point3) =>
      roleStroke(this.ctx, model, 'impact', at, player.forward, at, this.variant) };
    const shot = move.kind === 'ranged' ? combat.shoot(player.eye, player.forward, move.range, power, feel) : undefined;
    if (shot?.hitWorld) this.ctx.events.emit('shot:impact', { at: shot.point });
    if (move.kind === 'melee') {
      const knock = model === 'barbarian' ? (feel.heavy ? 12 : 8)
        : model === 'animated/BaseCharacter' ? (feel.heavy ? 10 : 7) : undefined;
      combat.strike(player.eye, player.forward, move.range, meleeAngle(model, this.variant), power,
        knock === undefined ? feel : { ...feel, knock });
    }
    roleStroke(this.ctx, model, 'release', player.eye, player.forward, shot?.point, this.variant);
    this.trigger.cancel(this.ctx);
  }

  update(dt = 0): void {
    const { combat, player } = this.ctx;
    const model = this.model;
    if (model !== this.startedAs) { this.onUnequip(); this.startedAs = model; }
    if (!model || !combat.alive || !player.grounded || this.ctx.arena?.inside) { this.onUnequip(); return; }
    this.trigger.select(this.ctx, model);
    const main = ROLE_ATTACKS[model];
    if (this.pending && this.remaining <= main.interval * (1 - contactPhase(model, this.variant))) {
      this.pending = false;
      this.contact(model);
    }
    if (this.remaining > 0) return;
    const fire = this.trigger.read(this.ctx, model, dt);
    if (!fire) return;
    this.variant = fire.variant;
    this.remaining = main.interval;
    this.ctx.events.emit('player:attack', { seconds: main.interval, role: true, variant: this.variant });
    if (model === 'rpg/Ranger') this.contact(model);
    else {
      this.pending = true;
      if (!isHeavy(this.variant)) roleStroke(this.ctx, model, 'ready', player.eye, player.forward, undefined, this.variant);
    }
  }
  dispose() { this.onUnequip(); }
  hud() {
    const windup = windups.get(this.ctx);
    return { lines: this.ctx.arena?.inside ? ['竞技场请使用武器栏'] : this.model
      ? [windup ? windupHint(windup) : (roleMove(this.model, this.trigger.alternate ? 'alternate' : undefined) ?? ROLE_ATTACKS[this.model]).name + ' · 左键普通 / 右键蓄力'] : [], progress: windup?.fraction ?? null, swatch: null };
  }
}
