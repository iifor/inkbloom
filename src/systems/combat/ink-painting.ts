import { Vector3 } from 'three';
import { INK_ART, INK_TARGETS, inkDistance, inkMultiplier, insideInk, isSpirit,
  type InkField, type InkSpirit } from '@/content/ink-pattern';
import { inkStats } from '@/content/ink-player';
import type { Point3 } from '@/game/events';
import type { GameContext } from '@/game/types';
import type { Vec3 } from '@/world/net/protocol';
import { localInk, type InkTransition } from '@/systems/figures/ink-transition';
import { npcBattles, type NpcEnemy } from './npc-combat';

const feet = (p: Point3): Vec3 => [p.x, p.y, p.z];

/** One stroke, one world point. Even a chain of five embers has just one landing site. */
export function leaveInk(ctx: GameContext, model: InkSpirit, at: Point3): void {
  const morph = localInk.get(ctx);
  if (!morph || morph.model !== model || !ctx.combat.infected || ctx.state.observing || morph.changing) return;
  const point = feet(at), origin = feet(ctx.player.position);
  if (inkDistance(point, origin) > INK_ART[model].reach) return;
  morph.pattern.prune(model, ctx.state.clock, origin);
  morph.pattern.place(point, ctx.state.clock);
  ctx.events.emit('ink:pattern', { stage: 'mark', model, at: point, count: morph.pattern.marks.length });
}

export function clearInk(ctx: GameContext, morph: InkTransition): void {
  if (morph.pattern.pending) ctx.events.emit('ink:pattern', { stage: 'cancel' });
  morph.pattern.clear();
}

export function updateInk(ctx: GameContext, morph: InkTransition, foe: NpcEnemy, onLand: boolean): void {
  const model = morph.model;
  if (!isSpirit(model) || ctx.state.observing || morph.changing || !ctx.state.infectedAt) {
    clearInk(ctx, morph);
    return;
  }
  const pattern = morph.pattern;
  const now = ctx.state.clock;
  const finish = onLand && ctx.input.pressed('skill');
  if (!pattern.marks.length && !pattern.pending) return;
  const origin = feet(ctx.player.position);
  pattern.prune(model, now, origin);
  if (pattern.pending) {
    if (!onLand || inkDistance(origin, pattern.pending.field.origin) > 10) {
      ctx.events.emit('ink:pattern', { stage: 'cancel' });
      pattern.interrupt();
    } else {
      const pulse = pattern.resolve(now);
      if (pulse) finishInk(ctx, foe, pulse);
    }
  }
  if (!finish) return;
  const field = pattern.cast(model, now, origin);
  if (field) ctx.events.emit('ink:pattern', { stage: 'cast', field });
}

/** Resolve against current positions, after the tell. Never repeat damage on crossings. */
function finishInk(ctx: GameContext, foe: NpcEnemy, field: InkField): void {
  const { state, scenes } = ctx;
  const battles = npcBattles(ctx);
  const physics = scenes.active.physics;
  const from = new Vector3(...field.origin);
  const targets = [...battles.people].filter(person => person.alive && person.physics === physics &&
    insideInk(field, feet(person.position)) && battles.visible(physics, from, person.position));
  targets.sort((a,b) => a.position.distanceToSquared(from) - b.position.distanceToSquared(from));
  const damage = inkStats(state.infectedAt!, field.model).damage * inkMultiplier(field.marks.length);
  // Send the contact frame before a possible defeat patch.
  ctx.events.emit('ink:pattern', { stage: 'pulse', field });
  for (const person of targets.slice(0, INK_TARGETS)) {
    const before = person.hp;
    const at = person.position.clone();
    at.y += 1;
    person.damage(damage, foe);
    const dealt = before - person.hp;
    if (dealt <= 0) continue;
    ctx.events.emit('ink:impact', { at, result: !person.alive ? 'down' : dealt < damage - 0.001 ? 'blocked' : 'hit' });
  }
}
