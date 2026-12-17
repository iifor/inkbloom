import type { Object3D, Vector3 } from 'three';
import type { GameContext } from '@/game/types';
import { wellGarrisonSize, type InkWell } from '@/world/wilderness/ink-wells';
import { garrisonPost, wellGuardStanding } from '@/world/state';
import { TUNING } from '@/content/tuning';
import { npcBattles, NpcFighter, type NpcEnemy } from '../combat/npc-combat';
import { ResidentFigure, loadVillager } from '../figures/kaykit-villager';
import { npcSpawnPosition, walkNpc } from '../figures/npc-walking';

/** Seconds a fallen guard lies where they fell before the body is gone. */
const BODY_SECONDS = 6;
/** Relief walks in from this far out, on the side of the nearest village. */
const RELIEF_FROM = 30;

interface Sentry {
  index: number;
  /** Clock time this guard fell; they do not get up again. */
  fell?: number;
  actor: ResidentFigure;
  fighter: NpcFighter;
  post: Vector3;
  heading: number;
}

export class WellGarrison {
  private readonly guards: Sentry[] = [];
  private readonly player: NpcEnemy;
  private disposed = false;
  private loading = false;
  private mustered = false;
  /** Posts whose guard died here, by clock time: kept even if the world refused the news
   * (a peer's guard there died first), so nobody steps out of thin air. */
  private readonly fallen = new Map<number, number>();
  private source?: Awaited<ReturnType<typeof loadVillager>>;
  private retryAt = 0;
  private warned = false;

  constructor(private readonly ctx: GameContext, private readonly root: Object3D, private readonly well: InkWell) {
    const physics = ctx.scenes.active.physics;
    this.player = {
      physics, position: ctx.player.position, radius: 0.4,
      alive: () => !ctx.state.observing && ctx.scenes.active.physics === physics && ctx.combat.alive && !ctx.arena?.inside &&
        !ctx.player.flying && this.inside(ctx.player.position),
      damage: (amount, from) => ctx.combat.damagePlayer(amount, from, { melee: true }),
    };
  }

  /** Shot at from outside, a guard goes this far from the well after the shooter. */
  private sally = (p: Vector3) => Math.hypot(p.x - this.well.x, p.z - this.well.z) <= 32;

  private inside = (p: Vector3) => Math.hypot(p.x - this.well.x, p.z - this.well.z) <= 11 &&
    Math.abs(p.y - this.ctx.wilderness.heightAt(p.x, p.z)) < 3;

  private post(i: number): string { return garrisonPost(this.well.id, i); }

  /** Where relief for this well comes from: the nearest village, else a seeded side. */
  private reliefFrom(): { x: number; z: number } {
    const { well, ctx } = this;
    let angle = well.seed % 6;
    let best = Infinity;
    for (const town of ctx.wilderness.entrancesNear(well.x, well.z, 2)) {
      const d = Math.hypot(town.x - well.x, town.z - well.z);
      if (d < best) [best, angle] = [d, Math.atan2(town.x - well.x, town.z - well.z)];
    }
    return { x: well.x + RELIEF_FROM * Math.sin(angle), z: well.z + RELIEF_FROM * Math.cos(angle) };
  }

  private async muster(): Promise<void> {
    this.loading = true;
    try {
      this.source = await loadVillager('knight');
      if (this.disposed) return;
      // The ones at their posts when the well comes into view are simply there.
      for (let i = 0; i < wellGarrisonSize(this.well); i++)
        if (wellGuardStanding(this.ctx.state, this.post(i))) this.enlist(i, false);
      this.mustered = true;
    } catch (error) {
      this.clear();
      this.retryAt = this.ctx.state.clock + 20;
      console.warn('墨泉守卫模型加载失败', error);
    } finally {
      this.loading = false;
    }
  }

