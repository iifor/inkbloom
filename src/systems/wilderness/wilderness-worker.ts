// Offloads wilderness chunk generation (data + terrain mesh + fauna/countryside sites)
// and distant landscape tile geometry onto a dedicated Web Worker.
// Same code, same seed: outputs are bit-identical to building on the main thread, and all
// typed-array buffers are transferred zero-copy via postMessage Transferables.
import { GeometryBuilder, geometryData, type GeometryData } from '@/engine/render/geometry-builder';
import { startsPeaceful } from '@/world/city/origin';
import { habitatAnimals, lifeInChunk, type LifeSite } from '@/world/wilderness/ambient-life';
import { chunkKey, generateWildChunkSteps, type WildChunk } from '@/world/wilderness/chunk';
import { countrysideSites, type CountrySite } from '@/world/wilderness/countryside';
import { createWilderness, type Wilderness } from '@/world/wilderness/generator';
import type { LandscapeTile } from '@/world/wilderness/landscape';
import type { TerrainVersion } from '@/world/wilderness/terrain-version';
import { pathsOf, type TrailResult } from '@/world/wilderness/paths';
import { buildTerrainSteps } from './build-chunk';
import { bakeFarmstead, type FarmPlacement } from './build-farmstead';
import { landscapeGeometry } from './distant-terrain';

export interface WildernessWorldConfig {
  readonly worldSeed: number;
  readonly terrainVersion: TerrainVersion;
  readonly circumference?: number;
  readonly legacyTowns: readonly string[];
}

export type WildernessJob =
  | ({
      readonly kind: 'chunk';
      readonly key: string;
      readonly cx: number;
      readonly cz: number;
      readonly peacefulVillageChance: number;
      readonly peacefulOverrides: readonly (readonly [string, boolean])[];
    } & WildernessWorldConfig)
  | ({
      readonly kind: 'landscape';
      readonly tile: LandscapeTile;
    } & WildernessWorldConfig);

export interface PrebuiltChunk {
  readonly key: string;
  readonly cx: number;
  readonly cz: number;
  readonly chunk: WildChunk;
  readonly terrain: GeometryData;
  /** Fixed walls, floors and furnishings are already part of terrain when present. */
  readonly farmPlacements?: FarmPlacement[];
  readonly fauna: LifeSite[];
  readonly outings: LifeSite[];
  readonly routes: TrailResult[];
  readonly sites: CountrySite[];
}

export type WildernessResult =
  | ({ readonly kind: 'chunk' } & PrebuiltChunk)
  | {
      readonly kind: 'landscape';
      readonly key: string;
      readonly tile: LandscapeTile;
      readonly geometry: GeometryData;
    };

/** Pure payload builder for a wilderness chunk, exported so tests can verify exact equivalence. */
export function buildChunkPayload(
  w: Wilderness,
  cx: number,
  cz: number,
  peacefulVillageChance: number,
  peacefulOverrides: readonly (readonly [string, boolean])[],
): { result: Extract<WildernessResult, { kind: 'chunk' }>; transfer: ArrayBuffer[] } {
  const routes: TrailResult[] = [];
  return pathsOf(w).recordTrails(routes, () =>
    buildRecordedChunk(w, cx, cz, peacefulVillageChance, peacefulOverrides, routes),
  );
}

function buildRecordedChunk(
  w: Wilderness,
  cx: number,
  cz: number,
  peacefulVillageChance: number,
  peacefulOverrides: readonly (readonly [string, boolean])[],
  routes: TrailResult[],
): ReturnType<typeof buildChunkPayload> {
  const overrides = peacefulOverrides.length ? new Map(peacefulOverrides) : null;
  const isPeaceful = (cityId: string): boolean =>
    overrides?.get(cityId) ?? startsPeaceful(w.seed, cityId, peacefulVillageChance);
  const chunkSteps = generateWildChunkSteps(w, cx, cz, isPeaceful);
  let chunkNext = chunkSteps.next();
  while (!chunkNext.done) chunkNext = chunkSteps.next();
  const chunk = chunkNext.value;
  const g = new GeometryBuilder();
  const steps = buildTerrainSteps(chunk, w, g);
  while (!steps.next().done);
  const farmPlacements = chunk.farmstead ? bakeFarmstead(g, w, chunk.farmstead) : undefined;
  const built = g.build({ x: chunk.x0, z: chunk.z0 });
  const packed = geometryData(built);
  const fauna = habitatAnimals(w, chunk);
  const sites = countrysideSites(w, chunk);
  const transfer: ArrayBuffer[] = [
    chunk.heights.buffer as ArrayBuffer,
    chunk.biomes.buffer as ArrayBuffer,
    ...packed.transfer,
  ];
  return {
    result: {
      kind: 'chunk',
      key: chunkKey(cx, cz),
      cx,
      cz,
      chunk,
      terrain: packed.data,
      farmPlacements,
      routes,
      fauna,
      // Includes a neighbouring trail query. Use the worker's warm path cache
      // so the first frame in a remote region never computes these routes.
      outings: lifeInChunk(w, cx, cz),
      sites,
    },
    transfer,
  };
}

/** Pure payload builder for a distant landscape tile, exported so tests can verify exact equivalence. */
export function buildLandscapePayload(
  w: Wilderness,
  tile: LandscapeTile,
): { result: Extract<WildernessResult, { kind: 'landscape' }>; transfer: ArrayBuffer[] } {
  const steps = landscapeGeometry(w, tile);
  let next = steps.next();
  while (!next.done) next = steps.next();
  const packed = geometryData(next.value);
  return {
    result: {
      kind: 'landscape',
      key: tile.key,
      tile,
      geometry: packed.data,
    },
    transfer: packed.transfer,
  };
}

let wilderness: Wilderness | null = null;
let legacyKey = '';

function ensureWilderness(cfg: WildernessWorldConfig): Wilderness {
  const nextLegacy = cfg.legacyTowns.join('\0');
  if (
    !wilderness ||
    wilderness.seed !== cfg.worldSeed ||
    wilderness.terrainVersion !== cfg.terrainVersion ||
    wilderness.planet?.circumference !== cfg.circumference ||
    legacyKey !== nextLegacy
  ) {
    wilderness = createWilderness(cfg.worldSeed, cfg.legacyTowns, cfg.terrainVersion, cfg.circumference);
    legacyKey = nextLegacy;
  }
  return wilderness;
}

if (typeof self !== 'undefined' && typeof self.addEventListener === 'function') {
  self.addEventListener('message', (event: MessageEvent<WildernessJob>) => {
    const job = event.data;
    const w = ensureWilderness(job);
    if (job.kind === 'chunk') {
      const { result, transfer } = buildChunkPayload(
        w,
        job.cx,
        job.cz,
        job.peacefulVillageChance,
        job.peacefulOverrides,
      );
      (self as unknown as Worker).postMessage(result, transfer);
    } else {
      const { result, transfer } = buildLandscapePayload(w, job.tile);
      (self as unknown as Worker).postMessage(result, transfer);
    }
  });
}
