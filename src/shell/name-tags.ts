// Other players' names over their heads: plain DOM over the canvas, shown within 40 m and hidden
// when a wall is in the way. design: docs/game-design.md section 11.6
import * as THREE from 'three';
import type { GameContext } from '@/game/types';
import { PALETTE } from '@/content/palette';
import type { Motion } from '@/world/net/protocol';
import { projectToScreen } from './project';

interface Tag {
  el: HTMLElement;
  label: HTMLElement;
  head: THREE.Vector3;
  bar?: HTMLElement;
}

/** A palette colour as CSS. */
function rgbOf(index: number): string {
  const c = PALETTE[index]?.rgb ?? [0, 0, 0];
  return `rgb(${c.map((v) => Math.round(v * 255)).join(', ')})`;
}

const MAX_DIST = 40;
// Bright pigments stay readable at night; a player's room id keeps the colour consistent
// for every observer, including players who happen to share the same nickname.
const NAME_COLORS = [
  '#ffd27d', // honey
  '#9ee9d1', // mint
  '#ffaaa2', // coral
  '#9ddcff', // sky
  '#dac0ff', // lilac
  '#f7b8df', // rose
  '#c9e98c', // lime
  '#ffbd87', // apricot
  '#9ee9ef', // turquoise
  '#b8c9ff', // periwinkle
  '#f4e89b', // primrose
  '#e8c9ae', // sand
] as const;

export class NameTags {
  private readonly root: HTMLElement;
  private readonly tags = new Map<number, Tag>();
  private readonly dir = new THREE.Vector3();

  constructor(
    private readonly ctx: GameContext,
    parent: HTMLElement,
  ) {
    this.root = document.createElement('div');
    this.root.className = 'name-tags';
    parent.append(this.root);
  }

  place(id: number, name: string, head: THREE.Vector3, team: number | null = null, health?: Motion['aiHealth']): void {
    let tag = this.tags.get(id);
    if (!tag) {
      const el = document.createElement('div');
      el.className = 'name-tag';
      el.style.setProperty('--name-color', NAME_COLORS[Math.abs(id) % NAME_COLORS.length]!);
      const label = document.createElement('span');
      el.append(label);
      this.root.append(el);
      tag = { el, label, head: new THREE.Vector3() };
      this.tags.set(id, tag);
    }
    tag.head.copy(head);
    const { el, label } = tag;
    if (label.textContent !== name) label.textContent = name;
    const edge = team === null ? '' : rgbOf(team);
    if (el.style.borderBottomColor !== edge) el.style.borderBottomColor = edge;
    if (!health || health[0] <= 0) {
      if (tag.bar) {
        tag.bar.remove();
        tag.bar = undefined;
        el.classList.remove('has-ai-health');
      }
      return;
    }
    if (!tag.bar) {
      tag.bar = document.createElement('div');
      tag.bar.className = 'ai-head-health';
      el.classList.add('has-ai-health');
      el.append(tag.bar);
    }
    const [hp, max] = health;
    const text = `${hp} / ${max}`;
    if (tag.bar.textContent !== text) {
      tag.bar.textContent = text;
      tag.bar.style.setProperty('--health', `${100 * hp / max}%`);
      tag.bar.classList.toggle('is-low', hp <= max * 0.3);
    }
  }

  render(camera: THREE.PerspectiveCamera): void {
    if (!this.tags.size) return;
    const canvas = this.ctx.renderer.renderer.domElement;
    const viewport = { width: canvas.clientWidth, height: canvas.clientHeight };
    const eye = camera.position;
    for (const { el, head } of this.tags.values()) {
      const s = projectToScreen(this.ctx.renderer, head, MAX_DIST, viewport, camera);
      const dist = head.distanceTo(eye);
      const wall = s
        ? this.ctx.scenes.active.physics.raycast(eye, this.dir.subVectors(head, eye).normalize(), dist)
        : null;
      const shown = s !== null && (wall === null || wall.dist > dist - 0.5);
      el.style.opacity = shown ? String(Math.min(1, (MAX_DIST - dist) / 8)) : '0';
      if (shown) el.style.transform = `translate(${s.x}px, ${s.y}px) translate(-50%, -100%)`;
    }
  }

  remove(id: number): void {
    this.tags.get(id)?.el.remove();
    this.tags.delete(id);
  }

  dispose(): void {
    this.root.remove();
  }
}
