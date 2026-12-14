import * as THREE from 'three';
import { color, LANTERN_BASE, type ColorKey } from '@/content/palette';
import { BUILDINGS } from '@/content/templates';
import { ALWAYS_COLOR, GeometryBuilder } from '@/engine/render/geometry-builder';
import { type Building, type CityLayout, groundAt } from '@/world/city/layout';
import { DX, DZ } from '@/world/city/site';
import { isGrandHubCity } from '@/world/planet/continent-gates';

// The hook is the local origin. A round festival lantern and a pointed lotus
// remain recognisable by silhouette even in fog or without colour.
function lantern(minglan: boolean): THREE.BufferGeometry {
  const g = new GeometryBuilder();
  const add = (part: THREE.BufferGeometry, key: ColorKey, lit = false, pose = new THREE.Matrix4()) => {
    g.mesh(part, pose, color(key) + (lit ? LANTERN_BASE + 0.25 : 0), ALWAYS_COLOR);
    part.dispose();
  };
  const lathe = (profile: number[][], key: ColorKey, lit = false) =>
    add(new THREE.LatheGeometry(profile.map(([r, y]) => new THREE.Vector2(r, y)), 10), key, lit);
  lathe([[0.014, -0.22], [0.014, 0.025]], 'brown');
  if (minglan) {
    lathe([[0, -0.65], [0.12, -0.62], [0.19, -0.55], [0.22, -0.48],
      [0.22, -0.35], [0.18, -0.27], [0.095, -0.2], [0, -0.19]], 'red', true);
    for (const y of [-0.63, -0.42, -0.205]) {
      const r = y === -0.42 ? 0.225 : 0.13;
      lathe([[0, y - 0.025], [r, y - 0.025], [r, y + 0.025], [0, y + 0.025]], 'yellow', true);
    }
    for (const x of [-0.034, 0.034])
      add(new THREE.CylinderGeometry(0.013, 0.032, 0.21, 5), 'red', false,
        new THREE.Matrix4().makeTranslation(x, -0.75, 0));
  } else {
    lathe([[0, -0.74], [0.15, -0.45], [0.075, -0.24], [0, -0.18]], 'water', true);
    for (let i = 0; i < 6; i++) {
      const pose = new THREE.Matrix4().makeRotationY(i * Math.PI / 3)
        .multiply(new THREE.Matrix4().makeTranslation(0.13, -0.36, 0))
        .multiply(new THREE.Matrix4().makeRotationZ(0.47));
      add(new THREE.OctahedronGeometry().scale(0.07, 0.23, 0.095), i % 2 ? 'purple' : 'teal', false, pose);
    }
    add(new THREE.OctahedronGeometry().scale(0.044, 0.075, 0.044), 'sky', true,
      new THREE.Matrix4().makeTranslation(0, -0.82, 0));
  }
  return g.build();
}

/** One instanced draw per visible street. Control changes reuse positions and the city material. */
export class SettlementLights {
  private readonly sun = lantern(true);
  private readonly lotus = lantern(false);
  private readonly batches: THREE.InstancedMesh[] = [];

  constructor(private readonly material: THREE.Material, private minglan: boolean) {}

  private batch(count: number): THREE.InstancedMesh {
    const mesh = new THREE.InstancedMesh(this.minglan ? this.sun : this.lotus, this.material, count);
    mesh.name = 'settlement:lanterns';
    this.batches.push(mesh);
    return mesh;
  }

  street(houses: readonly Building[], origin: { x: number; z: number }): THREE.InstancedMesh {
    const mesh = this.batch(houses.length);
    const pose = new THREE.Matrix4();
    houses.forEach((house, i) => {
      const style = BUILDINGS[house.template]!.key;
      const depth = house.hd + (style === 'barn' ? 0.54 : 0.86);
      const side = (house.id % 2 ? 1 : -1) * (style === 'shop' ? 1.85 : 1.29);
      const s = Math.sin(house.angle), c = Math.cos(house.angle);
      pose.makeRotationY(house.angle).setPosition(
        house.x - origin.x + c * side + s * depth, house.base + 2.78,
        house.z - origin.z - s * side + c * depth,
      );
      mesh.setMatrixAt(i, pose);
    });
    return mesh;
  }

  gates(city: CityLayout): THREE.InstancedMesh | null {
    if (!isGrandHubCity(city.chunks) || !city.gates.length) return null;
    const mesh = this.batch(2 * city.gates.length);
    mesh.position.set(city.ox, 0, city.oz);
    const pose = new THREE.Matrix4().makeScale(1.75, 1.75, 1.75);
    let i = 0;
    for (const gate of city.gates) {
      const x = (gate.ix + 0.5) * city.cell, z = (gate.iz + 0.5) * city.cell;
      const y = groundAt(city, city.ox + x, city.oz + z) + 5.3;
      const dx = DX[gate.dir]!, dz = DZ[gate.dir]!;
      for (const side of [-2.65, 2.65])
        mesh.setMatrixAt(i++, pose.setPosition(x + side * dz - 1.7 * dx, y, z - side * dx - 1.7 * dz));
    }
    return mesh;
  }

  setControl(minglan: boolean): void {
    if (minglan === this.minglan) return;
    this.minglan = minglan;
    for (const mesh of this.batches) {
      mesh.geometry = minglan ? this.sun : this.lotus;
      mesh.boundingSphere = mesh.boundingBox = null;
    }
  }

  dispose(): void {
    for (const mesh of this.batches) {
      mesh.removeFromParent();
      mesh.dispose();
    }
    this.batches.length = 0;
    this.sun.dispose();
    this.lotus.dispose();
  }
}
