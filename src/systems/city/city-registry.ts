// City skeletons are deterministic, so they are generated on demand and cached for the session.
// Cities near the player are also worked out ahead of time in a worker (layout, geometry,
// colliders), so neither the first mention of a city's name nor walking into it stalls a frame.
import { Mesh } from 'three';
import { fromGeometryData } from '@/engine/render/geometry-builder';
import { makeInkMaterial, NO_SHADOW_LAYER } from '@/engine/render/ink-material';
import type { BuiltCity, CityApi, GameContext } from '@/game/types';
import { type CityLayout, townLayout } from '@/world/city/layout';
import { TUNING } from '@/content/tuning';
import { savedProgress } from '@/world/state';
import { type Entrance, townDistance } from '@/world/wilderness/generator';
import type { CityJob, CityResult, OutingBatch } from './city-worker';
import type { Outing, OutingRequest } from '@/world/city/resident-routine';
import { cityColliders } from './city-colliders';

/** At most two unclaimed towns. Near houses and yard trees are built separately. */
const KEEP_BUILT = 2;

export class CityRegistry implements CityApi {
  private readonly layouts = new Map<string, CityLayout>();
  private readonly entrances = new Map<string, Entrance>();
  /** Finished in the worker and not yet taken, oldest first. */
  private readonly built = new Map<string, BuiltCity>();
  private readonly pending = new Set<string>();
  private readonly aerial = new Map<string, Mesh>();
  private aerialMaterial?: ReturnType<typeof makeInkMaterial>;
  private aerialRequest?: Entrance;
  private aerialTargets: Entrance[] = [];
  private surveyX = Infinity;
  private surveyZ = Infinity;
  private worker: Worker | null = null;
  /** A worker that failed once is not tried again this session. */
  private workerFailed = false;
  private nextBatch = 0;
  private routes?: { batch: number; finish: (outings: Outing[]) => void };

  constructor(private readonly ctx: GameContext) {}

  prefetch(entrance: Entrance): void {
    const id = entrance.cityId;
    if (this.pending.has(id) || this.built.has(id)) return;
    const worker = this.ensureWorker();
    // no workers (tests): there is nothing to gain by building early on the main thread
    if (!worker) return;
    this.entrances.set(id, entrance);
    this.pending.add(id);
    worker.postMessage(this.job(entrance));
  }

  private job(entrance: Entrance): CityJob {
    return {
      town: entrance,
      worldSeed: this.ctx.wilderness.seed,
      terrainVersion: this.ctx.wilderness.terrainVersion,
      circumference: this.ctx.wilderness.planet?.circumference,
      legacyTowns: this.ctx.wilderness.legacyTowns,
    };
  }

  /** Keep only nearby silhouettes. Never queue a line of cities behind
   * a fast flight or force a layout on the main thread on worker failure. */
  updateAerial(highFlight: boolean): void {
    if (!highFlight) {
      if (this.surveyX === Infinity) return;
      this.surveyX = this.surveyZ = Infinity;
      this.aerialTargets = [];
    } else {
      const { x, z } = this.ctx.player.position;
      if (Math.abs(x - this.surveyX) > 32 || Math.abs(z - this.surveyZ) > 32) {
        this.surveyX = x;
        this.surveyZ = z;
        this.aerialTargets = this.ctx.wilderness
          .entrancesNear(x, z, 1)
          .filter((e) => townDistance(e, x, z) < 900)
          .sort((a, b) => townDistance(a, x, z) - townDistance(b, x, z))
          .slice(0, 3);
      }
    }
    const near = this.aerialTargets;
    for (const [id, mesh] of this.aerial) {
      if (near.some((e) => e.cityId === id)) continue;
      mesh.removeFromParent();
      mesh.geometry.dispose();
      this.aerial.delete(id);
    }
    if (this.aerialRequest || this.pending.size || this.routes) return;
    const next = near.find((e) => !this.aerial.has(e.cityId));
    if (!next) return;
    const worker = this.ensureWorker();
    if (!worker) return;
    this.aerialRequest = next;
    worker.postMessage({ ...this.job(next), aerial: true } satisfies CityJob);
  }

  nameOf(entrance: Entrance): string | null {
    const l = this.layouts.get(entrance.cityId);
    if (l) return l.name;
    this.prefetch(entrance);
    return null;
  }

  ready(id: string): boolean {
    return this.built.has(id);
  }

  isPending(id: string): boolean {
    return this.pending.has(id);
  }

