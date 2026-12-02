import * as THREE from 'three';
import { ALWAYS_COLOR, GeometryBuilder } from '@/engine/render/geometry-builder';
import { color, type ColorKey } from '@/content/palette';
import type { NpcJob } from '@/content/npc-jobs';

/** Fill missing equipment on the civilian animation pack; keep authored RPG/KayKit props. */
export function npcEquipment(model: THREE.Object3D, job: NpcJob, material: THREE.Material): THREE.Object3D[] {
  const result: THREE.Object3D[] = [];
  const names: string[] = [];
  model.traverse((o) => names.push(o.name));
  const attach = (left: boolean, name: string, build: (g: GeometryBuilder) => void) => {
    const hand = [
      'handslot.' + (left ? 'l' : 'r'),
      'Fist_' + (left ? 'L' : 'R'),
      'Fist.' + (left ? 'L' : 'R'),
    ]
      .map((n) => model.getObjectByName(n))
      .find(Boolean);
    if (!hand) return;
    const g = new GeometryBuilder();
    build(g);
    const mesh = new THREE.Mesh(g.build(), material);
    mesh.name = 'NPC_' + name;
    // Convert metres into the imported rig's hand units. The resident's outer
    // transform can be flattened during infection and must still affect the prop.
    const handInActor = new THREE.Matrix4();
    for (let node: THREE.Object3D | null = hand; node && node !== model.parent; node = node.parent) {
      if (node.matrixAutoUpdate) node.updateMatrix();
      handInActor.premultiply(node.matrix);
    }
    const scale = new THREE.Vector3().setFromMatrixScale(handInActor);
    mesh.scale.set(1 / scale.x, 1 / scale.y, 1 / scale.z);
    if (!left) mesh.rotation.x = Math.PI / 2;
    hand.add(mesh);
    result.push(mesh);
  };
  const piece = (
    g: GeometryBuilder,
    shape: THREE.BufferGeometry,
    x: number,
    y: number,
    z: number,
    pigment: ColorKey,
  ) => g.mesh(shape, new THREE.Matrix4().makeTranslation(x, y, z), color(pigment), ALWAYS_COLOR);
  if (
    job.weapon !== 'fist' &&
    job.weapon !== 'bow' &&
    !names.some((n) => /Sword|Axe|Staff|Hammer/i.test(n))
  ) {
    attach(false, job.weapon, (g) => {
      piece(
        g,
        new THREE.CylinderGeometry(0.028, 0.028, job.weapon === 'staff' ? 1.25 : 0.3, 6),
        0,
        0.06,
        0,
        'brown',
      );
      if (job.weapon === 'sword') {
        piece(g, new THREE.BoxGeometry(0.09, 0.62, 0.035), 0, 0.46, 0, 'cream');
        piece(g, new THREE.BoxGeometry(0.25, 0.045, 0.055), 0, 0.15, 0, 'yellow');
      } else if (job.weapon === 'axe' || job.weapon === 'hammer') {
        piece(g, new THREE.CylinderGeometry(0.028, 0.028, 0.5, 6), 0, 0.25, 0, 'brown');
        piece(
          g,
          new THREE.BoxGeometry(job.weapon === 'axe' ? 0.4 : 0.28, 0.18, job.weapon === 'axe' ? 0.055 : 0.18),
          0.07,
          0.5,
          0,
          'charcoal',
        );
      } else piece(g, new THREE.OctahedronGeometry(0.12), 0, 0.73, 0, 'blue');
    });
  }
  if (job.shield && !names.some((n) => /Shield/i.test(n)))
    attach(true, 'Shield', (g) => {
      piece(g, new THREE.BoxGeometry(0.54, 0.65, 0.07), 0, 0, 0.05, 'blue');
      piece(g, new THREE.BoxGeometry(0.59, 0.07, 0.1), 0, 0.29, 0.05, 'yellow');
      piece(g, new THREE.BoxGeometry(0.07, 0.64, 0.1), 0, 0, 0.05, 'yellow');
    });
  return result;
}
