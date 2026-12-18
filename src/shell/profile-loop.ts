import type { Loop } from '@/game/loop';
import type { InkRenderer } from '@/engine/render/renderer';

const round = (ms: number) => Math.round(ms * 100) / 100;

// Profile counters accumulate across simulation catch-up steps. Sample deltas
// for each presentation frame, allocating a breakdown only for the worst stalls.
function deltas(totals: ReadonlyMap<string, number> | undefined, last: Map<string, number>, keep: boolean) {
  const result: Record<string, number> | undefined = keep ? {} : undefined;
  if (totals) for (const [key, value] of totals) {
    if (result) {
      const ms = value - (last.get(key) ?? 0);
      if (ms >= 0.1) result[key] = round(ms);
    }
    last.set(key, value);
  }
  return result;
}

function distribution(samples: number[]) {
  samples.sort((a, b) => a - b);
  const percentile = (q: number) => Math.round((samples[Math.ceil(samples.length * q) - 1] ?? 0) * 100) / 100;
  return {
    count: samples.length, p95: percentile(0.95), p99: percentile(0.99), max: percentile(1),
    over33: samples.filter(ms => ms > 33).length, over50: samples.filter(ms => ms > 50).length,
  };
}

/** Profile at presentation cadence. Hidden panes use a paced 60 Hz simulation, not a
 * throughput loop that can fill the GPU command queue and manufacture long stalls. */
export async function profileLoop(loop: Loop, renderer: InkRenderer, seconds: number) {
  if (!Number.isFinite(seconds) || seconds <= 0) throw new Error('Profile duration must be positive');
  const ticking = await new Promise<boolean>((done) => {
    const frame = requestAnimationFrame(() => {
      clearTimeout(timeout);
      done(true);
    });
    const timeout = setTimeout(() => {
      cancelAnimationFrame(frame);
      done(false);
    }, 300);
  });
  const running = loop.isRunning;
  const manual = document.hidden || !ticking || !running;
  const cpu = new Map<string, number>();
  const gpu = new Map<string, number>();
  const initial = { ...renderer.frameStats };
  const initialDeferred = renderer.deferredGpuFrames ?? 0;
  let peakPending = 0;
  const initialSteps = loop.steps;
  const durations: number[] = [], intervals: number[] = [];
  const substeps = [0, 0, 0, 0];
  const previousCpu = new Map<string, number>(), previousPasses = new Map<string, number>();
  const stalls: {
    frame: number; atMs: number; loopMs: number; betweenLoopsMs: number; steps: number;
    submissionIntervalMs: number | null; deferredSinceLastSubmission: number;
    submitted: boolean; pendingGpuFrames: number; systemsMs: Record<string, number>; renderPassesMs: Record<string, number>;
  }[] = [];
  const severity = (s: typeof stalls[number]) => Math.max(s.loopMs, s.betweenLoopsMs, s.submissionIntervalMs ?? 0);
  let lastEnd: number | undefined;
  let lastSubmission: number | undefined;
  let lastDeferred = initialDeferred;
  let submitted = initial.frames;
  const onFrame = (at: number, duration: number, count: number) => {
    durations.push(duration);
    substeps[count] = (substeps[count] ?? 0) + 1;
    const end = at + duration;
    const gap = lastEnd === undefined ? 0 : Math.max(0, at - lastEnd);
    lastEnd = end;
    const drew = submitted !== renderer.frameStats.frames;
    const pendingGpuFrames = renderer.pendingGpuFrames ?? 0;
    peakPending = Math.max(peakPending, pendingGpuFrames);
    // A sequence of quick simulation-only ticks under GPU pressure can still
    // leave a long gap between pictures. Keep the first frame that gets through.
    const interval = drew && lastSubmission !== undefined ? end - lastSubmission : null;
    const deferred = renderer.deferredGpuFrames ?? 0;
    const score = Math.max(duration, gap, interval ?? 0);
    const keep = (duration >= 1000 / 60 || score >= 1000 / 30) &&
      (stalls.length < 8 || score > severity(stalls.at(-1)!));
    const systemsMs = deltas(cpu, previousCpu, keep);
    const renderPassesMs = deltas(renderer.submissionTimes, previousPasses, keep);
    if (systemsMs && renderPassesMs) {
      stalls.push({ frame: durations.length, atMs: round(at), loopMs: round(duration), betweenLoopsMs: round(gap),
        submissionIntervalMs: interval === null ? null : round(interval), deferredSinceLastSubmission: deferred - lastDeferred,
        steps: count, submitted: drew, pendingGpuFrames, systemsMs, renderPassesMs });
      stalls.sort((a, b) => severity(b) - severity(a));
      if (stalls.length > 8) stalls.pop();
    }
    if (!drew) return;
    submitted = renderer.frameStats.frames;
    if (interval !== null) intervals.push(interval);
    lastDeferred = deferred;
    lastSubmission = end;
  };
  if (manual) loop.stop();
  // The always-on stall recorder steps aside while an explicit profile runs.
  const recorder = { profile: loop.profile, onFrame: loop.onProfileFrame };
  loop.onProfileFrame = onFrame;
  loop.profile = cpu;
  renderer.passTimes = gpu;
  const start = performance.now();
  let last = start;
  let next = start + 1000 / 60;
  try {
    await new Promise<void>((done, reject) => {
      const count = (): void => {
        try {
          const now = performance.now();
          if (manual) {
            // Timers can fire early; never catch up by issuing several frames at once.
            if (now < next) {
              setTimeout(count, next - now);
              return;
            }
            loop.step(Math.min(0.05, (now - last) / 1000));
          }
          last = now;
          next = now + 1000 / 60;
          if (performance.now() - start >= seconds * 1000) done();
          else if (manual) setTimeout(count, Math.max(0, next - performance.now()));
          else requestAnimationFrame(count);
        } catch (error) {
          reject(error);
        }
      };
      if (manual) setTimeout(count, 1000 / 60);
      else requestAnimationFrame(count);
    });
  } finally {
    loop.onProfileFrame = recorder.onFrame;
    loop.profile = recorder.profile;
    renderer.passTimes = null;
    if (manual && running) loop.start();
  }
  return {
    timing: {
      loopMs: distribution(durations), submissionIntervalMs: distribution(intervals), substeps, stalls,
      gpuQueue: { peakPending, deferred: (renderer.deferredGpuFrames ?? 0) - initialDeferred },
    },
    cpu,
    gpu,
    frames: renderer.frameStats.frames - initial.frames,
    steps: loop.steps - initialSteps,
    calls: renderer.frameStats.calls - initial.calls,
    triangles: renderer.frameStats.triangles - initial.triangles,
    manual,
    elapsedMs: performance.now() - start,
  };
}
