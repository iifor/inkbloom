import * as THREE from 'three';
import { color } from '@/content/palette';
import { ALWAYS_COLOR, GeometryBuilder } from '@/engine/render/geometry-builder';
import { makeInkMaterial } from '@/engine/render/ink-material';
import type { GameContext } from '@/game/types';
import { npcBattles } from '@/systems/combat/npc-combat';
import type { NpcJobKey } from '@/content/npc-jobs';
import type { ModelKey } from '@/content/role-combat';

export const npcStrokeModel = {
  villager: 'animated/BaseCharacter', doctor: 'animated/BaseCharacter', cook: 'animated/BaseCharacter',
  skirmisher: 'animated/BaseCharacter', guard: 'knight', swordsman: 'rpg/Warrior', smith: 'rpg/Cleric',
  woodcutter: 'barbarian', archer: 'rpg/Ranger', mage: 'mage',
} as const satisfies Record<NpcJobKey, ModelKey>;

/** Draw the actual simulated projectile positions, not a second cosmetic trajectory. */
export class NpcBattleFx {
  private readonly arrows: THREE.InstancedMesh;
  private readonly spells: THREE.InstancedMesh;
  private readonly healing: THREE.InstancedMesh;
  private readonly m = new THREE.Matrix4();
  private readonly q = new THREE.Quaternion();
  private readonly z = new THREE.Vector3(0, 0, 1);
  private readonly one = new THREE.Vector3(1, 1, 1);
  constructor(private readonly ctx: GameContext) {
    const arrow = new GeometryBuilder();
    arrow.mesh(
      new THREE.CylinderGeometry(0.025, 0.025, 0.65, 5),
      new THREE.Matrix4().makeRotationX(Math.PI / 2),
      color('brown'),
      ALWAYS_COLOR,
    );
    const head = new THREE.ConeGeometry(0.09, 0.2, 4);
    head.rotateX(Math.PI / 2);
    head.translate(0, 0, 0.38);
    arrow.mesh(head, new THREE.Matrix4(), color('cream'), ALWAYS_COLOR);
    for (const side of [-1, 1]) {
      const feather = new THREE.BoxGeometry(0.04, 0.10, 0.22);
      arrow.mesh(feather, new THREE.Matrix4().makeRotationX(side * 0.32).setPosition(0, side * 0.045, -0.26), color('cream'), ALWAYS_COLOR);
      feather.dispose();
    }
    const spell = new GeometryBuilder();
    spell.mesh(new THREE.IcosahedronGeometry(0.18, 0), new THREE.Matrix4(), color('blue'), ALWAYS_COLOR);
    const ring = new GeometryBuilder();
    ring.mesh(
      new THREE.TorusGeometry(0.85, 0.035, 4, 24),
      new THREE.Matrix4().makeRotationX(Math.PI / 2),
      color('green'),
      ALWAYS_COLOR,
    );
    this.arrows = new THREE.InstancedMesh(arrow.build(), makeInkMaterial(), 128);
    const magic = makeInkMaterial();
    magic.defines.ATTACK_STROKE = '';
    this.spells = new THREE.InstancedMesh(spell.build(), magic, 128);
    this.healing = new THREE.InstancedMesh(ring.build(), makeInkMaterial(), 128);
    for (const mesh of [this.arrows, this.spells, this.healing]) {
      mesh.count = 0;
      mesh.frustumCulled = false;
      ctx.renderer.scene.add(mesh);
    }
  }
  update(): void {
    let arrows = 0,
      spells = 0,
      healers = 0;
    const battles = npcBattles(this.ctx);
    for (const shot of battles.projectiles.shots) {
      if (shot.owner.physics !== this.ctx.scenes.active.physics) continue;
      this.q.setFromUnitVectors(this.z, shot.direction);
      this.m.compose(shot.position, this.q, this.one);
      if (shot.kind === 'arrow') this.arrows.setMatrixAt(arrows++, this.m);
      else this.spells.setMatrixAt(spells++, this.m);
    }
    for (const npc of battles.people)
      if (healers < 128 && npc.alive && npc.healing > 0 && npc.physics === this.ctx.scenes.active.physics) {
        this.m.makeTranslation(npc.position.x, npc.position.y + 0.08, npc.position.z);
        this.healing.setMatrixAt(healers++, this.m);
      }
    this.arrows.count = arrows;
    this.spells.count = spells;
    this.healing.count = healers;
    for (const mesh of [this.arrows, this.spells, this.healing]) mesh.instanceMatrix.needsUpdate = true;
  }
  dispose(): void {
    for (const mesh of [this.arrows, this.spells, this.healing]) {
      mesh.removeFromParent();
      mesh.geometry.dispose();
      (mesh.material as THREE.Material).dispose();
    }
  }
}
