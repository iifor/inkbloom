import * as THREE from 'three';
import { color } from '@/content/palette';
import { ALWAYS_COLOR, GeometryBuilder } from '@/engine/render/geometry-builder';
import type { PhysicsWorld } from '@/engine/physics/world';
import type { GameContext } from '@/game/types';
import { coastalGate } from '@/world/planet/waypoints';

export function mountCoastalGate(
  ctx: GameContext,
  material: THREE.Material,
  root: THREE.Object3D,
  physics: PhysicsWorld,
): () => void {
  const site = coastalGate(ctx.wilderness);
  if (!site) return () => {};
  const { id, x, y, z } = site;
  const builder = new GeometryBuilder();
  const matrix = new THREE.Matrix4();
  function add(geometry: THREE.BufferGeometry, dx: number, dy: number, dz: number, tint: number): void {
    builder.meshSmooth(geometry, matrix.makeTranslation(dx, dy, dz), tint, ALWAYS_COLOR);
    geometry.dispose();
  }
  add(new THREE.CylinderGeometry(2.35, 2.5, 0.48, 28), 0, -0.12, 0, color('stone'));
  add(new THREE.TorusGeometry(1.9, 0.05, 6, 36).rotateX(-Math.PI / 2), 0, 0.13, 0, color('glass'));
  for (const dx of [-1.85, 1.85]) {
    add(new THREE.CylinderGeometry(0.16, 0.24, 1.34, 6), dx, 0.76, 0, color('rock'));
    add(new THREE.OctahedronGeometry(0.26), dx, 1.57, 0, color('glass'));
  }
  const platform = new THREE.Mesh(builder.build(), material);
  platform.name = id;
  platform.position.set(x, y, z);
  root.add(platform);
  for (let i = -3; i <= 3; i++) {
    const offset = i * 0.6;
    const half = Math.sqrt(2.35 ** 2 - (Math.abs(offset) + 0.3) ** 2);
    physics.addBox(id, { x: x - half, y: y - 0.36, z: z + offset - 0.3 },
      { x: x + half, y: y + 0.12, z: z + offset + 0.3 });
  }
  const off = ctx.interactions.add({
    scene: 'wild',
    pos: new THREE.Vector3(x, y + 0.12, z),
    radius: 3,
    label: () => '海边传送阵 · E',
    activate: () => ctx.events.emit('travel:picker', { from: id }),
  });
  return () => {
    off();
    physics.removeGroup(id);
    platform.removeFromParent();
    platform.geometry.dispose();
  };
}
