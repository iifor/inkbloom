import { RoleTrigger, windupHint, windups } from './role-trigger';
import { roleStroke } from '@/systems/effects/role-stroke';
import { humanCombatModel, type HeroSelection } from '@/content/player-model-roster';
import { contactPhase } from '@/content/attack-motion';
import { roleArea } from '@/content/role-area';
import { FOLLOW_WINDOW, heroProfession, ROLE_ATTACKS, isHeavy, meleeAngle, wardFor, attackBinding, roleMove, type ModelKey, type MoveVariant } from '@/content/role-combat';
import type { GameContext } from '@/game/types';
import { stats } from '@/world/progression';
import type { Tool } from './tool';

export class RoleAttackTool implements Tool {
  readonly id = 'role-attack';
  private remaining = 0;
  private pending = false;
  private followLeft = 0;
  private queued = false;
  private primaryDown = false;
  private readonly trigger = new RoleTrigger();
  private startedAs?: ModelKey;
  private variant?: MoveVariant;
  constructor(private readonly ctx: GameContext, private readonly character: () => string | HeroSelection) {}
  private get model() { return humanCombatModel(this.character())?.key; }
  get name() { return this.model ? ROLE_ATTACKS[this.model].name : '角色攻击'; }
  get shortcut() { return this.model && attackBinding(ROLE_ATTACKS[this.model]).action; }
  get secondShortcut() {
    const alt = this.model && roleMove(this.model, 'alternate');
    return alt && attackBinding(alt).action;
  }
  tick(dt: number) {
    this.remaining = Math.max(0, this.remaining - dt);
    this.followLeft = Math.max(0, this.followLeft - dt);
  }
  inHand() { return { item: null, aiming: windups.has(this.ctx) }; }
  onUnequip() {
    this.pending = this.queued = this.primaryDown = false;
    this.followLeft = 0;
    this.variant = undefined;
    this.trigger.cancel(this.ctx);
  }

  private contact(model: ModelKey) {
    const { combat, player } = this.ctx;
    const variant = this.variant;
    const move = roleMove(model, variant)!;
    const ward = wardFor(model, this.variant);
    if (ward) combat.shield(ward, 2);
    if (this.ctx.net?.hitInkRole?.(move.range, move.kind === 'ranged', this.variant)) { this.trigger.cancel(this.ctx); return; }
    const power = move.damage * stats(this.ctx.state.growth).weapon / 100;
    const area = move.kind === 'ranged' && heroProfession(model) ? roleArea(model, variant) : undefined;
    const feel = { heavy: isHeavy(variant), ...(area?.kind === 'field' && { field: area }), onContact: (at: import('@/game/events').Point3) =>
      roleStroke(this.ctx, model, 'impact', at, player.forward, at, variant) };
    const shot = move.kind === 'ranged' ? combat.shoot(player.eye, player.forward, move.range, power, feel) : undefined;
    if (shot?.hitWorld) this.ctx.events.emit('shot:impact', { at: shot.point });
    if (move.kind === 'melee') {
      // Keep opponents in reach until the return stroke sends them away.
      const knock = model === 'inkbloom/Yanzhou' ? (variant === 'follow' ? 10 : feel.heavy ? 7 : 1.5)
        : model === 'assassin' ? (feel.heavy ? 6 : 0.75)
        : model === 'barbarian' ? (feel.heavy ? 12 : 8)
        : model === 'animated/BaseCharacter' ? (feel.heavy ? 10 : 7) : undefined;
      combat.strike(player.eye, player.forward, move.range, meleeAngle(model, this.variant), power,
        knock === undefined ? feel : { ...feel, knock });
    }
    const endpoint = area && !shot?.hitTarget && !shot?.hitWorld ? undefined : shot?.point;
    roleStroke(this.ctx, model, 'release', player.eye, player.forward, endpoint, variant);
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
    const profession = heroProfession(model);
    if (profession) {
      const input = this.ctx.input;
      const primary = input.held('use') || input.held(attackBinding(main).action);
      // One fresh tap can queue the second stroke. Holding only repeats while
      // the button stays down. Charging takes priority over any queued tap.
      if (input.held('alt') || windups.has(this.ctx)) {
        this.queued = false;
        this.followLeft = 0;
      } else if (this.followLeft > 0 && primary && !this.primaryDown) {
        this.queued = true;
      }
      this.primaryDown = primary;
    }
    if (this.remaining > 0) return;
    const fire = this.queued && this.followLeft > 0 ? { variant: 'follow' as const } : this.trigger.read(this.ctx, model, dt);
    this.queued = false;
    if (!fire) return;
    this.variant = !fire.variant && this.followLeft > 0 ? 'follow' : fire.variant;
    this.remaining = main.interval;
    this.followLeft = profession && !this.variant ? this.remaining + FOLLOW_WINDOW : 0;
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
    const model = this.model;
    const profession = model && heroProfession(model);
    let line = '';
    if (model) {
      if (windup) {
        const skill = profession ? profession.heavy + ' · ' : '';
        line = skill + windupHint(windup);
      } else if (profession) {
        const main = ROLE_ATTACKS[model].name;
        const next = this.followLeft > 0 ? (this.queued ? '已接' : '可接') + profession.follow.name : main;
        line = `${profession.name} · 左键${next} / 右键蓄力${profession.heavy}`;
      } else {
        const move = roleMove(model, this.trigger.alternate ? 'alternate' : undefined) ?? ROLE_ATTACKS[model];
        line = move.name + ' · 左键普通 / 右键蓄力';
      }
    }
    return { lines: this.ctx.arena?.inside ? ['竞技场请使用武器栏'] : line ? [line] : [],
      progress: windup?.fraction ?? null };
  }
}
