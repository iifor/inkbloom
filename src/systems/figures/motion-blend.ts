import type { AnimationAction } from 'three';

const isStride = (action: AnimationAction) =>
  /^(Walk|Run|Sprint|Walk_Carry|Run_Carry)$/.test(action.getClip().name);

/** Interrupted transitions start from the actual mixture, including the returning clip. */
export class MotionBlend {
  private readonly weights = new Map<AnimationAction, number>();
  private target?: AnimationAction;
  private duration = 0;
  private elapsed = 0;
  private cadence = 0;
  private fast = 0;

  start(previous: AnimationAction | undefined, next: AnimationAction, duration: number): void {
    if (previous) this.weights.set(previous, previous.getEffectiveWeight());
    for (const action of this.weights.keys()) this.weights.set(action, action.getEffectiveWeight());
    if (!this.weights.has(next)) {
      next
        .reset()
        .setEffectiveTimeScale(1)
        .setEffectiveWeight(previous ? 0 : 1)
        .play();
      this.weights.set(next, previous ? 0 : 1);
    }
    // Keep the same support leg even after an interrupted change of pace.
    this.cadence = 0;
    if (previous && isStride(previous) && isStride(next)) {
      next.time = (previous.time / previous.getClip().duration) * next.getClip().duration;
      this.cadence = previous.getEffectiveTimeScale() / previous.getClip().duration;
      next.setEffectiveTimeScale(this.cadence * next.getClip().duration);
    }
    this.target = next;
    this.duration = duration;
    this.elapsed = 0;
  }

  /** All contributing clips advance on one footfall clock. Use the
   * weighted support distance so the grounded ankle counters translation. */
  ground(
    target: AnimationAction,
    dt: number,
    speed: number,
    walkMetres: number,
    sprint?: AnimationAction,
    resume?: number,
  ): void {
    if (target !== this.target) this.start(target, target, 0);
    const running = target.getClip().name === 'Run';
    const runMetres = walkMetres * (3.56 / 2.69);
    const sprintMetres = 4.5;
    const jogSpeed = runMetres / target.getClip().duration;
    const desired =
      sprint && running
        ? Math.max(
            0,
            Math.min(1, (Math.abs(speed) - jogSpeed) / (sprintMetres / sprint.getClip().duration - jogSpeed)),
          )
        : 0;
    // Limit discontinuities in replicated speed without lagging ordinary acceleration.
    this.fast += Math.max(-10 * dt, Math.min(10 * dt, desired - this.fast));
    const fast = sprint ? this.fast : 0;
    if (fast && sprint && !this.weights.has(sprint)) {
      sprint.reset().setEffectiveWeight(0).play();
      this.weights.set(sprint, 0);
    }
    this.mix(dt, undefined, true, sprint, fast);
    let travel = 0,
      total = 0;
    for (const action of this.weights.keys()) {
      if (!isStride(action)) continue;
      const weight = action.getEffectiveWeight();
      const name = action.getClip().name;
      total += weight;
      travel += weight * (name === 'Sprint' ? sprintMetres : name === 'Run' ? runMetres : walkMetres);
    }
    // A dash or knockback can exceed the fastest naturally playable stride.
    const requested = Math.max(
      -2.45,
      Math.min(2.45, travel > 0 ? (speed * total) / travel : speed / walkMetres),
    );
    const previous = target.getEffectiveTimeScale() / target.getClip().duration;
    const change = 8 * dt;
    const hz = this.cadence
      ? previous + Math.max(-change, Math.min(change, requested - previous))
      : requested;
    const phase = resume === undefined ? target.time / target.getClip().duration : (resume - dt * hz + 1) % 1;
    for (const action of this.weights.keys()) {
      if (!isStride(action)) continue;
      const duration = action.getClip().duration;
      action.time = phase * duration;
      action.setEffectiveTimeScale(hz * duration);
    }
  }

  get blendingLegs(): boolean {
    for (const action of this.weights.keys()) {
      const w = action.getEffectiveWeight();
      if (w > 1e-5 && w < 0.99999 && (isStride(action) || action.getClip().name.startsWith('Jump')))
        return true;
    }
    return false;
  }

  advance(dt: number, loopTime?: number): void {
    this.mix(dt, loopTime, false);
  }

  private mix(
    dt: number,
    loopTime: number | undefined,
    ground: boolean,
    sprint?: AnimationAction,
    fast = 0,
  ): void {
    if (!this.target) return;
    this.elapsed += dt;
    const t = this.duration ? Math.min(1, this.elapsed / this.duration) : 1;
    const ease = t * t * (3 - 2 * t);
    for (const [action, from] of this.weights) {
      // Ink locomotion is sampled by absolute time with mixer.update(0).
      // Keep outgoing loops ticking too, since they can become the target again.
      if (loopTime !== undefined && action !== this.target) {
        const clip = action.getClip();
        if (/^(Idle|Walk|Run|Swim|TreadWater|Hover|Flying)$/.test(clip.name))
          action.time = loopTime % clip.duration;
      }
      if (!ground && loopTime === undefined && this.cadence && isStride(action)) {
        // Studio playback has no world velocity. Ease toward the new clip's natural tempo.
        const hz = this.cadence * (1 - ease) + ease / this.target.getClip().duration;
        action.setEffectiveTimeScale(action.getClip().duration * hz);
      }
      const goal = action === this.target ? 1 - fast : action === sprint ? fast : 0;
      action.setEffectiveWeight(from * (1 - ease) + goal * ease);
      if (t === 1 && action !== this.target && !goal) {
        action.stop();
        this.weights.delete(action);
      }
    }
    if (t === 1 && !ground) this.clear();
  }

  // Explicit attack samples take over the mixer and stop its actions themselves.
  clear(): void {
    this.target = undefined;
    this.weights.clear();
    this.fast = 0;
  }
}
