// A continuous landscape between playable chunks and the painted mountain backdrop.
// Only height/soil are sampled: no towns, actors, physics or grass are instantiated here.
import * as THREE from 'three';
import { TUNING } from '@/content/tuning';
import { fromGeometryData } from '@/engine/render/geometry-builder';
import { makeInkMaterial, NO_SHADOW_LAYER } from '@/engine/render/ink-material';
import { riverbedMeadow, type Wilderness } from '@/world/wilderness/generator';
import { landscapeTiles, type LandscapeTile } from '@/world/wilderness/landscape';
import { MAX_EARTHWORK } from '@/world/wilderness/paths';
import { setBatchOrigin } from './batch-origin';
import type { WildernessWorkerClient } from './wilderness-worker-client';

/** Tile boundaries sample the same 4 m edge as detailed terrain, including between LODs.
 * Interior cells use triangle fans, joining those fine edges without cracks or skirts. */
export function* landscapeGeometry(
  w: Wilderness,
  tile: LandscapeTile,
): Generator<void, THREE.BufferGeometry> {
  const { x, z, size } = tile;
  const n = TUNING.world.landscape.cells,
    step = size / n,
    edge = TUNING.world.cellSize;
  const positions: number[] = [],
    normals: number[] = [],
    colors: number[] = [],
    indices: number[] = [];
  const vertices = new Map<number, number>();
  const normal = new THREE.Vector3();
  const boundary: boolean[] = [];
  // Edge vertices also provide the tangential samples for adjacent normals.
  // Keep this cache local to a single tile and to its one-cell border.
  const border = new Map<number, number>();
  const edgeHeight = (px: number, pz: number) => {
    const key = (px - x) * 65536 + pz - z;
    let y = border.get(key);
    if (y === undefined) {
      y = w.terrainHeightAt(px, pz);
      border.set(key, y);
    }
    return y;
  };
  let sampled = 0;
  const vertex = (px: number, pz: number): number => {
    const key = (px - x) * 2 * 65536 + (pz - z) * 2;
    const cached = vertices.get(key);
    if (cached !== undefined) return cached;
    const i = positions.length / 3;
    // Road benches are a near-ground detail. Surveying remote road networks here
    // would stall streaming; perimeter skirts join this approximation to graded chunks.
    const seam = px === x || pz === z || px === x + size || pz === z + size;
    boundary.push(seam);
    positions.push(px, seam ? edgeHeight(px, pz) : w.terrainHeightAt(px, pz), pz);
    if (seam) {
      normal.set(
        edgeHeight(px - edge, pz) - edgeHeight(px + edge, pz),
        edge * 2,
        edgeHeight(px, pz - edge) - edgeHeight(px, pz + edge),
      ).normalize();
      normals.push(normal.x, normal.y, normal.z);
    } else normals.push(0, 0, 0);
    colors.push(-1 - riverbedMeadow(w.climate(px, pz)));
    vertices.set(key, i);
    sampled++;
    return i;
  };
  // Interior normals follow the actual mountain planes. Face area weights
  // prevent the many thin triangles at a seam from overpowering the slope.
  const ab = new THREE.Vector3(), ac = new THREE.Vector3(), origin = new THREE.Vector3();
  const addNormal = (i: number) => {
    if (boundary[i]) return;
    const j = 3 * i;
    normals[j] = normals[j]! + normal.x;
    normals[j + 1] = normals[j + 1]! + normal.y;
    normals[j + 2] = normals[j + 2]! + normal.z;
  };
  for (let iz = 0; iz < n; iz++)
    for (let ix = 0; ix < n; ix++) {
      const ax = x + ix * step,
        az = z + iz * step;
      const center = vertex(ax + step / 2, az + step / 2),
        ring: number[] = [];
      const side = function* (
        sx: number,
        sz: number,
        dx: number,
        dz: number,
        fine: boolean,
      ): Generator<void> {
        let count = fine ? step / edge : 1;
        // Both neighbouring fans decide from the same two corners. Add
        // samples on ridges and ravines without subdividing flat floodplains.
        if (!fine && step >= 32) {
          const a = positions[vertex(sx, sz) * 3 + 1]!;
          const b = positions[vertex(sx + dx, sz + dz) * 3 + 1]!;
          if (Math.max(a, b) > 22 || Math.abs(a - b) > step * 0.15) count = 2;
        }
        for (let k = 0; k < count; k++) {
          ring.push(vertex(sx + (dx * k) / count, sz + (dz * k) / count));
          // A remote tile's fine edge can contain hundreds of height queries. Let
          // the frame budget interrupt that edge, not just the completed cell.
          if (sampled >= 4) {
            sampled = 0;
            yield;
          }
        }
      };
      yield* side(ax, az, 0, step, ix === 0);
      yield* side(ax, az + step, step, 0, iz === n - 1);
      yield* side(ax + step, az + step, 0, -step, ix === n - 1);
      yield* side(ax + step, az, -step, 0, iz === 0);
      origin.fromArray(positions, center * 3);
      for (let i = 0; i < ring.length; i++) {
        const b = ring[i]!, c = ring[(i + 1) % ring.length]!;
        indices.push(center, b, c);
        ab.fromArray(positions, b * 3).sub(origin);
        ac.fromArray(positions, c * 3).sub(origin);
        normal.crossVectors(ab, ac);
        addNormal(center);
        addNormal(b);
        addNormal(c);
      }
      sampled = 0;
      yield;
    }
  for (let i = 0; i < boundary.length; i++) {
    if (!boundary[i]) normal.fromArray(normals, 3 * i).normalize().toArray(normals, 3 * i);
  }
  // Only the smallest tiles meet playable chunks. Hide their bounded cut/fill
  // height difference with buried skirts, in the existing batch/draw call.
  if (size === TUNING.world.chunkSize) {
    const side = (sx: number, sz: number, dx: number, dz: number) => {
      for (let k = 0; k < size; k += edge) {
        const a = vertex(sx + dx * k, sz + dz * k),
          b = vertex(sx + dx * (k + edge), sz + dz * (k + edge));
        const start = positions.length / 3;
        for (const i of [a, b]) {
          positions.push(
            positions[i * 3]!,
            positions[i * 3 + 1]! - MAX_EARTHWORK - 0.3,
            positions[i * 3 + 2]!,
          );
          normals.push(dz, 0, -dx);
          colors.push(colors[i]!);
        }
        indices.push(a, start, b, b, start, start + 1);
      }
    };
    side(x, z, 0, 1);
    side(x, z + size, 1, 0);
    side(x + size, z + size, 0, -1);
    side(x + size, z, -1, 0);
  }
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
  g.setAttribute('normal', new THREE.Float32BufferAttribute(normals, 3));
  g.setAttribute('aColor', new THREE.Float32BufferAttribute(colors, 1));
  g.setAttribute('aSurface', new THREE.Float32BufferAttribute(new Float32Array(colors.length).fill(-1), 1));
  g.setIndex(indices);
  g.computeBoundingSphere();
  return g;
}

