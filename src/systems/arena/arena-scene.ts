// The arena as a scene of its own: coordinates, ground, colliders and light that have nothing to
// do with the open world (SceneManager.enterInstance puts the player in it). The same place for
// every client; the server judges hits on the same boxes (world/arena/site.ts).
import * as THREE from 'three';
import { ARENA } from '@/content/arena';
import { PhysicsWorld } from '@/engine/physics/world';
import { makeInkMaterial, shared } from '@/engine/render/ink-material';
import type { GameContext, GameScene } from '@/game/types';
import { ARENA_SITE as SITE, arenaBoxes } from '@/world/arena/site';
import { WildTrees } from '@/systems/wilderness/wild-trees';
import { arenaTrees, buildArena } from './arena-build';

/** The wall's and the cover's colliders. */
export function arenaPhysics(): PhysicsWorld {
  const physics = new PhysicsWorld(8);
  physics.ground = () => SITE.ground;
  for (const b of arenaBoxes(SITE)) physics.addBox('arena', b.min, b.max);
  // each stretch of wall as a turned box, a little long so stretches overlap. Far higher than it
  // looks: nothing a player can do gets them over it
  const W = ARENA.wall;
  const half = Math.sin(Math.PI / W.segments) * (SITE.radius + W.thickness) + 0.2;
  for (let i = 0; i < W.segments; i++) {
    const a = ((i + 0.5) / W.segments) * Math.PI * 2;
    const r = SITE.radius + W.thickness / 2;
    const x = Math.cos(a) * r;
    const z = Math.sin(a) * r;
    physics.addBox(
      'arena',
      { x: x - half, y: SITE.ground - 1, z: z - W.thickness / 2 },
      { x: x + half, y: SITE.ground + 40, z: z + W.thickness / 2 },
      {},
      Math.atan2(Math.cos(a), Math.sin(a)),
    );
  }
  return physics;
}

export class ArenaScene implements GameScene {
  readonly ref = { kind: 'arena' } as const;
  readonly name = '竞技场';
  readonly root = new THREE.Group();
  readonly physics = arenaPhysics();
  private readonly material = makeInkMaterial();
  private readonly trees = new WildTrees(this.root);
  private readonly mesh: THREE.Mesh;
  private readonly release: (() => void)[] = [];

  constructor(private readonly ctx: GameContext) {
    this.root.name = 'arena';
    this.mesh = new THREE.Mesh(buildArena(SITE), this.material);
    this.root.add(this.mesh);
    this.trees.add({ trees: arenaTrees(SITE), x0: 0, z0: 0 }, new THREE.Vector3());
    // out again through any of the four gatehouses; held, so nobody leaves a fight by accident
    for (let q = 0; q < 4; q++) {
      const a = (q / 4) * Math.PI * 2;
      const r = SITE.radius - 1;
      this.release.push(
        ctx.interactions.add({
          scene: 'arena',
          pos: new THREE.Vector3(Math.cos(a) * r, SITE.ground, Math.sin(a) * r),
          radius: 3,
          holdSeconds: 1,
          label: () => (ctx.arena?.inside && !ctx.arena.leaving ? '长按 E · 退出副本' : null),
          activate: () => ctx.arena?.leave(),
        }),
      );
    }
  }

  spawn(): { pos: THREE.Vector3; yaw: number } {
    const s = SITE.spawns[0]!;
    return { pos: new THREE.Vector3(s.x, s.y, s.z), yaw: s.yaw };
  }

  update(): void {
    this.trees.update(this.ctx.player.position);
  }

  activate(): void {
    const { renderer } = this.ctx;
    // full colour for both sides: no village's influence reaches in here, and no flower sea's
    shared.uCityCount.value = 0;
    renderer.setWildWater(false);
    for (const sea of renderer.flowerSeas) sea.set(0, 0, 0, 0);
    renderer.warmSpot.set(0, 0, 0, 0);
  }

  dispose(): void {
    for (const off of this.release) off();
    this.trees.dispose();
    this.mesh.geometry.dispose();
    this.material.dispose();
    this.root.removeFromParent();
  }
}
