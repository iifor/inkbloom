import { afterEach, expect, it, vi } from 'vitest';
import { Loop } from '@/game/loop';

afterEach(() => { vi.useRealTimers(); vi.unstubAllGlobals(); });

it('keeps unobserved AI simulating without drawing, and resumes the same loop on view switch', async () => {
  vi.useFakeTimers();
  vi.stubGlobal('requestAnimationFrame', (fn: () => void) => setTimeout(fn, 17));
  vi.stubGlobal('cancelAnimationFrame', (id: number) => clearTimeout(id));
  const update = vi.fn(), draw = vi.fn(), error = vi.fn();
  const loop = new Loop([{ id: 'test', update }], () => {}, draw, error);
  loop.start();
  await vi.advanceTimersByTimeAsync(100);
  expect(draw).toHaveBeenCalled();
  loop.setSimulationOnly(true);
  const frames = draw.mock.calls.length, steps = loop.steps;
  await vi.advanceTimersByTimeAsync(1000);
  expect(loop.steps - steps).toBeGreaterThan(50);
  expect(draw).toHaveBeenCalledTimes(frames);
  const backgroundSteps = loop.steps;
  loop.setSimulationOnly(false);
  await vi.advanceTimersByTimeAsync(100);
  expect(loop.steps).toBeGreaterThan(backgroundSteps);
  expect(draw.mock.calls.length).toBeGreaterThan(frames);
  loop.stop();
  const stopped = loop.steps;
  await vi.advanceTimersByTimeAsync(1000);
  expect(loop.steps).toBe(stopped);
  expect(error).not.toHaveBeenCalled();
});