interface Built {
  tile: LandscapeTile;
  mesh: THREE.Mesh;
}

/** Copy one tile at a time so a large LOD block cannot exceed the streaming budget
 * by merging all its vertex/index arrays in a single step. Attribute order and index
 * offsets match mergeGeometries; no GPU resource is published until copying completes. */
export function* mergeLandscapeSteps(
  geometries: readonly THREE.BufferGeometry[],
): Generator<void, THREE.BufferGeometry> {
  const vertexCount = geometries.reduce((n, g) => n + g.getAttribute('position').count, 0);
  const indexCount = geometries.reduce((n, g) => n + g.index!.count, 0);
  const attributes = Object.entries(geometries[0]!.attributes).map(([name, a]) => ({
    name,
    size: a.itemSize,
    array: new Float32Array(vertexCount * a.itemSize),
  }));
  const indices = vertexCount > 65535 ? new Uint32Array(indexCount) : new Uint16Array(indexCount);
  let vertexOffset = 0,
    indexOffset = 0;
  for (const source of geometries) {
    for (const { name, size, array } of attributes)
      array.set(source.getAttribute(name).array, vertexOffset * size);
    const index = source.index!;
    for (let i = 0; i < index.count; i++) indices[indexOffset + i] = index.getX(i) + vertexOffset;
    vertexOffset += source.getAttribute('position').count;
    indexOffset += index.count;
    yield;
  }
  const geometry = new THREE.BufferGeometry();
  for (const { name, size, array } of attributes)
    geometry.setAttribute(name, new THREE.BufferAttribute(array, size));
  geometry.setIndex(new THREE.BufferAttribute(indices, 1));
  geometry.computeBoundingSphere();
  return geometry;
}

/** One draw per large landscape block. Mask a detailed chunk by collapsing only its indices,
 * without rebuilding the terrain or uploading its vertex buffers when chunks stream. */
