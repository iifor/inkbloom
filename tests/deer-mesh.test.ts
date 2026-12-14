import * as THREE from 'three';
import { expect, it } from 'vitest';
import { deerGeometry, POLL, WITHERS } from '@/systems/wilderness/deer-mesh';

it.each([false, true])('keeps a shared, painted deer mesh within the herd budget (antlers %s)', (stag) => {
  const meshes = deerGeometry(stag);
  const p = new THREE.Vector3();
  try {
    let faces = 0;
    for (const [key, mesh] of Object.entries(meshes)) {
      const positions = mesh.getAttribute('position');
      const normals = mesh.getAttribute('normal');
      const paint = mesh.getAttribute('aPropAlbedo');
      expect(paint.count).toBe(positions.count);
      expect(normals.count).toBe(positions.count);
      faces += mesh.index!.count / 3 * (key === 'upper' || key === 'lower' ? 4 : 1);
      for (let i = 0; i < positions.count; i++) {
        if (!Number.isFinite(p.fromBufferAttribute(positions, i).length())) throw Error('invalid deer position');
        if (!(Math.abs(p.fromBufferAttribute(normals, i).length() - 1) < 1e-4)) throw Error('invalid deer normal');
      }
    }
    expect(faces).toBeLessThan(10000);
    const head = meshes.head;
    head.computeBoundingBox();
    expect(head.boundingBox!.max.y).toBeCloseTo(stag ? 0.72 : 0.256, 2);

    // The muzzle reaches the grass while both ears and the crown stay clear.
    const at = head.getAttribute('position');
    let low = Infinity, crown = Infinity;
    const pitch = new THREE.Vector3(1, 0, 0);
    for (let i = 0; i < at.count; i++) {
      p.fromBufferAttribute(at, i);
      const top = p.y > 0.155;
      p.applyAxisAngle(pitch, -1.075).add(POLL).applyAxisAngle(pitch, 1.974).add(WITHERS);
      low = Math.min(low, p.y);
      if (top) crown = Math.min(crown, p.y);
    }
    expect(low).toBeGreaterThan(-0.012);
    expect(low).toBeLessThan(0.06);
    expect(crown).toBeGreaterThan(0.3);
  } finally {
    for (const mesh of Object.values(meshes)) mesh.dispose();
  }
});
