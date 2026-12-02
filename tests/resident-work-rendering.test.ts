import * as THREE from 'three';
import { expect, it } from 'vitest';
import { ResidentWork } from '@/systems/figures/resident-work';

it('keeps working props in the ink G-buffer while switching between farming and fishing', () => {
  const actor = new THREE.Group();
  actor.position.set(10, 2, 10);
  const work = new ResidentWork(new THREE.Group());
  actor.add(work.root);
  work.update('farm', 0.6, actor, () => 2);
  const visible = () => work.root.children.filter((o) => o.visible) as THREE.Mesh[];
  expect(visible()).toHaveLength(2);
  work.update('fish', 1.2, actor);
  expect(visible()).toHaveLength(3);
  const materials = new Set<THREE.Material>();
  for (const mesh of work.root.children as THREE.Mesh[]) {
    expect(mesh.material).toBeInstanceOf(THREE.ShaderMaterial);
    materials.add(mesh.material as THREE.Material);
    const geometry = mesh.geometry,
      count = geometry.getAttribute('position').count;
    expect(geometry.getAttribute('aColor').count).toBe(count);
    expect(geometry.getAttribute('aSurface').count).toBe(count);
    expect(geometry.getAttribute('aPane').count).toBe(count);
    expect(
      [...mesh.position.toArray(), ...mesh.scale.toArray(), ...mesh.quaternion.toArray()].every(
        Number.isFinite,
      ),
    ).toBe(true);
  }
  // All four props reuse the same already-warmed village program.
  expect(materials.size).toBe(1);
  work.update('farm', 2.5, actor, () => 2);
  expect(visible()).toHaveLength(2);
});
