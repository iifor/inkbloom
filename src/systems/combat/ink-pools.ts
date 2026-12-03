import * as THREE from 'three';
import type { GameContext } from '@/game/types';
import { INK_POOL_SECONDS, type InkPool } from '@/world/infection';
import { PALETTE } from '@/content/palette';

export const poolStroke = new WeakMap<GameContext, { id: string; fraction: number; color: number }>();
const ink = new THREE.Color(0x251e30);
const tint = new THREE.Color();
const geometry = () => {
  const g = new THREE.CircleGeometry(1, 32).rotateX(-Math.PI / 2);
  const p = g.attributes.position!;
  for (let i = 1; i < p.count; i++) {
    const a = Math.atan2(p.getZ(i), p.getX(i));
    const r = 0.94 + 0.08 * Math.sin(3 * a) + 0.07 * Math.cos(5 * a);
    p.setXYZ(i, p.getX(i) * r, 0, p.getZ(i) * r * 0.82);
  }
  return g;
};

export class InkPoolsView {
  private readonly meshes = new Map<string, THREE.Mesh<THREE.BufferGeometry, THREE.MeshBasicMaterial>>();
  constructor(private readonly root: THREE.Object3D) {}

  update(ctx: GameContext): void {
    const stroke = poolStroke.get(ctx);
    for (const [id, pool] of ctx.state.inkPools) {
      const age = ctx.state.clock - pool.since;
      if (
        age >= INK_POOL_SECONDS ||
        Math.hypot(ctx.player.position.x - pool.x, ctx.player.position.z - pool.z) > 100
      )
        continue;
      let mesh = this.meshes.get(id);
      if (!mesh) {
        mesh = new THREE.Mesh(
          geometry(),
          new THREE.MeshBasicMaterial({
            transparent: true,
            depthWrite: false,
            polygonOffset: true,
            polygonOffsetFactor: -2,
            polygonOffsetUnits: -2,
          }),
        );
        mesh.position.set(pool.x, pool.y + 0.035, pool.z);
        const p = mesh.geometry.attributes.position!;
        for (let i = 1; i < p.count; i++) {
          const y = ctx.scenes.active.physics.groundBelow(
            pool.x + p.getX(i),
            pool.y + 1.4,
            pool.z + p.getZ(i),
            3,
          );
          p.setY(i, (y ?? pool.y) - pool.y);
        }
        this.root.add(mesh);
        this.meshes.set(id, mesh);
      }
      const spread = THREE.MathUtils.smoothstep(age, 0, 0.7);
      const sink = THREE.MathUtils.smoothstep(age, 4, INK_POOL_SECONDS);
      mesh.scale.setScalar(Math.max(0.01, spread * (1 - 0.6 * sink)));
      mesh.material.opacity = spread * (1 - sink);
      mesh.material.color.copy(ink);
      if (stroke?.id === id) {
        const rgb = PALETTE[stroke.color]?.rgb ?? PALETTE[0].rgb;
        mesh.material.color.lerp(tint.setRGB(rgb[0], rgb[1], rgb[2]), stroke.fraction);
        const gather = THREE.MathUtils.smoothstep(stroke.fraction, 0.72, 1);
        mesh.scale.multiplyScalar(1 - 0.65 * gather);
        mesh.material.opacity *= 1 - 0.8 * gather;
      }
    }
    for (const [id, mesh] of this.meshes) {
      const p = ctx.state.inkPools.get(id);
      if (
        p &&
        ctx.state.clock - p.since < INK_POOL_SECONDS &&
        Math.hypot(ctx.player.position.x - p.x, ctx.player.position.z - p.z) <= 100
      )
        continue;
      mesh.removeFromParent();
      mesh.material.dispose();
      mesh.geometry.dispose();
      this.meshes.delete(id);
    }
  }

  dispose(): void {
    for (const mesh of this.meshes.values()) {
      mesh.removeFromParent();
      mesh.material.dispose();
      mesh.geometry.dispose();
    }
    this.meshes.clear();
  }
}

export function aimedPool(ctx: GameContext, max: number): [string, InkPool] | undefined {
  const { eye, forward } = ctx.player;
  if (forward.y >= -0.01) return;
  let best: [string, InkPool] | undefined;
  for (const entry of ctx.state.inkPools) {
    const p = entry[1];
    if (ctx.state.clock - p.since >= INK_POOL_SECONDS) continue;
    const d = (p.y + 0.04 - eye.y) / forward.y;
    if (d < 0 || d > max || Math.hypot(eye.x + d * forward.x - p.x, eye.z + d * forward.z - p.z) > 0.9)
      continue;
    const hit = ctx.scenes.active.physics.raycast(eye, forward, d);
    if (hit && hit.dist + 0.08 < d) continue;
    if ((ctx.scenes.active.brushStop?.(eye, forward) ?? Infinity) < d) continue;
    best = entry;
    max = d;
  }
  return best;
}
