import { KayKitVillager, loadVillager, type VillagerModel } from '@/systems/figures/kaykit-villager';
import { finishSteps } from '@/world/math/steps';

export interface ResidentRequest {
  id: string;
  model: VillagerModel;
  seed: number;
  phase: number;
}

interface Job {
  request: ResidentRequest;
  steps?: Generator<void, KayKitVillager>;
  ready?: KayKitVillager;
}

function matches(a: ResidentRequest, b: ResidentRequest): boolean {
  return a.id === b.id && a.model === b.model && a.seed === b.seed && a.phase === b.phase;
}

/** A few upcoming rigs, each owned by one future resident. Never recycle a live
 * person's mixer, pose, infection state or interaction handlers into another. */
export class ResidentPreload {
  private jobs: Job[] = [];
  private readonly sources = new Map<VillagerModel, Awaited<ReturnType<typeof loadVillager>>>();
  private readonly retryAt = new Map<VillagerModel, number>();
  private disposed = false;

  constructor(private readonly ground?: (x: number, z: number) => number) {}

  private source(key: VillagerModel) {
    const source = this.sources.get(key);
    if (!source && !this.disposed && performance.now() >= (this.retryAt.get(key) ?? 0)) {
      this.retryAt.set(key, Infinity);
      void loadVillager(key).then(model => {
        if (!this.disposed) this.sources.set(key, model);
      }, () => this.retryAt.set(key, performance.now() + 15000));
    }
    return source;
  }

  /** Reconcile on a visibility survey, keeping progress through turns. */
  plan(nearest: readonly ResidentRequest[]): void {
    const next: Job[] = [];
    for (const request of nearest) {
      if (next.length === 4) break;
      if (next.some(j => j.request.id === request.id)) continue;
      next.push(this.jobs.find(j => matches(j.request, request)) ?? { request });
    }
    // Unfinished jobs only own detached CPU data, never the shared GLTF or GPU buffers.
    for (const job of this.jobs) if (!next.includes(job)) job.ready?.dispose();
    this.jobs = next;
  }

  advance(until: number): void {
    for (const job of this.jobs) {
      if (job.ready) continue;
      if (performance.now() >= until) return;
      const { model, phase, seed } = job.request;
      const source = this.source(model);
      if (!source) continue;
      const steps = job.steps ??= KayKitVillager.prepare(source, phase, seed, this.ground);
      do {
        const next = steps.next();
        if (next.done) {
          job.ready = next.value;
          job.steps = undefined;
          break;
        }
      } while (performance.now() < until);
    }
  }

  /** A teleport or close encounter can consume partially prepared work immediately. */
  take(request: ResidentRequest): KayKitVillager | undefined {
    const index = this.jobs.findIndex(j => matches(j.request, request));
    if (index >= 0) {
      const job = this.jobs.splice(index, 1)[0]!;
      if (job.ready) return job.ready;
      if (job.steps) return finishSteps(job.steps);
    }
    const source = this.source(request.model);
    if (source) return new KayKitVillager(source, request.phase, undefined, request.seed, this.ground);
  }

  dispose(): void {
    this.disposed = true;
    this.plan([]);
    this.sources.clear();
  }
}
