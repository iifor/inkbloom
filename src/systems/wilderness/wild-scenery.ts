// Decorative wilderness meshes are streamed by distance from the player.
import * as THREE from 'three';
import { SCENERY_TYPES } from '@/content/scenery';
import { TUNING } from '@/content/tuning';
import { makeInkMaterial, NO_SHADOW_LAYER } from '@/engine/render/ink-material';
import type { GameContext } from '@/game/types';
import type { ScenerySite } from '@/world/wilderness/sources';
import { buildScenery } from './build-scenery';

interface Shown {
  readonly site: ScenerySite;
  mesh?: THREE.Mesh;
  released: boolean;
  distance: number;
}

export class WildScenery {
  private readonly shown = new Map<string, Shown>();
  private readonly foliageMaterial = makeInkMaterial({ side: THREE.DoubleSide });
  private readonly reedMaterial: THREE.ShaderMaterial;
  private checkT = 0;
  private readonly pending: Shown[] = [];
  private viewX = Infinity;
  private viewZ = Infinity;
  private disposed = false;

  constructor(
    private readonly ctx: GameContext,
    private readonly material: THREE.Material,
    private readonly root: THREE.Object3D,
    wind: THREE.Texture,
  ) {
    this.reedMaterial = makeInkMaterial({ side: THREE.DoubleSide, wind, reeds: true });
  }

  /** Show a chunk's scenery. Returns a function that removes them again. */
  add(sites: readonly ScenerySite[]): () => void {
    if (this.disposed) return () => {};
    const entries = sites.map((site): Shown => {
      const entry: Shown = {
        site, released: false, distance: Infinity,
      };
      const previous = this.shown.get(site.id);
      if (previous) this.release(previous);
      this.shown.set(site.id, entry);
      return entry;
    });
    // Queue nearby meshes on the next update instead of building the whole chunk at once.
    this.checkT = 0;
    return () => { for (const entry of entries) this.release(entry); };
  }

  private release(entry: Shown): void {
    if (entry.released) return;
    entry.released = true;
    entry.mesh?.geometry.dispose();
    entry.mesh?.removeFromParent();
    if (this.shown.get(entry.site.id) === entry) this.shown.delete(entry.site.id);
  }

  /** Refresh visibility and prepare at most one nearby mesh per frame. */
  update(dt: number): void {
    if (this.disposed) return;
    this.checkT -= dt;
    const p = this.ctx.player.position;
    if (this.checkT <= 0 || Math.hypot(p.x - this.viewX, p.z - this.viewZ) > 16) {
      this.checkT = 1;
      this.refresh();
    }
    while (this.pending.length) {
      const entry = this.pending.pop()!, site = entry.site;
      if (entry.released || entry.mesh ||
          Math.hypot(site.x - p.x, site.z - p.z) >= TUNING.world.sceneryView) continue;
      const kind = SCENERY_TYPES[site.kind]!.key;
      const material = kind === 'reeds' ? this.reedMaterial
        : kind === 'flowers' || kind === 'berries' ? this.foliageMaterial : this.material;
      const origin = { x: site.x, z: site.z };
      const mesh = entry.mesh = new THREE.Mesh(
        buildScenery(site, this.ctx.wilderness.heightAt, origin),
        material,
      );
      mesh.position.set(site.x, 0, site.z);
      if (kind === 'reeds') mesh.layers.set(NO_SHADOW_LAYER);
      this.root.add(mesh);
      return;
    }
  }

  private refresh(): void {
    const p = this.ctx.player.position;
    this.viewX = p.x;
    this.viewZ = p.z;
    this.pending.length = 0;
    for (const entry of this.shown.values()) {
      const { site, mesh } = entry;
      entry.distance = Math.hypot(site.x - p.x, site.z - p.z);
      const visible = entry.distance < TUNING.world.sceneryView;
      if (mesh) mesh.visible = visible;
      else if (visible) this.pending.push(entry);
    }
    // Nearest first, so approaching a plant does not wait behind distant scenery.
    this.pending.sort((a, b) => b.distance - a.distance);
  }

  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    for (const entry of this.shown.values()) this.release(entry);
    this.pending.length = 0;
    this.foliageMaterial.dispose();
    this.reedMaterial.dispose();
  }
}
