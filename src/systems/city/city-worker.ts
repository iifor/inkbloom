// Works out a city off the main thread: its layout (roads, blocks, buildings, surfaces) and the
// geometry and colliders buildCity makes from it. The main thread asks as soon as a city's
// town comes near, so by the time the player walks up to it nothing is left to compute.
// Same code, same seed: the result is identical to building it on the main thread.
import type { BuiltCity, CityCollider } from '@/game/types';
import { packCityColliders, type PackedCityColliders } from './city-colliders';
import { type CityLayout, townLayout } from '@/world/city/layout';
import { type Entrance, type Wilderness, createWilderness } from '@/world/wilderness/generator';
import { type GeometryBuilder, geometryData } from '@/engine/render/geometry-builder';
import { buildCity } from './build-city';
import type { TerrainVersion } from '@/world/wilderness/terrain-version';

export interface CityJob {
  readonly town: Entrance;
  /** The world's seed: the town is laid out on the land, which the worker works out itself. */
  readonly worldSeed: number;
  readonly terrainVersion: TerrainVersion;
  readonly circumference?: number;
  readonly legacyTowns: readonly string[];
}

let wilderness: Wilderness | null = null;

/** Layout is sent once, before geometry, and is not cloned again with the finished city. */
export type CityResult =
  | { readonly cityId: string; readonly layout: CityLayout; readonly built?: never }
  | {
      readonly cityId: string;
      readonly layout?: never;
      readonly built: { readonly tiles: BuiltCity['tiles']; readonly boxes: PackedCityColliders };
    };

self.addEventListener('message', (event: MessageEvent<CityJob>) => {
  const { town, worldSeed, legacyTowns, terrainVersion, circumference } = event.data;
  if (
    wilderness?.seed !== worldSeed ||
    wilderness.terrainVersion !== terrainVersion ||
    wilderness.planet?.circumference !== circumference ||
    JSON.stringify(wilderness.legacyTowns) !== JSON.stringify(legacyTowns)
  )
    wilderness = createWilderness(worldSeed, legacyTowns, terrainVersion, circumference);
  const layout = townLayout(town, wilderness);
  const cityId = layout.id;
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
  }).map((t, i) => {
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
