import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import type { InkRenderer } from '@/engine/render/renderer';
import { Loop } from '@/game/loop';
import { profileLoop } from '@/shell/profile-loop';

beforeEach(() => {
  vi.useFakeTimers();
  vi.stubGlobal('document', { hidden: true });
  vi.stubGlobal(
    'requestAnimationFrame',
    vi.fn(() => 1),
  );
  vi.stubGlobal('cancelAnimationFrame', vi.fn());
  vi.spyOn(performance, 'now').mockImplementation(() => Date.now());
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

function setup(draw: () => unknown = vi.fn()) {
  const updates: number[] = [];
  const renderer = {
    passTimes: null,
    frameStats: { frames: 7, calls: 21, triangles: 700 },
  };
  const loop = new Loop(
    [{ id: 'test', update: (dt) => updates.push(dt) }],
    () => {},
    () => {
      if (draw() === false) return;
      renderer.frameStats.frames++;
      renderer.frameStats.calls += 3;
      renderer.frameStats.triangles += 100;
    },
    vi.fn(),
  );
  return { loop, updates, renderer: renderer as unknown as InkRenderer };
}

it('paces hidden simulation near 60 Hz, cancels the RAF probe, and leaves a stopped loop stopped', async () => {
  const s = setup();
  const result = profileLoop(s.loop, s.renderer, 1);
  await vi.runAllTimersAsync();
  const stats = await result;
  expect(stats.manual).toBe(true);
  expect(stats.frames).toBeGreaterThanOrEqual(58);
  expect(stats.frames).toBeLessThanOrEqual(60);
  expect(s.updates.every((dt) => dt >= 1 / 60 && dt <= 0.018)).toBe(true);
  expect(stats.calls).toBe(stats.frames * 3);
  expect(stats.steps).toBe(stats.frames);
  expect(stats.elapsedMs).toBeGreaterThanOrEqual(1000);
  expect(cancelAnimationFrame).toHaveBeenCalledWith(1);
  expect(s.loop.isRunning).toBe(false);
  expect(s.loop.profile).toBeNull();
  expect(s.renderer.passTimes).toBeNull();
});

it('counts only submitted output while every simulation update continues under GPU pressure', async () => {
  let tick = 0;
  let deferred = 5;
  const s = setup(() => {
    if (++tick % 3 === 0) return true;
    deferred++;
    return false;
  });
  Object.defineProperty(s.renderer, 'deferredGpuFrames', { get: () => deferred });
  const result = profileLoop(s.loop, s.renderer, 1);
  await vi.runAllTimersAsync();
  const stats = await result;
  expect(stats.steps).toBe(s.updates.length);
  expect(stats.steps).toBeGreaterThanOrEqual(58);
  expect(stats.frames).toBe(Math.floor(stats.steps / 3));
  expect(stats.timing.loopMs.count).toBe(stats.steps);
  expect(stats.timing.substeps[1]).toBe(stats.steps);
  expect(stats.timing.submissionIntervalMs.count).toBe(stats.frames - 1);
  expect(stats.timing.submissionIntervalMs.over33).toBe(stats.frames - 1);
  expect(stats.timing.gpuQueue.deferred).toBe(stats.steps - stats.frames);
  expect(stats.timing.stalls[0]).toMatchObject({ submitted: true, loopMs: 0, deferredSinceLastSubmission: 2 });
  expect(stats.timing.stalls[0]!.submissionIntervalMs).toBeGreaterThan(33);
  expect(s.loop.onProfileFrame).toBeUndefined();
  expect(stats.calls).toBe(stats.frames * 3);
  expect(stats.triangles).toBe(stats.frames * 100);
});

it('reports zero output without stale draw counts when no frame can be submitted', async () => {
  const s = setup(() => false);
  const result = profileLoop(s.loop, s.renderer, 0.1);
  await vi.runAllTimersAsync();
  const stats = await result;
  expect(stats.frames).toBe(0);
  expect(stats.calls).toBe(0);
  expect(stats.triangles).toBe(0);
  expect(stats.steps).toBeGreaterThan(0);
});

it('does not burst extra frames after an expensive draw', async () => {
  const starts: number[] = [];
  const s = setup(
    vi.fn(() => {
      starts.push(performance.now());
      if (starts.length === 2) vi.setSystemTime(Date.now() + 80);
    }),
  );
  const result = profileLoop(s.loop, s.renderer, 0.3);
  await vi.runAllTimersAsync();
  await result;
  expect(starts.slice(1).every((t, i) => t - starts[i]! >= 1000 / 60)).toBe(true);
  expect(s.updates.every((dt) => dt <= 0.05)).toBe(true);
});

it('restores an active loop and releases profiling state when drawing throws', async () => {
  const s = setup(
    vi.fn(() => {
      throw new Error('draw failed');
    }),
  );
  s.loop.start();
  const result = profileLoop(s.loop, s.renderer, 1);
  const rejected = expect(result).rejects.toThrow('draw failed');
  await vi.runAllTimersAsync();
  await rejected;
  expect(s.loop.isRunning).toBe(true);
  expect(s.loop.profile).toBeNull();
  expect(s.renderer.passTimes).toBeNull();
  s.loop.stop();
});

it('observes a visible running loop without stepping it a second time', async () => {
  vi.stubGlobal('document', { hidden: false });
  vi.stubGlobal('requestAnimationFrame', (cb: FrameRequestCallback) =>
    setTimeout(() => cb(performance.now()), 17),
  );
  vi.stubGlobal('cancelAnimationFrame', clearTimeout);
  const s = setup();
  s.loop.start();
  const step = vi.spyOn(s.loop, 'step');
  const result = profileLoop(s.loop, s.renderer, 0.1);
  await vi.advanceTimersByTimeAsync(150);
  const stats = await result;
  expect(stats.manual).toBe(false);
  expect(step.mock.calls.every((args) => args.length === 0)).toBe(true);
  expect(s.loop.isRunning).toBe(true);
  s.loop.stop();
});

it('distinguishes a slow draw from a gap between callbacks and keeps only the worst frames', async () => {
  vi.stubGlobal('document', { hidden: false });
  vi.stubGlobal('requestAnimationFrame', (cb: FrameRequestCallback) => setTimeout(() => cb(performance.now()), 17));
  vi.stubGlobal('cancelAnimationFrame', clearTimeout);
  const s = setup();
  const passes = new Map<string, number>();
    Object.assign(s.renderer, { submissionTimes: passes, pendingGpuFrames: 1, deferredGpuFrames: 12 });
  s.loop.start();
  const promise = profileLoop(s.loop, s.renderer, 1);
  await vi.advanceTimersByTimeAsync(18);
  const start = performance.now();
  for (let i = 0; i < 12; i++) {
    const ms = i === 3 ? 446 : 21;
    s.loop.profile!.set('(draw)', (s.loop.profile!.get('(draw)') ?? 0) + ms);
    passes.set('shadows', (passes.get('shadows') ?? 0) + ms - 1);
      Object.assign(s.renderer, { pendingGpuFrames: i === 3 ? 4 : 1, deferredGpuFrames: i > 3 ? 13 : 12 });
    s.renderer.frameStats.frames++;
    s.loop.onProfileFrame!(start + i * 25 + (i > 3 ? 425 : 0) + (i > 6 ? 700 : 0), ms, 1);
  }
  await vi.advanceTimersByTimeAsync(1100);
  const { timing } = await promise;
  s.loop.stop();
  expect(timing.stalls).toHaveLength(8);
    expect(timing.gpuQueue).toEqual({ peakPending: 4, deferred: 1 });
  expect(timing.stalls[0]).toMatchObject({ betweenLoopsMs: 704, loopMs: 21 });
  expect(timing.stalls[1]).toMatchObject({
      loopMs: 446, pendingGpuFrames: 4, systemsMs: { '(draw)': 446 }, renderPassesMs: { shadows: 445 },
  });
});
