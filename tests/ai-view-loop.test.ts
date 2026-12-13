import { afterEach, expect, it, vi } from 'vitest';
import { Loop } from '@/game/loop';

afterEach(() => { vi.useRealTimers(); vi.unstubAllGlobals(); });

it('opens one streaming budget across catch-up steps and resumes presentation after a switch', () => {
  vi.useFakeTimers();
  const before = vi.fn(), update = vi.fn(), interpolate = vi.fn(), hud = vi.fn();
  const loop = new Loop([
    { id: 'world', update, interpolate },
    { id: 'hud', presentationOnly: true, update: hud },
  ], before, vi.fn(), vi.fn());
  loop.setSimulationOnly(true);
  loop.step(0);
  before.mockClear();
  vi.advanceTimersByTime(51);
  loop.step();
  expect(before.mock.calls).toEqual([[true, true], [false, true], [false, true]]);
  expect(update).toHaveBeenCalledTimes(4);
  expect(hud).not.toHaveBeenCalled();
  expect(interpolate).not.toHaveBeenCalled();
  loop.setSimulationOnly(false);
  loop.step(1 / 60);
  expect(before).toHaveBeenLastCalledWith(true, false);
  expect(hud).toHaveBeenCalledOnce();
  expect(interpolate).toHaveBeenCalledWith(1);
});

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
