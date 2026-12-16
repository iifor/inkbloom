// Runs systems in order every animation frame. A frame that throws stops the loop instead of
// repeating a broken state; the error is reported through onError.
import type { System } from './types';

const FIXED_DT = 1 / 60;
const MAX_SUBSTEPS = 3;

export class Loop {
  private frame = 0;
  private last = 0;
  private accumulator = 0;
  private running = false;
  private paused = false;
  private simulationOnly = false;
  private timer: ReturnType<typeof setTimeout> | undefined;
  /** Completed simulation updates, separate from the renderer's submitted frames. */
  steps = 0;
  /** Elapsed simulation time, including background steps but excluding dropped frames. */
  simulationMs = 0;
  /** While profiling (dev tools): milliseconds spent in each system and in drawing, summed. */
  profile: Map<string, number> | null = null;
  onProfileFrame?: (start: number, duration: number, steps: number) => void;

  constructor(
    private readonly systems: readonly System[],
    private readonly before: (first: boolean, simulationOnly: boolean) => void,
    private readonly after: () => void,
    private readonly onError: (e: unknown) => void,
    /** A local instance owns simulation and presentation until the player returns. */
    private readonly overrideSystems?: () => readonly System[] | undefined,
  ) {}

  get isRunning(): boolean {
    return this.running;
  }

  get isPaused(): boolean {
    return this.paused;
  }

  /** Unwatched AI clients must simulate even when their iframe is not being painted. */
  setSimulationOnly(value: boolean): void {
    if (this.simulationOnly === value) return;
    const restart = this.running;
    if (restart) this.stop();
    this.simulationOnly = value;
    if (restart) this.start();
  }

  /** Pause or resume simulation without stopping the render loop (single-player pause menu). */
  setPaused(paused: boolean): void {
    if (this.paused === paused) return;
    this.paused = paused;
    this.last = performance.now();
    this.accumulator = 0;
  }

  start(): void {
    if (this.running) return;
    this.running = true;
    this.last = performance.now();
    this.accumulator = 0;
    const tick = (): void => {
      if (!this.running) return;
      try {
        this.step();
        schedule();
      } catch (e) {
        this.running = false;
        this.onError(e);
      }
    };
    const schedule = () => {
      if (this.simulationOnly) this.timer = setTimeout(tick, 1000 / 30);
      else this.frame = requestAnimationFrame(tick);
    };
    schedule();
  }

  private runSubstep(dt: number, first: boolean): void {
    const profile = this.profile;
    const start = profile ? performance.now() : 0;
    this.before(first, this.simulationOnly);
    const systems = this.overrideSystems?.() ?? this.systems;
    if (!profile) {
      for (const s of systems) {
        if (!this.simulationOnly || !s.presentationOnly) s.update?.(dt);
      }
    } else {
      profile.set('(before)', (profile.get('(before)') ?? 0) + performance.now() - start);
      for (const s of systems) {
        if (this.simulationOnly && s.presentationOnly) continue;
        const t = performance.now();
        s.update?.(dt);
        profile.set(s.id, (profile.get(s.id) ?? 0) + performance.now() - t);
      }
    }
    this.simulationMs += dt * 1000;
    this.steps++;
  }

  /** One frame. Exposed so tooling can advance the game deterministically. */
  step(dtOverride?: number): void {
    const now = performance.now();
    const initialSteps = this.steps;
    const profile = this.profile;
    let alpha = 1;
    if (dtOverride !== undefined) {
      this.last = now;
      this.runSubstep(dtOverride, true);
    } else if (this.paused) {
      this.last = now;
      this.accumulator = 0;
    } else {
      const frameDt = Math.min(0.05, Math.max(0, (now - this.last) / 1000));
      this.last = now;
      this.accumulator += frameDt;
      let ran = 0;
      while (this.accumulator >= FIXED_DT - 1e-4 && ran < MAX_SUBSTEPS) {
        this.runSubstep(FIXED_DT, ran === 0);
        this.accumulator = Math.max(0, this.accumulator - FIXED_DT);
        ran++;
      }
      if (this.accumulator > FIXED_DT) this.accumulator = FIXED_DT;
      alpha = this.accumulator / FIXED_DT;
    }
    if (!this.simulationOnly) {
      const t = profile ? performance.now() : 0;
      if (!this.paused || dtOverride !== undefined)
        for (const s of this.overrideSystems?.() ?? this.systems) s.interpolate?.(alpha);
      const draw = profile ? performance.now() : 0;
      this.after();
      if (profile) {
        profile.set('(interpolate)', (profile.get('(interpolate)') ?? 0) + draw - t);
        profile.set('(draw)', (profile.get('(draw)') ?? 0) + performance.now() - draw);
      }
    }
    this.onProfileFrame?.(now, performance.now() - now, this.steps - initialSteps);
  }

  stop(): void {
    this.running = false;
    cancelAnimationFrame(this.frame);
    clearTimeout(this.timer);
    this.timer = undefined;
  }
}
