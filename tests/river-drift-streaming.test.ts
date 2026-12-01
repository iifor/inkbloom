import * as THREE from 'three';
import { afterEach, expect, it, vi } from 'vitest';
import type { Wilderness } from '@/world/wilderness/generator';
import { RiverDrift } from '@/systems/wilderness/river-drift';

const jobs = vi.hoisted(() => ({
  started: [] as string[],
  finished: [] as string[],
  cancelled: [] as string[],
}));
vi.mock('@/world/wilderness/river-drift', () => ({
  DRIFT_CELL: 8,
  DRIFT_STEP: 0.5,
  riverDriftTrackSteps: function* (_world: unknown, x: number, z: number) {
    const key = `${x},${z}`;
    jobs.started.push(key);
    let done = false;
    try {
      yield;
      yield;
      done = true;
      jobs.finished.push(key);
      return null;
    } finally {
      if (!done) jobs.cancelled.push(key);
    }
  },
}));

afterEach(() => {
  vi.restoreAllMocks();
  for (const list of Object.values(jobs)) list.length = 0;
});

function setup() {
  let clock = 0;
  vi.spyOn(performance, 'now').mockImplementation(() => ++clock);
  const root = new THREE.Group(),
    material = new THREE.MeshBasicMaterial();
  const field = new RiverDrift({} as Wilderness, root, material);
  return { root, field, material };
}

it('shares a frame budget across tracks and eventually surveys every nearby cell', () => {
  const { field, root, material } = setup();
  const player = new THREE.Vector3();
  field.update(0, player);
  expect(jobs.started).toEqual(['0,0']);
  expect(jobs.finished).toEqual([]);
  for (let i = 0; i < 600; i++) field.update(0, player);
  expect(new Set(jobs.finished).size).toBe(169);
  expect(jobs.started).toHaveLength(169);
  field.dispose();
  material.dispose();
  expect(root.children).toHaveLength(0);
});

it('cancels obsolete work on a teleport and releases unfinished work on disposal', () => {
  const { field, root, material } = setup();
  field.update(0, new THREE.Vector3());
  field.update(0, new THREE.Vector3(800, 0, -800));
  expect(jobs.cancelled).toEqual(['0,0']);
  expect(jobs.started).toEqual(['0,0', '100,-100']);
  const dispose = root.children.map((mesh) => vi.spyOn(mesh as THREE.InstancedMesh, 'dispose'));
  field.dispose();
  material.dispose();
  expect(jobs.cancelled).toEqual(['0,0', '100,-100']);
  expect(jobs.finished).toEqual([]);
  for (const spy of dispose) expect(spy).toHaveBeenCalledOnce();
});
