import type { Waypoint } from './path';

export interface PathJob {
  readonly owner: object;
  readonly steps: Generator<void, Waypoint[] | null>;
  done: boolean;
  cancelled: boolean;
  result: Waypoint[] | null;
}

export interface OutingPlanner {
  readonly urgent: boolean;
  /** Advance one population. False means no pending work remains. */
  advance(until: number): boolean;
}

const FRAME_MS = 1.5;
const SLICE_MS = 0.5;

/** One per world. Movement and alarm routes get first use of the frame budget.
 * Residents and farm households share the remainder after their surveys run. */
export class PathQueue {
  private readonly jobs = new Set<PathJob>();
  private readonly populations = new Set<OutingPlanner>();
  private first = true;
  private spent = 0;
  private urgentSlices = 0;

  setFrameMode(first: boolean): void {
    this.first = first;
    if (first) this.spent = 0;
  }

  requestOutings(planner: OutingPlanner): void {
    this.populations.add(planner);
  }

  removeOutings(planner: OutingPlanner): void {
    this.populations.delete(planner);
  }

  add(owner: object, steps: PathJob['steps']): PathJob {
    const job = { owner, steps, done: false, cancelled: false, result: null };
    this.jobs.add(job);
    return job;
  }

  cancel(job: PathJob): void {
    const pending = this.jobs.delete(job);
    job.cancelled = true;
    if (pending) job.steps.return(null);
  }

  remove(owner: object): void {
    for (const job of this.jobs) if (job.owner === owner) this.cancel(job);
  }

  clear(): void {
    for (const job of this.jobs) this.cancel(job);
    this.populations.clear();
  }

  update(): void {
    if (!this.first || !this.jobs.size) return;
    const start = performance.now();
    const until = start + FRAME_MS - (this.populations.size ? SLICE_MS : 0);
    for (let step = 0; step < 12 && this.jobs.size && performance.now() < until; step++) {
      const job = this.jobs.values().next().value!;
      this.jobs.delete(job);
      const result = job.steps.next();
      if (result.done) {
        job.done = true;
        job.result = result.value;
      } else this.jobs.add(job);
    }
    this.spent = performance.now() - start;
  }

  updateOutings(): void {
    if (!this.first || !this.populations.size || this.spent >= FRAME_MS) return;
    const until = performance.now() + FRAME_MS - this.spent;
    // A time cap and a turn cap keep even very cheap work bounded. Rotate
    // populations and give routine outings a turn after two urgent slices.
    for (let turn = 0; turn < 12 && this.populations.size; turn++) {
      const now = performance.now();
      if (now >= until) return;
      let next = this.populations.values().next().value!;
      for (const planner of this.populations) {
        if (planner.urgent === (this.urgentSlices < 2)) {
          next = planner;
          break;
        }
      }
      this.urgentSlices = next.urgent ? this.urgentSlices + 1 : 0;
      this.populations.delete(next);
      const deadline = this.populations.size ? Math.min(until, now + SLICE_MS) : until;
      if (next.advance(deadline)) this.populations.add(next);
    }
  }
}