class LandscapeBatch {
  readonly mesh: THREE.Mesh;
  private readonly indices: Uint16Array | Uint32Array;
  private readonly parts: { tile: LandscapeTile; offset: number; count: number; shown: boolean }[] = [];
  constructor(
    tiles: LandscapeTile[],
    built: ReadonlyMap<string, Built>,
    material: THREE.Material,
    geometry: THREE.BufferGeometry,
  ) {
    this.mesh = new THREE.Mesh(geometry, material);
    setBatchOrigin(this.mesh, 0, 0);
    this.mesh.name = 'landscape-batch';
    this.mesh.layers.set(NO_SHADOW_LAYER);
    this.mesh.visible = false;
    this.indices = (geometry.index!.array as Uint16Array | Uint32Array).slice();
    let offset = 0;
    for (const tile of tiles) {
      const count = built.get(tile.key)!.mesh.geometry.index!.count;
      this.parts.push({ tile, offset, count, shown: true });
      offset += count;
    }
  }
  update(detailed: ReadonlyMap<string, unknown>): void {
    const size = TUNING.world.chunkSize,
      index = this.mesh.geometry.index!;
    for (const part of this.parts) {
      const { tile, offset, count } = part;
      const shown = !(tile.size === size && detailed.has(`${tile.x / size},${tile.z / size}`));
      if (shown === part.shown) continue;
      part.shown = shown;
      const array = index.array as Uint16Array | Uint32Array;
      if (shown) array.set(this.indices.subarray(offset, offset + count), offset);
      else array.fill(0, offset, offset + count);
      index.addUpdateRange(offset, count);
      index.needsUpdate = true;
    }
  }
  dispose(): void {
    this.mesh.removeFromParent();
    this.mesh.geometry.dispose();
  }
}
/** Build within a small real-time budget. When moving, keep the last complete coverage until
 * its replacement is ready, then swap atomically so a LOD change cannot open a sky hole. */
export class DistantTerrain {
  private readonly material = makeInkMaterial();
  private readonly built = new Map<string, Built>();
  private visible = new Set<string>();
  private wanted: LandscapeTile[] = [];
  private pending: { tile: LandscapeTile; steps: Generator<void, THREE.BufferGeometry> } | null = null;
  private cell = '';
  private initial = true;
  private publishedCell = '';
  private groups = new Map<string, LandscapeTile[]>();
  private readonly batches = new Map<string, LandscapeBatch>();
  private pendingBatch: {
    key: string;
    tiles: LandscapeTile[];
    steps: Generator<void, THREE.BufferGeometry>;
  } | null = null;
  private activeBatches = new Set<string>();
  private detailedKeys = new Set<string>();
  constructor(
    private readonly w: Wilderness,
    private readonly root: THREE.Group,
    private readonly worker?: WildernessWorkerClient,
  ) {}

  /** The nearest visual tiles cover the edge of the first detailed chunks. */
  get startupReady(): boolean {
    const { done, total } = this.startupProgress;
    return total > 0 && done === total;
  }

  get startupProgress(): { done: number; total: number } {
    const tiles = this.wanted.slice(0, (2 * TUNING.world.loadRadius + 1) ** 2);
    return { done: tiles.filter(({ key }) => this.built.has(key)).length, total: tiles.length };
  }

