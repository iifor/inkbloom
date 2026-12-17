// Debounced autosave: after any accepted patch, on scene changes, and periodically for the
// player's position. Browser storage is synchronous, so prefer idle time for autosaves.
import { TUNING } from '@/content/tuning';
import type { GameContext, System } from '@/game/types';
import type { WorldStore } from '@/world/store';
import { recordFootprint } from '@/world/planet/footprints';

export class SaveSystem implements System {
  readonly id = 'save';
  private dirtyAt: number | null = null;
  private positionT = 10;
  private saving = false;
  private idleSave: number | undefined;
  private exploring = false;
  private lastX = NaN;
  private lastZ = NaN;
  private readonly release: (() => void)[] = [];

  constructor(
    private readonly ctx: GameContext,
    private readonly store: WorldStore,
  ) {
    this.release.push(ctx.events.on('patch:applied', () => this.markDirty()));
    this.release.push(ctx.events.on('scene:entered', () => this.markDirty()));
  }

  markDirty(): void {
    this.dirtyAt ??= performance.now();
  }

  beginExploring(): void {
    this.exploring = !!this.ctx.wilderness.planet && !this.ctx.net;
    this.visit();
  }

  private visit(): void {
    if (!this.exploring) return;
    const { position } = this.ctx.player;
    if (position.x === this.lastX && position.z === this.lastZ) return;
    this.lastX = position.x;
    this.lastZ = position.z;
    if (recordFootprint(this.ctx.state.explored, this.ctx.wilderness.planet!, position)) this.markDirty();
  }

  update(dt: number): void {
    this.visit();
    this.positionT -= dt;
    if (this.positionT <= 0) {
      this.positionT = 10;
      this.markDirty();
    }
    if (this.saving || this.idleSave !== undefined || this.dirtyAt === null ||
        performance.now() - this.dirtyAt <= TUNING.save.debounceMs) return;
    if (!this.ctx.net && typeof requestIdleCallback === 'function' && typeof cancelIdleCallback === 'function') {
      this.idleSave = requestIdleCallback(() => {
        this.idleSave = undefined;
        void this.flush();
      }, { timeout: 500 });
    } else void this.flush();
  }

  private cancelPending(): void {
    if (this.idleSave === undefined) return;
    cancelIdleCallback(this.idleSave);
    this.idleSave = undefined;
  }

  async flush(): Promise<void> {
    this.cancelPending();
    if (this.saving) return;
    this.visit();
    this.saving = true;
    this.dirtyAt = null;
    const { player, scenes, state } = this.ctx;
    const { ref } = scenes.active;
    // coordinates inside an instance mean nothing out here: keep where they went in
    if (ref.kind !== 'arena')
      state.player = {
        scene: ref,
        x: player.position.x,
        y: player.position.y,
        z: player.position.z,
        yaw: player.yaw,
      };
    try {
      await this.store.save(state);
    } catch (e) {
      this.ctx.events.emit('toast', { text: `保存失败：${(e as Error).message}`, seconds: 6 });
    } finally {
      this.saving = false;
    }
  }

  dispose(): void {
    this.cancelPending();
    for (const r of this.release) r();
  }
}
