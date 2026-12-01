import { afterEach, expect, it, vi } from 'vitest';
import { Group, MeshBasicMaterial } from 'three';
import { shared } from '@/engine/render/ink-material';
import { WildInkWells } from '@/systems/wilderness/ink-wells';
import { createWilderness } from '@/world/wilderness/generator';
import {
  cachedInkWellsNear,
  inkWellInChunk,
  inkWellsNear,
  inkWellsNearSteps,
} from '@/world/wilderness/ink-wells';
import { finishSteps } from '@/world/math/steps';
import { headless } from './support/headless';

// Captured from the synchronous implementation, before the cooperative survey change.
const expected = [
  {
    id: 'w1_2',
    cx: 1,
    cz: 2,
    x: 212.1624822244048,
    y: 1.413540997151419,
    z: 329.5785830169916,
    seed: 3049537833,
  },
  {
    id: 'w3_0',
    cx: 3,
    cz: 0,
    x: 490.2894349396229,
    y: 1.373669167709016,
    z: 28.265366829931736,
    seed: 4039480940,
  },
  {
    id: 'w3_3',
    cx: 3,
    cz: 3,
    x: 439.7565542012453,
    y: 0.66977755725916,
    z: 403.0015273615718,
    seed: 1778678126,
  },
  {
    id: 'w4_2',
    cx: 4,
    cz: 2,
    x: 554.8246801570058,
    y: 2.2202403460729414,
    z: 304.15882344543934,
    seed: 1200115875,
  },
];
const anchor = expected[0]!;
const records = () => new Map(expected.map((w) => [w.id, 123]));
const world = () => createWilderness(4242, [], 6);
afterEach(() => vi.restoreAllMocks());

it('yields cold saved-well queries and keeps the exact original coordinates and order', () => {
  const w = world(),
    known = records();
  const steps = inkWellsNearSteps(w, anchor.x, anchor.z, 500, known);
  expect(steps.next().done).toBe(false);
  expect(cachedInkWellsNear(w, anchor.x, anchor.z, 500, known)).toEqual([]);
  expect(finishSteps(steps)).toEqual(expected);
  expect(cachedInkWellsNear(w, anchor.x, anchor.z, 500, known)).toEqual(expected);
});

it('shares pending work with synchronous rules and releases cancelled surveys', () => {
  const w = world(),
    known = records();
  const cancelled = inkWellsNearSteps(w, anchor.x, anchor.z, 500, known);
  expect(cancelled.next().done).toBe(false);
  cancelled.return([]);
  const pending = inkWellsNearSteps(w, anchor.x, anchor.z, 500, known);
  expect(pending.next().done).toBe(false);
  expect(inkWellsNear(w, anchor.x, anchor.z, 500, known)).toEqual(expected);
  expect(finishSteps(pending)).toEqual(expected);
});

function scene() {
  const h = headless();
  Object.assign(h.ctx, { wilderness: world() });
  h.ctx.player.position.set(anchor.x, anchor.y, anchor.z);
  const material = new MeshBasicMaterial();
  const wells = new WildInkWells(h.ctx, material, new Group());
  shared.uWellCount.value = 0;
  return { ...h, wells, material };
}

it('prepares saved colour behind loading and applies a newly cleansed loaded well immediately', () => {
  const { ctx, wells, material } = scene();
  try {
    for (const [id, time] of records()) ctx.state.cleansed.set(id, time);
    finishSteps(wells.prepare(ctx.player.position));
    expect(shared.uWellCount.value).toBe(4);
    ctx.state.cleansed.clear();
    inkWellInChunk(ctx.wilderness, anchor.cx, anchor.cz);
    ctx.state.cleansed.set(anchor.id, 456);
    ctx.events.emit('patch:applied', { patch: { kind: 'cleanse', well: anchor.id } });
    expect(shared.uWellCount.value).toBe(1);
    expect(shared.uWells.value[0]!.x).toBe(anchor.x);
    expect(shared.uWells.value[0]!.y).toBe(anchor.z);
  } finally {
    wells.dispose();
    material.dispose();
  }
});

it('does not block shader refresh or resurrect a record removed during a survey', () => {
  const { ctx, wells, material } = scene();
  for (const [id, time] of records()) ctx.state.cleansed.set(id, time);
  let clock = 0;
  vi.spyOn(performance, 'now').mockImplementation(() => ++clock);
  const height = vi.spyOn(ctx.wilderness, 'heightAt');
  try {
    wells.update(0);
    wells.update(0);
    expect(shared.uWellCount.value).toBe(0);
    expect(height).not.toHaveBeenCalled();
    ctx.state.cleansed.delete(anchor.id);
    for (let frame = 0; shared.uWellCount.value !== 3 && frame < 20000; frame++) wells.update(0);
    expect(shared.uWellCount.value).toBe(3);
    expect(shared.uWells.value.slice(0, 3).some((v) => v.x === anchor.x && v.y === anchor.z)).toBe(false);
  } finally {
    wells.dispose();
    material.dispose();
  }
});
