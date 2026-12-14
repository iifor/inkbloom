import { Group, Vector3, Matrix4, PerspectiveCamera } from 'three';
import { expect, it } from 'vitest';
import { color } from '@/content/palette';
import { MeadowMotion, bendAt, MEADOW_CONTACTS } from '@/engine/render/meadow-motion';
import { LeafLitter } from '@/systems/wilderness/leaf-litter';
import { GrassField } from '@/systems/wilderness/grass';
import { stepRecording } from '@/systems/audio/footsteps';
import { createWilderness } from '@/world/wilderness/generator';

it('compresses the stems, recoils once and comes to rest', () => {
  expect(bendAt(-0.2)).toBe(0);
  expect(bendAt(0)).toBe(0);
  expect(bendAt(0.18)).toBe(1);
  expect(bendAt(0.73)).toBeGreaterThan(0);
  expect(bendAt(1.12)).toBeLessThan(0);
  expect(bendAt(1.5)).toBe(0);
});

it('keeps the field-relative trail local and bounded through teleports', () => {
  const field = new MeadowMotion();
  const p = new Vector3(1460970.1, 1.1, 6577.5);
  for (let i = 0; i < 20; ++i) field.press(p.x + 0.099, p.y, p.z, 4, 0.9);
  field.update(p, 4.2);
  expect(field.size.value).toBe(MEADOW_CONTACTS);
  expect(field.presses.value[0]!.x).toBeCloseTo(0.099, 7);
  field.update(p.clone().addScalar(200), 4.3);
  expect(field.size.value).toBe(0);
  field.clear();
  field.update(p, 4.4);
  expect(field.size.value).toBe(0);
});

const at = new Vector3(1461034, 5, 6541);
const wind = { wet: 0, windX: 1.1, windZ: 0.1 };
const tree = { x: at.x, z: at.z, y: at.y, crown: 2, height: 5, color: color('orange') };
const flat = { heightAt: () => 5, seed: 116 };
const chunk = { cx: Math.floor(at.x / 128), cz: Math.floor(at.z / 128) };

it('lifts existing leaves under deciduous canopies, settles at a new point and clears on unload', () => {
  const layer = new LeafLitter(flat, new Group());
  try {
    const drop = layer.add({ ...chunk, trees: [tree] });
    layer.update(at, 0.35, 0, 0);
    expect(layer.mesh.count).toBe(0);
    layer.update(at, 0.625, 0, 1);
    expect(layer.coverAt(at.x, at.z)).toBe(1);
    expect(layer.coverAt(at.x + 10, at.z)).toBe(0);
    const n = layer.mesh.count;
    expect(n).toBeGreaterThan(0);
    const snapshot = layer.mesh.instanceMatrix.array.slice(0, 16 * n);
    layer.disturb(at.x + 1, at.z, 0, 1, 2, wind);
    layer.update(at, 0.625, 0, 2.45);
    const m = new Matrix4();
    const height = () => Array.from({ length: n }, (_, i) => {
      layer.mesh.getMatrixAt(i, m);
      return m.elements[13];
    });
    expect(layer.mesh.count).toBe(n);
    expect(Math.max(...height())).toBeGreaterThan(0.2);
    layer.update(at, 0.625, 0, 4);
    expect(Math.max(...height())).toBeLessThan(0.05);
    expect(layer.mesh.instanceMatrix.array.slice(0, 16 * n)).not.toEqual(snapshot);
    drop();
    layer.update(at, 0.625, 0, 5);
    expect(layer.mesh.count).toBe(0);
  } finally { layer.dispose(); }
});

it('excludes palms, bamboo, evergreens and buried leaves', () => {
  const layer = new LeafLitter(flat, new Group());
  try {
    const remove = layer.add({ ...chunk, trees: [
      { ...tree, kind: 'palm' }, { ...tree, kind: 'bamboo' }, { ...tree, color: color('cedar') },
    ] });
    layer.update(at, 0.625, 0, 1);
    expect(layer.mesh.count).toBe(0);
    remove();
    layer.add({ ...chunk, trees: [tree] });
    layer.update(at, 0.625, 0.8, 2);
    expect(layer.mesh.count).toBe(0);
  } finally { layer.dispose(); }
});

it('retains the flower pigment and removes all drifting petals after settling', () => {
  const layer = new LeafLitter(flat, new Group());
  try {
    const tint = color('pink');
    for (let i = 0; i < 50; i++) layer.disturb(at.x, at.z, 0, 1, 2, wind, { x: at.x, z: at.z, y: 5.4, tint });
    layer.update(at, 0.38, 0, 2.1);
    expect(layer.mesh.count).toBe(48);
    expect(layer.mesh.instanceColor!.getX(0)).toBe(tint);
    layer.update(at, 0.38, 0, 5);
    expect(layer.mesh.count).toBe(0);
  } finally { layer.dispose(); }
});

it('reads only planted flowers in bloom across a distant field', () => {
  const world = createWilderness(139079317, [], 8);
  const field = new GrassField(world, new Group(), new PerspectiveCamera());
  const x = 1460838.1825757585, z = 6416.314312800765;
  const p = new Vector3(x, world.heightAt(x, z), z);
  try {
    for (let i = 0; i < 100; i++) {
      field.update(p, 0, 0, 0.5, 16);
      if (field.ready) break;
    }
    expect(field.blossomAt(x, z, 1)).toBeDefined();
    field.update(p, 0, 0, 0.83);
    expect(field.blossomAt(x, z, 1)).toBeUndefined();
  } finally { field.dispose(); }
}, 10000);

it('softens the high rustle as leaves get wet', () => {
  const ground = { footing: 'grass', leaves: 1, snow: 0, wet: 0 } as const;
  const crackle = (wet: number) => stepRecording({ ...ground, wet }, 1)!.extra.find(n => n.type === 'highpass')!.gain!;
  expect(crackle(0.8)).toBeLessThan(crackle(0));
});
