// Pigment sources in loaded wilderness chunks: one small mesh each, an "E 采集" interactable,
// and visibility that follows the save (hidden after harvest, back when regrown).
import * as THREE from 'three';
import { PALETTE } from '@/content/palette';
import { PIGMENT_SOURCES } from '@/content/pigment-sources';
import { TUNING } from '@/content/tuning';
import { makeInkMaterial, NO_SHADOW_LAYER } from '@/engine/render/ink-material';
import type { GameContext } from '@/game/types';
import { sourceReady } from '@/world/state';
import type { PigmentSource } from '@/world/wilderness/sources';
import { buildSource } from './build-source';

interface Shown {
  readonly src: PigmentSource;
  mesh?: THREE.Mesh;
  readonly off: () => void;
  released: boolean;
  distance: number;
}

export class WildSources {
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

  /** Show a chunk's sources. Returns a function that removes them again. */
  add(sources: readonly PigmentSource[]): () => void {
    if (this.disposed) return () => {};
    const entries = sources.map((src): Shown => {
      const entry: Shown = {
        src, released: false, distance: Infinity,
        off: this.ctx.interactions.add({
          requiresHuman: true,
          scene: 'wild',
          pos: new THREE.Vector3(src.x, src.y, src.z),
          radius: 3.5,
          label: () => this.label(src),
          activate: () => this.harvest(src),
        }),
      };
      const previous = this.shown.get(src.id);
      if (previous) this.release(previous);
      this.shown.set(src.id, entry);
      return entry;
    });
    // Discovery must not generate meshes that are harvested or hundreds of metres away.
    this.checkT = 0;
    return () => { for (const entry of entries) this.release(entry); };
  }

  private release(entry: Shown): void {
    if (entry.released) return;
    entry.released = true;
    entry.off();
    entry.mesh?.geometry.dispose();
    entry.mesh?.removeFromParent();
    if (this.shown.get(entry.src.id) === entry) this.shown.delete(entry.src.id);
  }

  private label(src: PigmentSource): string {
    const def = PIGMENT_SOURCES[src.kind]!;
    const name = `${PALETTE[src.color]!.name}${def.name}`;
    if (!sourceReady(this.ctx.state, src.id)) {
      const left =
        TUNING.economy.regrowSeconds - (this.ctx.state.clock - this.ctx.state.harvested.get(src.id)!);
      return `${name}：${Math.ceil(left / 60)} 分钟后长回来`;
    }
    return `E 采集${name}（颜料 +${src.amount}，墨 +${src.ink}）`;
  }

  private harvest(src: PigmentSource): void {
    const knew = this.ctx.state.unlocked.includes(src.color);
    const r = this.ctx.apply({ kind: 'harvest', source: src.id });
    if (!r.ok) {
      this.ctx.events.emit('toast', { text: r.reason });
      return;
    }
    const name = PALETTE[src.color]!.name;
    this.ctx.events.emit('paint:bloom', { at: { x: src.x, y: src.y + 1, z: src.z }, color: src.color });
    // the pigment counts tick up on the HUD; only a new colour is worth a message
    if (!knew && this.ctx.state.unlocked.includes(src.color))
      this.ctx.events.emit('toast', { text: `新颜色：${name}`, seconds: 4 });
    this.refresh();
  }

  /** Re-check regrowth and visibility; prepare at most one nearby source per frame. */
  update(dt: number): void {
    if (this.disposed) return;
    this.checkT -= dt;
    const p = this.ctx.player.position;
    if (this.checkT <= 0 || Math.hypot(p.x - this.viewX, p.z - this.viewZ) > 16) {
      this.checkT = 1;
      this.refresh();
    }
    while (this.pending.length) {
      const entry = this.pending.pop()!, src = entry.src;
      if (entry.released || entry.mesh || !sourceReady(this.ctx.state, src.id) ||
          Math.hypot(src.x - p.x, src.z - p.z) >= TUNING.economy.sourceView) continue;
      const kind = PIGMENT_SOURCES[src.kind]!.key;
      const material = kind === 'reeds' ? this.reedMaterial
        : kind === 'flowers' || kind === 'berries' ? this.foliageMaterial : this.material;
      const origin = { x: src.x, z: src.z };
      const mesh = entry.mesh = new THREE.Mesh(
        buildSource(src, this.ctx.wilderness.heightAt, origin),
        material,
      );
      mesh.position.set(src.x, 0, src.z);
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
      const { src, mesh } = entry;
      entry.distance = Math.hypot(src.x - p.x, src.z - p.z);
      const visible = sourceReady(this.ctx.state, src.id) && entry.distance < TUNING.economy.sourceView;
      if (mesh) mesh.visible = visible;
      else if (visible) this.pending.push(entry);
    }
    // Nearest first, so approaching a collectible does not wait behind distant scenery.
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
