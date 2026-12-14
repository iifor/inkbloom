import * as THREE from 'three';
import { expect, it } from 'vitest';
import { LANTERN_BASE } from '@/content/palette';
import { ALWAYS_COLOR } from '@/engine/render/geometry-builder';
import { generateCity } from '@/world/city/layout';
import { SettlementLights } from '@/systems/city/settlement-lights';

it('hangs one reusable light per door and a pair at each gatehouse, in local coordinates', () => {
  const town = generateCity('c1_1', 2, 4, 'nz', () => 3);
  const material = new THREE.MeshBasicMaterial();
  const lights = new SettlementLights(material, true);
  const origin = { x: 132, z: -43 };
  const street = lights.street(town.buildings, origin);
  expect(street.count).toBeGreaterThan(0);
  expect(street.count).toBe(town.buildings.length);
  expect(lights.gates({ ...town, chunks: 2 })).toBeNull();
  const gate = lights.gates(town)!;
  expect(gate.count).toBe(2 * town.gates.length);
  const root = new THREE.Group();
  root.add(street, gate);
  const m = new THREE.Matrix4();
  const pos = new THREE.Vector3();
  town.buildings.forEach((house, i) => {
    street.getMatrixAt(i, m);
    pos.setFromMatrixPosition(m);
    const x = pos.x + origin.x - house.x, z = pos.z + origin.z - house.z;
    const forward = x * Math.sin(house.angle) + z * Math.cos(house.angle) - house.hd;
    expect(forward).toBeGreaterThan(0.5);
    expect(forward).toBeLessThan(0.9);
    expect(pos.y - house.base).toBeCloseTo(2.78);
  });
  const sun = street.geometry;
  const matrices = street.instanceMatrix.array.slice();
  lights.setControl(false);
  const lotus = street.geometry;
  expect(lotus).not.toBe(sun);
  expect(gate.geometry).toBe(lotus);
  let disposed = 0;
  for (const geometry of [sun, lotus]) {
    expect(geometry.getAttribute('position').array.every(Number.isFinite)).toBe(true);
    expect(geometry.getAttribute('normal').array.every(Number.isFinite)).toBe(true);
    expect(geometry.getAttribute('aSurface').array.every(x => x === ALWAYS_COLOR)).toBe(true);
    expect(geometry.getAttribute('aColor').array.some(x => x >= LANTERN_BASE)).toBe(true);
    geometry.addEventListener('dispose', () => disposed++);
  }
  lights.setControl(true);
  expect(street.geometry).toBe(sun);
  expect(street.instanceMatrix.array).toEqual(matrices);
  lights.dispose();
  expect(disposed).toBe(2);
  expect(root.children).toHaveLength(0);
  material.dispose();
});
