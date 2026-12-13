import * as THREE from 'three';
import { expect, it } from 'vitest';
import { color } from '@/content/palette';
import { GeometryBuilder } from '@/engine/render/geometry-builder';
import { appendGroundProp } from '@/systems/wilderness/build-ground-props';
import { BASALT, BOULDER, PEBBLE, SANDSTONE, SHORE_ROCK } from '@/systems/wilderness/stone-shape';
import type { GroundProp, RockVariant } from '@/world/wilderness/ground-props';

it('keeps the rock templates closed, consistently wound and within the original boulder budget', () => {
  for (const shape of [BOULDER, BASALT, SANDSTONE, SHORE_ROCK, PEBBLE]) {
    const pos = shape.getAttribute('position');
    const normal = shape.getAttribute('normal');
    const index = shape.index!;
    expect(index.count / 3).toBeLessThanOrEqual(shape === PEBBLE ? 20 : 80);
    expect(pos.count).toBeLessThanOrEqual(shape === PEBBLE ? 12 : 42);
    const edges = new Set<number>();
    let volume = 0;
    const at = (i: number) => new THREE.Vector3().fromBufferAttribute(pos, index.getX(i));
    for (let i = 0; i < index.count; i += 3) {
      for (let j = 0; j < 3; j++) {
        const u = index.getX(i + j);
        const v = index.getX(i + ((j + 1) % 3));
        edges.add(u * pos.count + v);
      }
      const a = at(i),
        b = at(i + 1),
        c = at(i + 2);
      const face = new THREE.Vector3().subVectors(b, a).cross(new THREE.Vector3().subVectors(c, a));
      expect(face.lengthSq()).toBeGreaterThan(1e-8);
      volume += a.dot(face) / 6;
    }
    expect(volume).toBeGreaterThan(0);
    expect(edges.size).toBe(index.count);
    for (const key of edges) {
      const reverse = (key % pos.count) * pos.count + Math.floor(key / pos.count);
      expect(edges.has(reverse)).toBe(true);
    }
    for (let i = 0; i < pos.count; i++)
      expect(new THREE.Vector3().fromBufferAttribute(normal, i).length()).toBeCloseTo(1, 5);
  }
});

function build(kind: GroundProp['kind'], variant?: RockVariant) {
  const g = new GeometryBuilder();
  const prop = { kind, variant, x: 0, y: 0, z: 0, seed: 42, scale: 1, rise: 0, yaw: 0 };
  let samples = 0;
  appendGroundProp(g, prop, () => {
    samples++;
    return 0;
  });
  return { mesh: g.build(), samples };
}

it('batches light shingle and rocky outcrops without extra terrain samples', () => {
  const shingle = build('shingle');
  expect(shingle.samples).toBeGreaterThanOrEqual(12);
  expect(shingle.samples).toBeLessThanOrEqual(22);
  expect(shingle.mesh.index!.count / 3).toBe(shingle.samples * 20);
  expect(shingle.mesh.getAttribute('position').count).toBe(shingle.samples * 12);
  shingle.mesh.dispose();

  for (const variant of ['sandstone', 'basalt', 'reef', 'cluster'] as const) {
    const { mesh, samples } = build('outcrop', variant);
    expect(samples).toBe(variant === 'reef' ? 7 : 6);
    expect(mesh.index!.count / 3).toBeLessThanOrEqual(3 * 80 + (samples - 3) * 20);
    mesh.dispose();
  }
});

it.each(['reef', 'cluster'] as const)('keeps moss on the exposed %s stone', (variant) => {
  const { mesh } = build('mossRock', variant);
  const tint = mesh.getAttribute('aColor');
  const pos = mesh.getAttribute('position');
  const heights: number[] = [];
  for (let i = 0; i < tint.count; i++) {
    if (tint.getX(i) === color('forest')) heights.push(pos.getY(i));
  }
  expect(heights.length).toBeGreaterThan(0);
  expect(heights.reduce((sum, y) => sum + y, 0) / heights.length).toBeGreaterThan(0.25);
  mesh.dispose();
});
