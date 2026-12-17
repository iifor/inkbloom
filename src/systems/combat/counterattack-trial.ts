import type { GameContext } from '@/game/types';
import { COUNTERATTACK, canStartCounterattack, type Counterattack } from '@/world/counterattack';
import { seepingWellsNear } from '@/world/wilderness/ink-spread';

/** Shared save chooses the trial; actors still use the existing local NPC simulation. */
export class CounterattackTrial {
  private seen: number | undefined;
  private retry = 0;
  private finishRetry = 0;
  private threat = 0;
  private threatAt = -Infinity;
  private readonly readyAt: number;
  constructor(private readonly ctx: GameContext, private readonly city: string) {
    this.seen = ctx.state.cities.get(city)?.counterattack?.at;
    this.readyAt = ctx.state.clock + COUNTERATTACK.warmup;
  }
  get record() { return this.ctx.state.cities.get(this.city)?.counterattack; }
  get ready(): boolean {
    return !this.ctx.arena?.inside && this.ctx.state.clock >= this.readyAt &&
      this.ctx.state.clock >= this.retry && canStartCounterattack(this.ctx.state, this.city, this.nearbyWells());
  }
  /** The same count the server makes, refreshed now and then: wells change slowly. */
  private nearbyWells(): number {
    const { ctx } = this;
    if (ctx.state.clock - this.threatAt < 10) return this.threat;
    this.threatAt = ctx.state.clock;
    const e = ctx.cities?.entranceOf?.(this.city);
    this.threat = e && ctx.wilderness ? seepingWellsNear(ctx.wilderness, ctx.state, e.x, e.z, COUNTERATTACK.threatChunks,
      id => ctx.cities.progress(id)).length : 0;
    return this.threat;
  }
  request(mode: Counterattack['mode'], gate = 0): void {
    if (!this.ready) return;
    this.retry = this.ctx.state.clock + 12;
    this.ctx.apply({ kind: 'startCounterattack', city: this.city, mode, gate });
  }
  /** Never respawn a saved trial after scene reload or joining halfway through it. */
  take(mode: Counterattack['mode']): Counterattack | undefined {
    const record = this.record;
    if (!record || record.mode !== mode || record.at === this.seen) return;
    this.seen = record.at;
    if (!record.finished && this.ctx.state.clock - record.at < 12) return record;
  }
  finish(): void {
    if (this.record && !this.record.finished && this.ctx.state.clock >= this.finishRetry) {
      this.finishRetry = this.ctx.state.clock + 12;
      this.ctx.apply({ kind: 'finishCounterattack', city: this.city });
    }
  }
}

/** Conservative: even partially forward positions are deferred, including behind scenery. */
export function safeCounterattackSpawn(ctx: GameContext, at: { x: number; y: number; z: number }): boolean {
  const { eye, forward, position } = ctx.player;
  const dx = at.x - eye.x, dy = at.y - eye.y, dz = at.z - eye.z;
  return Math.hypot(at.x - position.x, at.z - position.z) >= COUNTERATTACK.spawnDistance &&
    (dx * forward.x + dy * forward.y + dz * forward.z) < -0.15 * Math.hypot(dx, dy, dz) &&
    (!ctx.net || !!ctx.net.spawnAreaClear?.(at.x, at.z, COUNTERATTACK.spawnDistance + 3));
}
