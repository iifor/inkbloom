import type { Object3D, Vector3 } from 'three';
import type { GameContext } from '@/game/types';
import { wellGarrisonSize, type InkWell } from '@/world/wilderness/ink-wells';
import { npcBattles, NpcFighter, type NpcEnemy } from '../combat/npc-combat';
import { ResidentFigure, loadVillager } from '../figures/kaykit-villager';
import { npcSpawnPosition, walkNpc } from '../figures/npc-walking';

interface Sentry {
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

  private inside = (p: Vector3) => Math.hypot(p.x - this.well.x, p.z - this.well.z) <= 11 &&
    Math.abs(p.y - this.ctx.wilderness.heightAt(p.x, p.z)) < 3;

  private async muster(): Promise<void> {
    this.loading = true;
    try {
      const source = await loadVillager('knight');
      if (this.disposed) return;
      const { well, ctx } = this;
      const count = wellGarrisonSize(well);
      const ground = ctx.wilderness.heightAt;
      for (let i = 0; i < count; i++) {
        const heading = i * 2 * Math.PI / count + well.seed % 6;
        const post = npcSpawnPosition(this.player.physics, {
          x: well.x + 5 * Math.sin(heading), z: well.z + 5 * Math.cos(heading),
        }, ground);
        const actor = new ResidentFigure(source, i * 0.37, undefined, well.seed + i, ground);
        actor.root.name = '墨泉守卫';
        actor.root.position.copy(post);
        actor.root.rotation.y = heading;
        const fighter = new NpcFighter(npcBattles(ctx), this.player.physics, actor.root.position, undefined, 'guard');
        fighter.defends = this.inside;
        this.guards.push({ actor, fighter, post, heading });
        this.root.add(actor.root);
      }
    } catch (error) {
      this.clear();
      this.retryAt = this.ctx.state.clock + 20;
      console.warn('墨泉守卫模型加载失败', error);
    } finally {
      this.loading = false;
    }
  }

  update(dt: number): void {
    const { ctx, player } = this;
    if (!this.guards.length && !this.loading && ctx.state.clock >= this.retryAt) void this.muster();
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

  private clear(): void {
    for (const { actor, fighter } of this.guards) {
      fighter.dispose();
      actor.root.removeFromParent();
      actor.dispose();
    }
    this.guards.length = 0;
  }

  dispose(): void {
    this.disposed = true;
    this.clear();
  }
}
