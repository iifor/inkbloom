import { expect, it, vi } from 'vitest';
import { createWilderness } from '@/world/wilderness/generator';
import { herdsNear, herdsNearSteps } from '@/world/wilderness/wildlife';
import { WildDeer } from '@/systems/wilderness/deer';
import { headless } from './support/headless';
import { Group, MeshBasicMaterial } from 'three';

it('shares, cancels and resumes herd surveys without changing the deterministic result', () => {
  const world = createWilderness(4242);
  const abandoned = herdsNearSteps(world, 6000, 6000, 210);
  expect(abandoned.next().done).toBe(false);
  abandoned.return([]);
  const left = herdsNearSteps(world, 6000, 6000, 210);
  const right = herdsNearSteps(world, 6000, 6000, 210);
  let a = left.next(),
    b = right.next(),
    yields = 0;
  while (!a.done || !b.done) {
    if (!a.done) a = left.next();
    if (!b.done) b = right.next();
    if (++yields > 100000) throw new Error('survey did not settle');
  }
  expect(yields).toBeGreaterThan(1);
  expect(a.value).toEqual(b.value);
  expect(a.value).toEqual(herdsNear(createWilderness(4242), 6000, 6000, 210));
});

it('keeps cold herd discovery within cooperative steps and cancels on disposal', () => {
  const { ctx } = headless();
  const world = createWilderness(4242);
  Object.assign(ctx, { wilderness: world });
  ctx.player.position.set(6000, 25, 6000);
  const height = vi.spyOn(world, 'heightAt');
  let clock = 0;
  const now = vi.spyOn(performance, 'now').mockImplementation(() => ++clock);
  const group = new Group(),
    material = new MeshBasicMaterial();
  const deer = new WildDeer(ctx, group, material);
  try {
    deer.update(1 / 60);
    expect(height).not.toHaveBeenCalled();
    expect(group.children).toHaveLength(0);
  } finally {
    deer.dispose();
    material.dispose();
    height.mockRestore();
    now.mockRestore();
  }
});
