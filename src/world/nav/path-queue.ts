import type { Waypoint } from './path';

export interface PathJob {
  readonly owner: object;
  readonly steps: Generator<void, Waypoint[] | null>;
  done: boolean;
  cancelled: boolean;
  result: Waypoint[] | null;
}

/** All villagers share this budget, including local avoidance and alarm routes. */
export class PathQueue {
  private readonly jobs = new Set<PathJob>();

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
  }

  update(): void {
    const until = performance.now() + 1.5;
    for (let step = 0; step < 12 && this.jobs.size && performance.now() < until; step++) {
      const job = this.jobs.values().next().value!;
      this.jobs.delete(job);
      const result = job.steps.next();
      if (result.done) {
        job.done = true;
        job.result = result.value;
      } else this.jobs.add(job);
    }
  }
}
