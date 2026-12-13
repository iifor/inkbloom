import { expect, it, vi } from 'vitest';
import { PathQueue } from '@/world/nav/path-queue';

it('shares one frame between detours and residents, never granting a second catch-up budget', () => {
  let time = 0;
  const now = vi.spyOn(performance, 'now').mockImplementation(() => time);
  try {
    const paths = new PathQueue();
    const order: string[] = [];
    function* detour() {
      for (let step = 0; step < 4; step++) {
        order.push('detour');
        time += 0.5;
        yield;
      }
      return null;
    }
    paths.add({}, detour());
    const routine = {
      urgent: false,
      advance(until: number) {
        order.push('routine');
        time = until;
        return true;
      },
    };
    paths.requestOutings(routine);
    paths.setFrameMode(true);
    paths.update();
    paths.updateOutings();
    paths.setFrameMode(false);
    paths.update();
    paths.updateOutings();
    expect(order).toEqual(['detour', 'detour', 'routine']);
    expect(time).toBe(1.5);
    paths.removeOutings(routine);
    paths.setFrameMode(true);
    paths.update();
    paths.updateOutings();
    expect(order.slice(3)).toEqual(['detour', 'detour']);
  } finally {
    now.mockRestore();
  }
});

it('rotates households, prioritizes alarms and still makes progress on ordinary routes', () => {
  let time = 0;
  const now = vi.spyOn(performance, 'now').mockImplementation(() => time);
  try {
    const paths = new PathQueue();
    const order: string[] = [];
    function add(name: string, urgent: boolean) {
      const population = {
        urgent,
        advance(until: number) {
          order.push(name);
          time = until;
          return urgent;
        },
      };
      paths.requestOutings(population);
      paths.requestOutings(population);
    }
    add('farm', false);
    add('town', true);
    add('hamlet', true);
    paths.setFrameMode(true);
    paths.updateOutings();
    expect(order).toEqual(['town', 'hamlet', 'farm']);
    expect(time).toBe(1.5);
    paths.setFrameMode(true);
    paths.updateOutings();
    expect(order.slice(3)).toEqual(['town', 'hamlet', 'town']);
    paths.clear();
    paths.setFrameMode(true);
    paths.updateOutings();
    expect(order).toHaveLength(6);
  } finally {
    now.mockRestore();
  }
});
