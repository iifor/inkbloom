import * as THREE from 'three';
import type { GameContext } from '@/game/types';
import { INK_POOL_SECONDS } from '@/world/infection';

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
            color: 0x251e30,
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
