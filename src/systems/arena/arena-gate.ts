// The arena's gate in a village square: a timber paifang with red silk on one post and blue on
// the other. Standing under it, E goes into the arena's own scene (arena-system.ts); coming out
// again ends up back here.
import * as THREE from 'three';
import { color, LANTERN_BASE } from '@/content/palette';
import type { PhysicsWorld } from '@/engine/physics/world';
import { ALWAYS_COLOR, GeometryBuilder } from '@/engine/render/geometry-builder';
import { makeInkMaterial } from '@/engine/render/ink-material';
import type { GameContext } from '@/game/types';
import { GATE_HALF, GATE_POST, gatePosts, type ArenaGateSite } from '@/world/city/arena-gate';
import { roof, rounded, soffit } from './arena-build';

/** The posts' height, and how far their feet reach down, for sloping squares. */
const POST = 4.3;
const FOOT = 1.2;

/** Local frame: x across the opening, +z towards the square. */
export function buildArenaGate(): THREE.BufferGeometry {
  const g = new GeometryBuilder();
  const m = new THREE.Matrix4();
  const put = (geo: THREE.BufferGeometry, x: number, y: number, z: number, c: number): void =>
    g.meshSmooth(geo, m.makeTranslation(x, y, z), c, ALWAYS_COLOR);
  for (const side of [-1, 1]) {
    const x = side * GATE_HALF;
    put(rounded(GATE_POST * 2, 0.6 + FOOT, GATE_POST * 2), x, (0.6 - FOOT) / 2, 0, color('stone'));
    put(rounded(0.3, POST - 0.5, 0.3), x, 0.5 + (POST - 0.5) / 2, 0, color('brown'));
    // silk down both faces of the post
    for (const face of [-1, 1]) {
      put(rounded(0.46, 1.8, 0.04), x, 2.15, face * 0.19, color(side > 0 ? 'red' : 'blue'));
      put(rounded(0.5, 0.1, 0.07), x, 3.08, face * 0.19, color('cream'));
      put(rounded(0.5, 0.08, 0.06), x, 1.24, face * 0.19, color('cream'));
    }
    // a lantern under the beam, inside each post
    put(rounded(0.04, 0.3, 0.04), side * 1.3, 3.1, 0, color('charcoal'));
    put(new THREE.SphereGeometry(0.21, 14, 10).scale(1, 1.15, 1), side * 1.3, 2.78, 0, LANTERN_BASE + color('orange') + 0.25);
    put(rounded(0.18, 0.07, 0.18), side * 1.3, 3.02, 0, color('charcoal'));
  }
  // two beams with a plaque between them
  put(rounded(GATE_HALF * 2 + 1.1, 0.26, 0.34), 0, 3.35, 0, color('brown'));
  put(rounded(GATE_HALF * 2 + 0.7, 0.24, 0.34), 0, 4.25, 0, color('brown'));
  put(rounded(1.5, 0.78, 0.2), 0, 3.8, 0, color('charcoal'));
  // crossed swords on both sides of it
  for (const face of [-1, 1]) {
    for (const lean of [-1, 1]) {
      const at = (geo: THREE.BufferGeometry, along: number, c: number): void => {
        const turn = new THREE.Matrix4().makeRotationZ(lean * 1.05);
        const shift = new THREE.Matrix4().makeTranslation(0, along, 0);
        g.meshSmooth(geo, m.makeTranslation(0, 3.8, face * 0.115).multiply(turn).multiply(shift), c, ALWAYS_COLOR);
      };
      at(rounded(0.07, 1.0, 0.05), 0.04, color('cream'));
      at(rounded(0.24, 0.06, 0.07), -0.32, color('yellow'));
    }
  }
  const w = GATE_HALF * 2 + 2;
  put(roof(w, 1.9, 0.95, w * 0.62), 0, 4.4, 0, color('slateTile'));
  put(soffit(w, 1.9, w * 0.62), 0, 4.38, 0, color('brown'));
  put(rounded(w * 0.62 + 0.3, 0.2, 0.2), 0, 5.36, 0, color('charcoal'));
  return g.build();
}

/** Stand the gate at `site`; returns what takes it away again (its colliders go with `group`). */
export function mountArenaGate(
  ctx: GameContext,
  site: ArenaGateSite,
  scene: string,
  physics: PhysicsWorld,
  group: string,
  parent: THREE.Object3D,
): () => void {
  const material = makeInkMaterial();
  const mesh = new THREE.Mesh(buildArenaGate(), material);
  mesh.name = 'arena-gate';
  mesh.position.set(site.x, site.y, site.z);
  mesh.rotation.y = site.yaw;
  mesh.castShadow = mesh.receiveShadow = true;
  parent.add(mesh);
  for (const p of gatePosts(site))
    physics.addBox(
      group,
      { x: p.x - GATE_POST, y: site.y - FOOT, z: p.z - GATE_POST },
      { x: p.x + GATE_POST, y: site.y + POST, z: p.z + GATE_POST },
      {},
      site.yaw,
    );
  const label = (): string | null => {
    const { arena } = ctx;
    if (!arena) return '竞技场 · 联机时可以进去对战';
    return arena.gatePrompt();
  };
  const remove = ctx.interactions.add({
    scene,
    pos: new THREE.Vector3(site.x, site.y, site.z),
    radius: GATE_HALF,
    availableToObserver: true,
    label,
    activate: () => ctx.arena?.join(),
  });
  return () => {
    remove();
    mesh.removeFromParent();
    mesh.geometry.dispose();
    material.dispose();
  };
}
