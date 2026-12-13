// Main-thread coordinator for wilderness-worker.ts: dispatches chunk and distant-landscape
// builds off the UI thread, buffers completed zero-copy GeometryData payloads, and falls back
// cleanly to main-thread generation when Workers are unavailable (Node/tests) or fail.
import type { GeometryData } from '@/engine/render/geometry-builder';
import { chunkKey } from '@/world/wilderness/chunk';
import type { Wilderness } from '@/world/wilderness/generator';
import { pathsOf } from '@/world/wilderness/paths';
import type { LandscapeTile } from '@/world/wilderness/landscape';
import type { PrebuiltChunk, WildernessJob, WildernessResult, WildernessWorldConfig } from './wilderness-worker';

const MAX_INFLIGHT_CHUNKS = 3;
const MAX_INFLIGHT_LANDSCAPE = 6;
const MAX_READY_CHUNKS = 12;
const MAX_READY_LANDSCAPE = 64;

export interface WorkerLike {
  postMessage(message: WildernessJob): void;
  addEventListener(type: 'message', listener: (event: MessageEvent<WildernessResult>) => void): void;
  addEventListener(type: 'error', listener: (event: ErrorEvent) => void): void;
  terminate(): void;
}

export class WildernessWorkerClient {
  private worker: WorkerLike | null = null;
  private failed = false;
  private disposed = false;
  private readonly chunkPending = new Set<string>();
  private readonly chunkReady = new Map<string, PrebuiltChunk>();
  private readonly landscapePending = new Set<string>();
  private readonly landscapeReady = new Map<string, GeometryData>();
  private readonly config: WildernessWorldConfig;

  constructor(
    private readonly w: Wilderness,
    private readonly createWorker?: () => WorkerLike,
  ) {
    this.config = {
      worldSeed: w.seed,
      terrainVersion: w.terrainVersion,
      circumference: w.planet?.circumference,
      legacyTowns: w.legacyTowns,
    };
  }

  get available(): boolean {
    return !this.disposed && !this.failed && (!!this.createWorker || typeof Worker !== 'undefined');
  }

  get inFlightChunks(): number {
    return this.chunkPending.size;
  }

  get inFlightLandscape(): number {
    return this.landscapePending.size;
  }

  isChunkPending(key: string): boolean {
    return this.chunkPending.has(key);
  }

  hasChunk(key: string): boolean {
    return this.chunkReady.has(key);
  }

  takeChunk(key: string): PrebuiltChunk | undefined {
    const item = this.chunkReady.get(key);
    if (item) this.chunkReady.delete(key);
    return item;
  }

  requestChunk(
    cx: number,
    cz: number,
    peacefulVillageChance: number,
    peacefulOverrides: readonly (readonly [string, boolean])[],
  ): boolean {
    const key = chunkKey(cx, cz);
    if (this.chunkPending.has(key) || this.chunkReady.has(key)) return true;
    if (this.chunkPending.size >= MAX_INFLIGHT_CHUNKS) return false;
    const worker = this.ensureWorker();
    if (!worker) return false;
    this.chunkPending.add(key);
    worker.postMessage({
      kind: 'chunk',
      key,
      cx,
      cz,
      peacefulVillageChance,
      peacefulOverrides,
      ...this.config,
    });
    return true;
  }

  pruneChunks(keep: (cx: number, cz: number) => boolean): void {
    for (const [key, item] of this.chunkReady) {
      if (!keep(item.cx, item.cz)) this.chunkReady.delete(key);
    }
  }

  isLandscapePending(key: string): boolean {
    return this.landscapePending.has(key);
  }

  hasLandscape(key: string): boolean {
    return this.landscapeReady.has(key);
  }

  takeLandscape(key: string): GeometryData | undefined {
    const item = this.landscapeReady.get(key);
    if (item) this.landscapeReady.delete(key);
    return item;
  }

  requestLandscape(tile: LandscapeTile): boolean {
    const key = tile.key;
    if (this.landscapePending.has(key) || this.landscapeReady.has(key)) return true;
    if (this.landscapePending.size >= MAX_INFLIGHT_LANDSCAPE) return false;
    const worker = this.ensureWorker();
    if (!worker) return false;
    this.landscapePending.add(key);
    worker.postMessage({
      kind: 'landscape',
      tile,
      ...this.config,
    });
    return true;
  }

  pruneLandscape(keep: ReadonlySet<string>): void {
    for (const key of this.landscapeReady.keys()) {
      if (!keep.has(key)) this.landscapeReady.delete(key);
    }
  }

  private ensureWorker(): WorkerLike | null {
    if (this.worker || this.failed || this.disposed) return this.worker;
    if (!this.createWorker && typeof Worker === 'undefined') return null;
    try {
      this.worker = this.createWorker
        ? this.createWorker()
        : new Worker(new URL('./wilderness-worker.ts', import.meta.url), { type: 'module' });
    } catch (e) {
      console.warn('wilderness worker unavailable; falling back to main thread', e);
      this.failed = true;
      return null;
    }
    this.worker.addEventListener('message', (event: MessageEvent<WildernessResult>) => {
      if (this.disposed) return;
      const msg = event.data;
      if (msg.kind === 'chunk') {
        // Import immediately, even if a turn or a teleport discards the chunk.
        // The worker sends each route only on its first completed calculation.
        pathsOf(this.w).supplyTrails(msg.routes);
        this.chunkPending.delete(msg.key);
        this.chunkReady.set(msg.key, msg);
        while (this.chunkReady.size > MAX_READY_CHUNKS)
          this.chunkReady.delete(this.chunkReady.keys().next().value!);
      } else {
        this.landscapePending.delete(msg.key);
        this.landscapeReady.set(msg.key, msg.geometry);
        while (this.landscapeReady.size > MAX_READY_LANDSCAPE)
          this.landscapeReady.delete(this.landscapeReady.keys().next().value!);
      }
    });
    this.worker.addEventListener('error', (e) => {
      console.warn('wilderness worker failed; falling back to main thread', e.message);
      this.worker?.terminate();
      this.worker = null;
      this.failed = true;
      this.chunkPending.clear();
      this.landscapePending.clear();
    });
    return this.worker;
  }

  dispose(): void {
    this.disposed = true;
    this.worker?.terminate();
    this.worker = null;
    this.chunkPending.clear();
    this.chunkReady.clear();
    this.landscapePending.clear();
    this.landscapeReady.clear();
  }
}
