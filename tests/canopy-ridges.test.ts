import { readFile } from 'node:fs/promises';
import * as THREE from 'three';
import { expect, it } from 'vitest';
import { sharedGltfLoader } from '@/engine/render/gltf-loader';
import { ResidentFigure } from '@/systems/figures/kaykit-villager';
import type { PlayerPose } from '@/systems/figures/player-pose';
import { landscapeGeometry } from '@/systems/wilderness/distant-terrain';
import { createWilderness } from '@/world/wilderness/generator';

function sampleHill(altitude: number) {
  const w = createWilderness(42);
  let reads = 0;
  const terrainHeightAt = (x: number, z: number) => {
    reads++;
    return altitude + (x + 512) * 0.02 - z * 0.008;
  };
  const steps = landscapeGeometry({ ...w, terrainHeightAt }, { x: -512, z: 0, size: 512, key: 'hill' });
  let result;
  do result = steps.next();
  while (!result.done);
  return { g: result.value, reads };
}

it('adds interior mountain samples on both sides of a shared edge and recovers the plane normal', () => {
  const flat = sampleHill(0),
    mountain = sampleHill(45);
  try {
    const p = mountain.g.getAttribute('position'),
      normal = mountain.g.getAttribute('normal');
    expect(p.count).toBeGreaterThan(flat.g.getAttribute('position').count);
    expect(mountain.reads).toBeLessThan(p.count * 3);
    const direction = new THREE.Vector3(-0.02, 1, 0.008).normalize();
    const edges = new Map<string, number>();
    const idx = mountain.g.index!;
    for (let i = 0; i < idx.count; i++) {
      const a = idx.getX(i),
        b = idx.getX(i % 3 === 2 ? i - 2 : i + 1);
      const key = a < b ? a + ',' + b : b + ',' + a;
      edges.set(key, (edges.get(key) ?? 0) + 1);
    }
    let open = 0;
    for (const count of edges.values()) {
      if (count === 1) open++;
      else expect(count).toBe(2);
    }
    expect(open).toBe((4 * 512) / 4);
    for (let i = 0; i < p.count; i++) {
      expect(new THREE.Vector3().fromBufferAttribute(normal, i).distanceTo(direction)).toBeLessThan(1e-5);
    }
  } finally {
    flat.g.dispose();
    mountain.g.dispose();
  }
});

it('pins cape embroidery to the rogue mesh without touching other parts or the source', async () => {
  const bytes = await readFile(new URL('../public/models/kaykit/rogue.glb', import.meta.url));
  const gltf = await sharedGltfLoader.parseAsync(
    bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.length),
    '',
  );
  const actor = new ResidentFigure(gltf);
  try {
    const cape = actor.root.getObjectByName('Rogue_Cape') as THREE.Mesh;
    const head = actor.root.getObjectByName('Rogue_Head') as THREE.Mesh;
    const material = head.geometry.getAttribute('aCharacterMaterial');
    const slots = Array.from({ length: material.count }, (_, i) => material.getX(i));
    const hair = slots.filter((s) => Math.round(s) === 3);
    expect(Math.min(...hair)).toBe(3);
    expect(Math.max(...hair)).toBeGreaterThan(3.1);
    expect(Math.max(...hair)).toBeLessThan(3.5);
    expect(slots.every((s) => Number.isInteger(s) || Math.round(s) === 3)).toBe(true);
    const pane = cape.geometry.getAttribute('aPane');
    const ys = Array.from({ length: pane.count }, (_, i) => pane.getY(i));
    expect(Math.min(...ys)).toBe(0);
    expect(Math.max(...ys)).toBe(1);
    expect((gltf.scene.getObjectByName('Rogue_Cape') as THREE.Mesh).geometry.hasAttribute('aPane')).toBe(
      false,
    );
    actor.root.traverse((o) => {
      if (o instanceof THREE.Mesh && o !== cape)
        expect(o.geometry.getAttribute('aPane').array.every((x: number) => x === 0)).toBe(true);
    });
  } finally {
    actor.dispose();
  }
});

it('restores head tracking before the next clip and never accumulates pitch', async () => {
  const bytes = await readFile(new URL('../public/models/kaykit/rogue.glb', import.meta.url));
  const gltf = await sharedGltfLoader.parseAsync(
    bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.length),
    '',
  );
  const forward = new ResidentFigure(gltf);
  const raised = new ResidentFigure(gltf);
  const head = (actor: ResidentFigure) =>
    actor.root.getObjectByName('head') ?? actor.root.getObjectByName('Head');
  const pose: PlayerPose = {
    x: 0,
    y: 0,
    z: 0,
    yaw: 0,
    pitch: 1,
    walk: 0,
    stride: 0,
    air: false,
    glide: false,
    hurt: 0,
    dying: -1,
    t: 0,
  };
  try {
    for (let frame = 0; frame < 100; frame++) {
      forward.poseAt(['Idle'], frame / 60);
      raised.poseAt(['Idle'], frame / 60, pose);
    }
    const angle = () => head(forward)!.quaternion.angleTo(head(raised)!.quaternion);
    expect(angle()).toBeGreaterThan(0.2);
    expect(angle()).toBeLessThan(0.34);
    forward.poseAt(['Swim'], 2);
    raised.poseAt(['Swim'], 2);
    expect(angle()).toBeLessThan(0.001);
  } finally {
    forward.dispose();
    raised.dispose();
  }
});