  takeBuilt(id: string): BuiltCity | undefined {
    const b = this.built.get(id);
    this.built.delete(id);
    return b;
  }

  /** Never queue routes behind mesh builds, or let a lost worker reply block startup. */
  planOutings(cityId: string, requests: OutingRequest[]): Promise<Outing[]> | undefined {
    const worker = this.worker;
    if (!worker || this.pending.size || this.routes) return;
    const batch = ++this.nextBatch;
    return new Promise((resolve) => {
      const finish = (outings: Outing[]) => {
        clearTimeout(timeout);
        this.routes = undefined;
        resolve(outings);
      };
      const timeout = setTimeout(() => finish([]), 1000);
      this.routes = { batch, finish };
      try {
        worker.postMessage({ cityId, batch, requests } satisfies OutingBatch);
      } catch {
        finish([]);
      }
    });
  }

  private ensureWorker(): Worker | null {
    if (this.worker || this.workerFailed || typeof Worker === 'undefined') return this.worker;
    try {
      this.worker = new Worker(new URL('./city-worker.ts', import.meta.url), { type: 'module' });
    } catch (error) {
      console.warn('city worker unavailable; using incremental local construction', error);
      this.workerFailed = true;
      return null;
    }
    this.worker.addEventListener('message', (event: MessageEvent<CityResult>) => {
      if ('aerial' in event.data) {
        const town = this.aerialRequest;
        this.aerialRequest = undefined;
        if (town?.cityId !== event.data.cityId || !this.aerialTargets.some((e) => e.cityId === town.cityId)) return;
        const mesh = new Mesh(fromGeometryData(event.data.aerial), (this.aerialMaterial ??= makeInkMaterial()));
        mesh.position.set(town.ox, 0, town.oz);
        mesh.layers.set(NO_SHADOW_LAYER);
        mesh.name = 'aerial-town';
        this.aerial.set(town.cityId, mesh);
        this.ctx.renderer.scene.add(mesh);
        return;
      }
      if ('batch' in event.data) {
        if (this.routes?.batch === event.data.batch) this.routes.finish(event.data.outings);
        return;
      }
      const { cityId, layout, built } = event.data;
      // a layout made on the main thread meanwhile is identical; keep whichever came first
      if (layout && !this.layouts.has(cityId)) this.layouts.set(cityId, layout);
      // Keep the request pending until its geometry arrives; repeated prefetches must not
      // enqueue duplicate builds after the worker publishes its early layout.
      if (!built) return;
      this.pending.delete(cityId);
      this.built.set(cityId, { tiles: built.tiles, boxes: cityColliders(built.boxes) });
      while (this.built.size > KEEP_BUILT) this.built.delete(this.built.keys().next().value!);
    });
    this.worker.addEventListener('error', (e) => {
      // building on the main thread still works; just stop asking the worker
      console.warn('city worker failed; cities will be built when entered', e.message);
      this.worker?.terminate();
      this.worker = null;
      this.workerFailed = true;
      this.pending.clear();
      this.aerialRequest = undefined;
      this.routes?.finish([]);
    });
    return this.worker;
  }

  dispose(): void {
    this.updateAerial(false);
    this.aerialMaterial?.dispose();
    this.routes?.finish([]);
    this.worker?.terminate();
    this.worker = null;
  }

  layout(entrance: Entrance): CityLayout {
    let l = this.layouts.get(entrance.cityId);
    if (!l) {
      l = townLayout(entrance, this.ctx.wilderness);
      this.layouts.set(entrance.cityId, l);
      this.entrances.set(entrance.cityId, entrance);
    }
    return l;
  }

  byId(id: string): CityLayout | undefined {
    return this.layouts.get(id);
  }

  entranceOf(id: string): Entrance | undefined {
    if (this.entrances.has(id)) return this.entrances.get(id);
    // ids are "c<cx>_<cz>": find the entrance by looking at that chunk's grid cell
    const m = /^c(-?\d+)_(-?\d+)$/.exec(id);
    if (!m) return undefined;
    const size = TUNING.world.chunkSize;
    const e = this.ctx.wilderness
      .entrancesNear((Number(m[1]) + 0.5) * size, (Number(m[2]) + 0.5) * size, 0)
      .find((x) => x.cityId === id);
    if (e) this.entrances.set(id, e);
    return e;
  }

  progress(id: string): number {
    return savedProgress(this.ctx.state, id);
  }
}