  update(
    p: THREE.Vector3Like,
    detailed: ReadonlyMap<string, unknown>,
    // Startup passes an explicit larger budget. In play, rapid travel may keep
    // changing the requested coverage before it completes; that is still play.
    budgetMs = 1.5,
  ): void {
    const size = TUNING.world.chunkSize;
    const cell = `${Math.floor(p.x / size)},${Math.floor(p.z / size)}`;
    // Once published, movement within a chunk changes neither geometry nor LOD masks.
    // The loaded map is mutated in place, so compare its keys without allocating an array.
    if (cell === this.publishedCell && cell === this.cell && detailed.size === this.detailedKeys.size) {
      let same = true;
      for (const key of detailed.keys()) {
        if (!this.detailedKeys.has(key)) {
          same = false;
          break;
        }
      }
      if (same) return;
    }
    this.detailedKeys = new Set(detailed.keys());
    if (cell !== this.cell) {
      this.cell = cell;
      this.wanted = landscapeTiles(p.x, p.z);
      const roots = new Map<string, LandscapeTile[]>();
      for (const tile of this.wanted) {
        const rootSize = TUNING.world.landscape.rootSize;
        const key = `${Math.floor(tile.x / rootSize)},${Math.floor(tile.z / rootSize)}`;
        const list = roots.get(key) ?? [];
        list.push(tile);
        roots.set(key, list);
      }
      this.groups = new Map(
        [...roots.values()].map((tiles) => {
          tiles.sort((a, b) => a.key.localeCompare(b.key));
          return [tiles.map((t) => t.key).join('|'), tiles];
        }),
      );
      if (this.pendingBatch && !this.groups.has(this.pendingBatch.key)) this.pendingBatch = null;
      for (const [key, batch] of this.batches)
        if (!this.groups.has(key) && !this.activeBatches.has(key)) {
          batch.dispose();
          this.batches.delete(key);
        }
      const keep = new Set(this.wanted.map((t) => t.key));
      this.worker?.pruneLandscape(keep);
      if (this.initial) for (const key of this.visible) if (!keep.has(key)) this.visible.delete(key);
      if (this.pending && !keep.has(this.pending.tile.key)) this.pending = null;
      for (const [key, item] of this.built)
        if (!keep.has(key) && !this.visible.has(key)) this.remove(key, item);
    }
    const installTile = (tile: LandscapeTile, geometry: THREE.BufferGeometry): void => {
      const mesh = new THREE.Mesh(geometry, this.material);
      setBatchOrigin(mesh, 0, 0);
      mesh.name = `landscape:${tile.key}`;
      mesh.layers.set(NO_SHADOW_LAYER);
      mesh.visible = false;
      if (this.initial) this.root.add(mesh);
      this.built.set(tile.key, { tile, mesh });
      if (this.initial) this.visible.add(tile.key);
    };
    const until = performance.now() + budgetMs;
    while (performance.now() < until) {
      if (this.pendingBatch) {
        const next = this.pendingBatch.steps.next();
        if (next.done) {
          const { key, tiles } = this.pendingBatch;
          const batch = new LandscapeBatch(tiles, this.built, this.material, next.value);
          this.root.add(batch.mesh);
          this.batches.set(key, batch);
          this.pendingBatch = null;
        }
        continue;
      }
      if (this.worker?.available) {
        let progressed = false;
        let missing = false;
        for (const tile of this.wanted) {
          if (this.built.has(tile.key)) continue;
          const ready = this.worker.takeLandscape(tile.key);
          if (ready) {
            installTile(tile, fromGeometryData(ready));
            progressed = true;
            if (performance.now() >= until) break;
            continue;
          }
          missing = true;
          this.worker.requestLandscape(tile);
        }
        if (progressed) continue;
        if (!missing) {
          const group = [...this.groups].find(([key]) => !this.batches.has(key));
          if (!group) break;
          this.pendingBatch = {
            key: group[0],
            tiles: group[1],
            steps: mergeLandscapeSteps(group[1].map((t) => this.built.get(t.key)!.mesh.geometry)),
          };
          continue;
        }
        break;
      }
      if (!this.pending) {
        const tile = this.wanted.find((t) => !this.built.has(t.key));
        if (!tile) {
          // Merging is budgeted too: nearby blocks can contain dozens of tiles.
          const group = [...this.groups].find(([key]) => !this.batches.has(key));
          if (!group) break;
          this.pendingBatch = {
            key: group[0],
            tiles: group[1],
            steps: mergeLandscapeSteps(group[1].map((t) => this.built.get(t.key)!.mesh.geometry)),
          };
          continue;
        }
        this.pending = { tile, steps: landscapeGeometry(this.w, tile) };
      }
      const next = this.pending.steps.next();
      if (next.done) {
        installTile(this.pending.tile, next.value);
        this.pending = null;
      }
    }
    if (this.publishedCell !== this.cell && [...this.groups.keys()].every((key) => this.batches.has(key))) {
      this.visible = new Set(this.wanted.map((t) => t.key));
      this.initial = false;
      this.publishedCell = this.cell;
      this.activeBatches = new Set(this.groups.keys());
      for (const [key, batch] of this.batches)
        if (!this.activeBatches.has(key)) {
          batch.dispose();
          this.batches.delete(key);
        }
      for (const item of this.built.values()) item.mesh.removeFromParent();
      for (const [key, item] of this.built) if (!this.visible.has(key)) this.remove(key, item);
    }
    for (const [key, { tile, mesh }] of this.built)
      mesh.visible =
        this.initial &&
        this.visible.has(key) &&
        !(tile.size === size && detailed.has(`${tile.x / size},${tile.z / size}`));
    for (const [key, batch] of this.batches) {
      batch.mesh.visible = this.activeBatches.has(key);
      if (batch.mesh.visible) batch.update(detailed);
    }
  }
  private remove(key: string, item: Built): void {
    item.mesh.removeFromParent();
    item.mesh.geometry.dispose();
    this.built.delete(key);
  }
  dispose(): void {
    this.pending = null;
    this.pendingBatch = null;
    for (const [key, item] of this.built) this.remove(key, item);
    for (const batch of this.batches.values()) batch.dispose();
    this.batches.clear();
    this.activeBatches.clear();
    this.detailedKeys.clear();
    this.material.dispose();
    this.visible.clear();
  }
}
