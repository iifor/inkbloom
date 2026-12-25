// Works out a city off the main thread: its layout (roads, blocks, buildings, surfaces) and the
// geometry and colliders buildCity makes from it. The main thread asks as soon as a city's
// town comes near, so by the time the player walks up to it nothing is left to compute.
// Same code, same seed: the result is identical to building it on the main thread.
import type { BuiltCity, CityCollider } from '@/game/types';
import { packCityColliders, type PackedCityColliders } from './city-colliders';
import { type CityLayout, townLayout } from '@/world/city/layout';
import { type Entrance, type Wilderness, createWilderness } from '@/world/wilderness/generator';
import { type GeometryBuilder, type GeometryData, geometryData } from '@/engine/render/geometry-builder';
import { buildAerialTown, buildCity } from './build-city';
import type { TerrainVersion } from '@/world/wilderness/terrain-version';
import { villageActivities } from '@/world/city/resident-sites';
import { planOuting, type Neighbourhood, type Outing, type OutingRequest } from '@/world/city/resident-routine';

export interface CityJob {
  readonly aerial?: boolean;
  readonly town: Entrance;
  /** The world's seed: the town is laid out on the land, which the worker works out itself. */
  readonly worldSeed: number;
  readonly terrainVersion: TerrainVersion;
  readonly circumference?: number;
  readonly legacyTowns: readonly string[];
}

let wilderness: Wilderness | null = null;

export interface OutingBatch {
  cityId: string;
  batch: number;
  requests: OutingRequest[];
}

// Retain only two recent layouts, never the mesh buffers or an unbounded list
// of towns. Reuse the walking grid across batches for the same layout.
const recent = new Map<string, { layout: CityLayout; area?: Neighbourhood }>();

/** Layout is sent once, before geometry, and is not cloned again with the finished city. */
export type CityResult =
  | { readonly cityId: string; readonly aerial: GeometryData; readonly layout?: never; readonly built?: never }
  | { readonly cityId: string; readonly batch: number; readonly outings: Outing[]; readonly layout?: never; readonly built?: never }
  | { readonly cityId: string; readonly layout: CityLayout; readonly built?: never }
  | {
      readonly cityId: string;
      readonly layout?: never;
      readonly built: { readonly tiles: BuiltCity['tiles']; readonly boxes: PackedCityColliders };
    };

self.addEventListener('message', (event: MessageEvent<CityJob | OutingBatch>) => {
  if ('batch' in event.data) {
    const { cityId, batch, requests } = event.data;
    const town = recent.get(cityId);
    let outings: Outing[] = [];
    if (town) {
      try {
        const area = town.area ??= villageActivities(town.layout, wilderness ?? undefined);
        outings = requests.map(({ home, job, shift, duration, activity, coldOutdoors }) =>
          planOuting(area, home, job, shift, duration, activity, coldOutdoors));
      } catch (error) {
        console.warn('Resident planning failed, falling back to local routes', error);
      }
    }
    (self as unknown as Worker).postMessage({ cityId, batch, outings } satisfies CityResult);
    return;
  }
  const { town, worldSeed, legacyTowns, terrainVersion, circumference } = event.data;
  if (
    wilderness?.seed !== worldSeed ||
    wilderness.terrainVersion !== terrainVersion ||
    wilderness.planet?.circumference !== circumference ||
    JSON.stringify(wilderness.legacyTowns) !== JSON.stringify(legacyTowns)
  ) {
    recent.clear();
    wilderness = createWilderness(worldSeed, legacyTowns, terrainVersion, circumference);
  }
  if (event.data.aerial) {
    const layout = recent.get(town.cityId)?.layout ?? townLayout(town, wilderness);
    const { data, transfer } = geometryData(buildAerialTown(layout));
    (self as unknown as Worker).postMessage({ cityId: town.cityId, aerial: data } satisfies CityResult, transfer);
    return;
  }
  const layout = townLayout(town, wilderness);
  const cityId = layout.id;
  recent.delete(cityId);
  recent.set(cityId, { layout });
  if (recent.size > 2) recent.delete(recent.keys().next().value!);
  // Publish the cheap-to-use layout before building all meshes. A player reaching the town
  // meanwhile can start its incremental scene build without regenerating the layout on the UI thread.
  (self as unknown as Worker).postMessage({ cityId, layout } satisfies CityResult);
  const boxes: CityCollider[] = [];
  const transfer: ArrayBuffer[] = [];
  const pack = (g: GeometryBuilder, origin: { readonly x: number; readonly z: number }) => {
    const packed = geometryData(g.build(origin));
    transfer.push(...packed.transfer);
    return packed.data;
  };
  const per = layout.size / layout.chunks;
  const tiles = buildCity(layout, {
    addBox: (group, min, max, data = {}, yaw = 0) =>
      boxes.push({ group, min: { ...min }, max: { ...max }, data, yaw }),
  }, true).map((t, i) => {
    const origin = {
      x: layout.ox + ((i % layout.chunks) + 0.5) * per,
      z: layout.oz + (Math.floor(i / layout.chunks) + 0.5) * per,
    };
    const paving = new Float32Array(t.paving);
    transfer.push(paving.buffer);
    return { full: pack(t.full, origin), far: pack(t.far, origin), paving };
  });
  const packedBoxes = packCityColliders(boxes);
  transfer.push(packedBoxes.coordinates.buffer as ArrayBuffer);
  const result: CityResult = { cityId, built: { tiles, boxes: packedBoxes } };
  (self as unknown as Worker).postMessage(result, transfer);
});