  private enlist(i: number, relief: boolean): void {
    const { well, ctx, source } = this;
    if (!source) return;
    const count = wellGarrisonSize(well);
    const ground = ctx.wilderness.heightAt;
    const heading = i * 2 * Math.PI / count + well.seed % 6;
    const post = npcSpawnPosition(this.player.physics, {
      x: well.x + 5 * Math.sin(heading), z: well.z + 5 * Math.cos(heading),
    }, ground);
    const actor = new ResidentFigure(source, i * 0.37, undefined, well.seed + i, ground);
    actor.root.name = '墨泉守卫';
    actor.root.position.copy(relief ? npcSpawnPosition(this.player.physics, this.reliefFrom(), ground) : post);
    actor.root.rotation.y = heading;
    const sentry: Sentry = { index: i, actor, fighter: undefined!, post, heading };
    const fighter = new NpcFighter(npcBattles(ctx), this.player.physics, actor.root.position, (attacker) => {
      sentry.fell = ctx.state.clock;
      this.fallen.set(i, ctx.state.clock);
      const held = ctx.state.heldWells.has(well.id);
      ctx.apply({ kind: 'wellGuardFell', well: well.id, guard: i, ...(attacker?.localPlayer ? { byPlayer: true as const } : {}) });
      if (held && !ctx.state.heldWells.has(well.id)) ctx.events.emit('toast', {
        text: ctx.state.infectedAt ? '守泉的人都倒下了，墨泉又归了玄墨' : '守泉的人都倒下了，墨怪又回到了墨泉边',
      });
    }, 'guard');
    fighter.defends = this.inside;
    fighter.sallies = this.sally;
    sentry.fighter = fighter;
    this.guards.push(sentry);
    this.root.add(actor.root);
  }

  update(dt: number): void {
    const { ctx, player } = this;
    const clock = ctx.state.clock;
    if (!this.mustered && !this.loading && clock >= this.retryAt) void this.muster();
    if (this.mustered) {
      for (let k = this.guards.length - 1; k >= 0; k--) {
        const s = this.guards[k]!;
        // Killed here (the body lies a while) or, in company, somewhere else first.
        if (s.fell !== undefined ? clock - s.fell >= BODY_SECONDS
          : s.fighter.alive && !wellGuardStanding(ctx.state, this.post(s.index))) {
          this.release(s);
          this.guards.splice(k, 1);
        }
      }
      // Relief sent from the villages takes up a post someone died at.
      for (let i = 0; i < wellGarrisonSize(this.well); i++)
        if (!this.guards.some(s => s.index === i) && wellGuardStanding(ctx.state, this.post(i)) &&
            !(clock - (this.fallen.get(i) ?? -Infinity) < TUNING.combat.wells.relief)) this.enlist(i, true);
    }
    const intruder = player.alive();
    if (intruder && !this.warned) ctx.events.emit('toast', {
      text: ctx.state.infectedAt ? '墨泉边的人朝你转过身来' : '守泉人：「退后！这口墨泉我们守着。」',
    });
    this.warned = intruder;
    const ground = ctx.wilderness.heightAt;
    const visitors = ctx.state.observing ? [] : [player.position];
    for (const { actor, fighter, post, heading } of this.guards) {
      if (intruder && fighter.alive && !fighter.target && fighter.battles.visible(fighter.physics, fighter.position, player.position))
        fighter.target = player;
      fighter.update(dt, ground, visitors);
      if (fighter.busy) {
        const foe = fighter.target?.position;
        actor.root.rotation.y = fighter.facing = fighter.approachHeading ?? (foe ?
          Math.atan2(foe.x - fighter.position.x, foe.z - fighter.position.z) : fighter.facing);
        actor.combatPose(dt, fighter, fighter.position.distanceToSquared(player.position));
      } else {
        const yaw = walkNpc(fighter, post, ground, visitors, dt);
        actor.root.rotation.y = fighter.facing = yaw ?? heading;
        // Standing at a post isn't a close conversation. Keep distance cadence while idle too.
        actor.update(dt, false, yaw === undefined ? 'idle' : 'walk', undefined,
          fighter.position.distanceToSquared(player.position));
      }
    }
  }

  private release({ actor, fighter }: Sentry): void {
    fighter.dispose();
    actor.root.removeFromParent();
    actor.dispose();
  }

  private clear(): void {
    for (const s of this.guards) this.release(s);
    this.guards.length = 0;
    this.mustered = false;
  }

  dispose(): void {
    this.disposed = true;
    this.clear();
  }
}
