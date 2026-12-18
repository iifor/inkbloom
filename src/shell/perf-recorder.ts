// Always-on stall recorder for development builds. It watches every frame at almost no
// cost and keeps a detailed record only of the frames that hitch: which systems and render
// passes took the time, what ran on the main thread between frames (Long Animation Frames),
// which functions were on the stack (JS Self-Profiling, when the page allows it), and what
// the game was doing (scene, events, how many characters were on screen). Records go to the
// dev server, which appends them to artifacts/perf/<session>.jsonl; `npx vite-node
// scripts/perf-report.ts` summarises them. Press F8 in game to mark a moment that felt bad.
import type * as THREE from 'three';
import type { OpenWorld } from '@/modes/open-world';
import { readPerfCounters } from '@/game/perf-counters';
import { modelLoading } from '@/engine/render/model-loading';
import { modelResources } from '@/engine/render/resource-stream';

/** A frame counts as a stall past these (ms): the loop itself, the time between two loops
 * (main-thread work outside the loop), or the time between two pictures sent to the GPU. */
const STALL = { loop: 34, gap: 50, submit: 50 } as const;
const ROTATE_MS = 5000;
const WINDOW_ROTATIONS = 2;
const MAX_STALLS_PER_WINDOW = 40;
const MAX_QUEUED = 2000;
const SINK = '/__perf';

const round = (ms: number) => Math.round(ms * 10) / 10;

// The JS Self-Profiling API is not in TypeScript's DOM types.
interface ProfilerTrace {
  resources: string[];
  frames: { name: string; resourceId?: number; line?: number; column?: number }[];
  stacks: { frameId: number; parentId?: number }[];
  samples: { timestamp: number; stackId?: number }[];
}
interface SelfProfiler {
  stop(): Promise<ProfilerTrace>;
}
type ProfilerCtor = new (options: { sampleInterval: number; maxBufferSize: number }) => SelfProfiler;

interface LoafScript {
  startTime: number;
  duration: number;
  invoker: string;
  invokerType: string;
  sourceURL: string;
  sourceFunctionName: string;
  sourceCharPosition: number;
  forcedStyleAndLayoutDuration: number;
}
interface LoafEntry extends PerformanceEntry {
  blockingDuration: number;
  renderStart: number;
  styleAndLayoutStart: number;
  scripts: LoafScript[];
}

interface Stall {
  type: 'stall';
  t: number;
  /** performance.now() of the frame's start and end; dropped before writing. */
  start: number;
  end: number;
  loopMs: number;
  gapMs: number;
  submitMs: number | null;
  steps: number;
  submitted: boolean;
  pendingGpuFrames: number;
  systems: Record<string, number>;
  passes: Record<string, number>;
  programsAdded: number;
  geometriesDelta: number;
  texturesDelta: number;
  calls: number;
  triangles: number;
  scene: string;
  pos: [number, number, number];
  flying: boolean;
  paused: boolean;
  events: [number, string][];
  loaf?: { ms: number; blockingMs: number; renderMs: number; scripts: { ms: number; invoker: string; fn: string; src: string; layoutMs: number }[] }[];
  samples?: { count: number; self: [string, number][]; stack: [string, number][] };
  /** JS heap freed since the previous frame (MB): a large drop is a garbage collection. */
  heapFreedMB: number;
  heapMB: number;
  /** Shader programs compiled in this frame; named once the recorder finds their material. */
  newPrograms?: string[];
  resources?: { name: string; kB: number; ms: number; type: string }[];
  counters: Record<string, number>;
  /** Main-thread scripts that ran between the two frames (not the game loop itself). When
   * they explain little of the gap, the main thread was idle: waiting on the GPU or display. */
  between?: { scriptMs: number; top: string | null };
  phase?: string;
}

const shortSource = (url: string) => {
  if (!url) return '';
  try {
    const u = new URL(url, location.href);
    return u.pathname.replace(/^\/(src\/)?/, '').replace(/^node_modules\/\.vite\/deps\//, 'deps/');
  } catch {
    return url;
  }
};

export class PerfRecorder {
  readonly session: string;
  private readonly t0 = performance.now();
  private readonly cpu = new Map<string, number>();
  private readonly queue: object[] = [];
  private readonly pending: Stall[] = [];
  private readonly recent: Stall[] = [];
  private readonly loaf: LoafEntry[] = [];
  private readonly eventTypes: string[] = new Array(64).fill('');
  private readonly eventTimes = new Float64Array(64);
  private eventHead = 0;
  private readonly windowEvents = new Map<string, number>();
  private profiler: SelfProfiler | null = null;
  private profilerStart = 0;
  private readonly profilerCtor: ProfilerCtor | null;
  private timer: ReturnType<typeof setInterval> | undefined;
  private rotations = 0;
  private sinkFailures = 0;
  private lastEnd: number | undefined;
  private lastSteps: number | undefined;
  /** The current window lost frames to an explicit profile(): its rates are not comparable. */
  private interrupted = false;
  private lastSubmission: number | undefined;
  private submitted: number;
  private programs = 0;
  private geometries = 0;
  private textures = 0;
  private hiddenAt = -Infinity;
  private lastScan = -Infinity;
  private entities: Record<string, number> | null = null;
  /** GPU timer queries run for one second of each window (they cost a little themselves). */
  private readonly gpu = new Map<string, number>();
  private gpuUntil = 0;
  private gpuSample: { frames: number; totalMs: number; passesMs: Record<string, number> } | null = null;
  // the current window
  private readonly loopMs = new Float32Array(4096);
  private readonly submitMs = new Float32Array(4096);
  private frames = 0;
  private submits = 0;
  private intervals = 0;
  private drawn = 0;
  private skipped = 0;
  private stallCount = 0;
  private windowStart = performance.now();
  private readonly windowCpu = new Map<string, number>();
  private readonly windowPasses = new Map<string, number>();
  private calls = 0;
  private triangles = 0;
  private readonly releases: (() => void)[] = [];
  /** Chrome's heap size; each read is a fresh snapshot (undefined elsewhere). */
  private readonly hasHeap = !!(performance as { memory?: unknown }).memory;
  private heapNow(): number {
    return (performance as { memory?: { usedJSHeapSize: number } }).memory?.usedJSHeapSize ?? 0;
  }
  private heap = 0;
  private heapChanges = 0;
  private allocatedMB = 0;
  private freedMB = 0;
  private collections = 0;
  private readonly knownPrograms = new WeakSet<object>();
  private readonly programsOf = new Map<Stall, object[]>();
  private compiled = 0;
  private readonly resources: PerformanceResourceTiming[] = [];
  private resourceCount = 0;
  private resourceKB = 0;
  private resolution = 0;
  private resolutionChanges = 0;
  /** A named stretch of a scripted run (see perf-scenario.ts). */
  private phaseName: string | null = null;
  private phaseStart = 0;
  private phaseLoop: number[] = [];
  private phaseFrames = 0;
  private phaseSubmits = 0;
  private phaseStalls = 0;
  private phaseWorst = 0;
  private phaseStallMs = 0;

  constructor(private readonly game: OpenWorld) {
    const now = new Date();
    const pad = (n: number) => String(n).padStart(2, '0');
    this.session = `${now.getFullYear()}${pad(now.getMonth() + 1)}${pad(now.getDate())}-${pad(now.getHours())}${pad(now.getMinutes())}${pad(now.getSeconds())}-${Math.random().toString(36).slice(2, 6)}`;
    this.submitted = game.ctx.renderer.frameStats.frames;
    const ctor = (globalThis as { Profiler?: ProfilerCtor }).Profiler;
    this.profilerCtor = ctor ?? null;
  }

  start(): void {
    const { game } = this;
    const { ctx } = game;
    const info = ctx.renderer.renderer.info;
    this.programs = info.programs?.length ?? 0;
    this.geometries = info.memory.geometries;
    this.textures = info.memory.textures;
    for (const program of info.programs ?? []) this.knownPrograms.add(program);
    this.heap = this.heapNow();
    this.resolution = ctx.renderer.resolutionScale;
    this.queue.push(this.header());
    game.loop.profile = this.cpu;
    game.loop.onProfileFrame = (at, duration, steps) => this.frame(at, duration, steps);
    ctx.renderer.trackSubmission = true;
    ctx.events.tap = (type) => {
      const i = this.eventHead++ & 63;
      this.eventTypes[i] = type;
      this.eventTimes[i] = performance.now();
      this.windowEvents.set(type, (this.windowEvents.get(type) ?? 0) + 1);
    };
    this.observeLongFrames();
    this.observeResources();
    this.startProfiler();
    const visibility = () => {
      this.hiddenAt = performance.now();
    };
    document.addEventListener('visibilitychange', visibility);
    const key = (e: KeyboardEvent) => {
      if (e.code === 'F8' && !e.repeat) this.mark('F8');
    };
    window.addEventListener('keydown', key, true);
    const leave = () => this.flush(true);
    window.addEventListener('pagehide', leave);
    this.releases.push(
      () => document.removeEventListener('visibilitychange', visibility),
      () => window.removeEventListener('keydown', key, true),
      () => window.removeEventListener('pagehide', leave),
    );
    this.timer = setInterval(() => void this.rotate(), ROTATE_MS);
  }

  stop(): void {
    const { game } = this;
    clearInterval(this.timer);
    if (game.loop.onProfileFrame && game.loop.profile === this.cpu) {
      game.loop.onProfileFrame = undefined;
      game.loop.profile = null;
    }
    game.ctx.renderer.trackSubmission = false;
    game.ctx.events.tap = undefined;
    for (const release of this.releases) release();
    this.releases.length = 0;
    void this.profiler?.stop();
    this.profiler = null;
    this.flush(true);
  }

  /** A moment the player says felt bad, with the stalls of the last few seconds. */
  mark(note = 'mark'): void {
    const now = performance.now();
    this.queue.push({
      type: 'mark',
      t: round(now - this.t0),
      note,
      ...this.where(),
      recentStalls: this.recent.filter((s) => now - s.end < 5000).map((s) => s.t),
      fps: this.frames ? round((this.submits * 1000) / Math.max(1, now - this.windowStart)) : null,
    });
    this.game.ctx.events.emit('toast', { text: `已记录卡顿标记（${note}）`, seconds: 2 });
  }

  /** Start a named stretch of a scripted run, closing the previous one (null: just close). */
  phase(name: string | null): void {
    const now = performance.now();
    if (this.phaseName && this.phaseFrames) {
      const loop = this.phaseLoop.sort((a, b) => a - b);
      const q = (p: number) => round(loop[Math.max(0, Math.ceil(loop.length * p) - 1)] ?? 0);
      const seconds = (now - this.phaseStart) / 1000;
      this.queue.push({
        type: 'phase',
        t: round(this.phaseStart - this.t0),
        name: this.phaseName,
        seconds: round(seconds),
        ...this.where(),
        fps: round(this.phaseSubmits / seconds),
        loopMs: { p50: q(0.5), p95: q(0.95), max: q(1) },
        stalls: this.phaseStalls,
        worstMs: round(this.phaseWorst),
        /** Time lost to stalls beyond a 60 Hz frame, per minute: one number to compare runs. */
        stallMsPerMin: round((this.phaseStallMs / seconds) * 60),
        counters: this.counters(),
      });
    }
    this.phaseName = name;
    this.phaseStart = now;
    this.phaseLoop = [];
    this.phaseFrames = this.phaseSubmits = this.phaseStalls = this.phaseWorst = this.phaseStallMs = 0;
  }

  /** A record written as is (the scenario's summary). */
  record(entry: object): void {
    this.queue.push(entry);
    this.flush(false);
  }

  /** What has been recorded in this page so far (the newest stalls first). */
  status() {
    return {
      session: this.session,
      file: `artifacts/perf/${this.session}.jsonl`,
      profiler: !!this.profiler,
      longAnimationFrames: PerformanceObserver.supportedEntryTypes?.includes('long-animation-frame') ?? false,
      sinkFailures: this.sinkFailures,
      queued: this.queue.length,
      recent: this.recent.slice(-10).reverse().map(({ start: _s, end: _e, ...s }) => s),
    };
  }

  private header() {
    const { ctx } = this.game;
    const gl = ctx.renderer.renderer.getContext();
    const debug = gl.getExtension('WEBGL_debug_renderer_info');
    return {
      type: 'session',
      session: this.session,
      startedAt: new Date().toISOString(),
      url: location.pathname + location.search,
      userAgent: navigator.userAgent,
      cores: navigator.hardwareConcurrency,
      deviceMemory: (navigator as { deviceMemory?: number }).deviceMemory,
      dpr: devicePixelRatio,
      viewport: [innerWidth, innerHeight],
      gpu: debug ? gl.getParameter(debug.UNMASKED_RENDERER_WEBGL) : gl.getParameter(gl.RENDERER),
      seed: ctx.state.seed,
      terrainVersion: ctx.state.terrainVersion,
      selfProfiling: !!this.profilerCtor,
      thresholds: STALL,
    };
  }

  private where() {
    const { ctx, loop } = this.game;
    const p = ctx.player.position;
    return {
      scene: `${ctx.scenes.active.ref.kind}:${ctx.scenes.active.name}`,
      pos: [Math.round(p.x), Math.round(p.y), Math.round(p.z)] as [number, number, number],
      flying: ctx.player.flying,
      paused: loop.isPaused,
    };
  }

  private frame(at: number, duration: number, steps: number): void {
    const { renderer } = this.game.ctx;
    const end = at + duration;
    // Frames this recorder did not see (an explicit profile() had the loop): start afresh.
    const missed = this.lastSteps !== undefined && this.game.loop.steps - steps !== this.lastSteps;
    this.lastSteps = this.game.loop.steps;
    if (missed) {
      this.interrupted = true;
      this.lastEnd = this.lastSubmission = undefined;
      this.submitted = renderer.frameStats.frames;
    }
    const gap = this.lastEnd === undefined ? 0 : Math.max(0, at - this.lastEnd);
    this.lastEnd = end;
    // A realm draws itself every frame, outside the renderer's frame count.
    const drew = this.submitted !== renderer.frameStats.frames || !!this.game.ctx.dungeons?.inside;
    const interval = drew && this.lastSubmission !== undefined ? end - this.lastSubmission : null;
    if (drew) {
      this.submitted = renderer.frameStats.frames;
      this.lastSubmission = end;
    }
    const info = renderer.renderer.info;
    const programs = info.programs?.length ?? 0;
    let fresh: object[] | null = null;
    if (programs !== this.programs)
      for (const program of info.programs ?? [])
        if (!this.knownPrograms.has(program)) {
          this.knownPrograms.add(program);
          (fresh ??= []).push(program);
        }
    if (fresh) this.compiled += fresh.length;
    const heap = this.heapNow();
    const heapDelta = (heap - this.heap) / 1048576;
    if (heap !== this.heap) this.heapChanges++;
    this.heap = heap;
    if (heapDelta > 0) this.allocatedMB += heapDelta;
    else if (heapDelta < 0) {
      this.freedMB -= heapDelta;
      if (heapDelta <= -1) this.collections++;
    }
    const resolution = renderer.resolutionScale;
    if (resolution !== this.resolution) {
      this.resolutionChanges++;
      this.note(`resolution ${Math.round(this.resolution * 100)}%→${Math.round(resolution * 100)}%`);
      this.resolution = resolution;
    }
    // A hidden page stops animation frames: the gap after it is not a stall.
    const resumed = at - this.hiddenAt < 1000 || document.hidden;
    const stall = !resumed && (duration >= STALL.loop || gap >= STALL.gap || (interval ?? 0) >= STALL.submit);

    const i = this.frames & 4095;
    this.loopMs[i] = duration;
    this.frames++;
    if (drew) {
      if (interval !== null) this.submitMs[this.intervals++ & 4095] = interval;
      this.submits++;
      // A realm's own drawing does not reset the renderer's counts: count only ours.
      if (!this.game.ctx.dungeons?.inside) {
        this.drawn++;
        this.calls += info.render.calls;
        this.triangles += info.render.triangles;
      }
    } else this.skipped++;
    for (const [k, v] of this.cpu) this.windowCpu.set(k, (this.windowCpu.get(k) ?? 0) + v);
    for (const [k, v] of renderer.submissionTimes) this.windowPasses.set(k, (this.windowPasses.get(k) ?? 0) + v);

    if (this.phaseName) {
      this.phaseLoop.push(duration);
      this.phaseFrames++;
      if (drew) this.phaseSubmits++;
      if (stall) {
        const severity = Math.max(duration, gap, interval ?? 0);
        this.phaseStalls++;
        this.phaseWorst = Math.max(this.phaseWorst, severity);
        this.phaseStallMs += severity - 1000 / 60;
      }
    }
    if (stall) {
      this.stallCount++;
      if (this.stallCount <= MAX_STALLS_PER_WINDOW) {
        const record: Stall = {
          type: 'stall',
          t: round(at - this.t0),
          start: at - gap,
          end,
          loopMs: round(duration),
          gapMs: round(gap),
          submitMs: interval === null ? null : round(interval),
          steps,
          submitted: drew,
          pendingGpuFrames: renderer.pendingGpuFrames,
          systems: this.top(this.cpu, 0.5),
          passes: this.top(renderer.submissionTimes, 0.5),
          programsAdded: programs - this.programs,
          geometriesDelta: info.memory.geometries - this.geometries,
          texturesDelta: info.memory.textures - this.textures,
          calls: info.render.calls,
          triangles: info.render.triangles,
          ...this.where(),
          events: this.eventsSince(at - gap - 500),
          heapFreedMB: round(Math.max(0, -heapDelta)),
          heapMB: Math.round(heap / 1048576),
          counters: this.counters(),
          phase: this.phaseName ?? undefined,
        };
        if (fresh) this.programsOf.set(record, fresh);
        this.pending.push(record);
        this.recent.push(record);
        if (this.recent.length > 50) this.recent.shift();
        if (performance.now() - this.lastScan > 3000) this.scanEntities();
      }
    }
    if (this.gpuUntil && at > this.gpuUntil) this.finishGpuSample();
    this.programs = programs;
    this.geometries = info.memory.geometries;
    this.textures = info.memory.textures;
    this.cpu.clear();
    renderer.clearSubmissionTimes();
  }

  /** Something the recorder itself noticed, kept with the game's events. */
  private note(text: string): void {
    const i = this.eventHead++ & 63;
    this.eventTypes[i] = text;
    this.eventTimes[i] = performance.now();
  }

  private counters(): Record<string, number> {
    return { ...readPerfCounters(), 'models loading': modelLoading.pending, 'downloads queued': modelResources.backlog };
  }

  private observeResources(): void {
    if (!PerformanceObserver.supportedEntryTypes?.includes('resource')) return;
    const observer = new PerformanceObserver((list) => {
      for (const entry of list.getEntries() as PerformanceResourceTiming[]) {
        if (entry.name.includes('/__perf')) continue;
        this.resources.push(entry);
        this.resourceCount++;
        this.resourceKB += (entry.transferSize || entry.encodedBodySize || 0) / 1024;
      }
      const cutoff = performance.now() - 30000;
      while (this.resources.length && this.resources[0]!.responseEnd < cutoff) this.resources.shift();
    });
    observer.observe({ type: 'resource' });
    this.releases.push(() => observer.disconnect());
  }

  /** Downloads that finished just before or during a stall (their parsing and upload follow). */
  private resourcesNear(stall: Stall) {
    const near = this.resources.filter((r) => r.responseEnd >= stall.start - 2000 && r.responseEnd <= stall.end);
    if (!near.length) return undefined;
    return near
      .sort((a, b) => (b.transferSize || b.encodedBodySize) - (a.transferSize || a.encodedBodySize))
      .slice(0, 5)
      .map((r) => ({
        name: shortSource(r.name),
        kB: Math.round((r.transferSize || r.encodedBodySize || 0) / 1024),
        ms: round(r.duration),
        type: r.initiatorType,
      }));
  }

  /** Which materials the programs compiled during stalls belong to. */
  private namePrograms(stalls: Stall[]): void {
    const wanted = new Map<object, string>();
    for (const stall of stalls) for (const program of this.programsOf.get(stall) ?? []) wanted.set(program, '');
    if (!wanted.size) return;
    const { renderer, scene } = this.game.ctx.renderer;
    const label = (o: THREE.Object3D) => {
      const names: string[] = [];
      for (let p: THREE.Object3D | null = o; p && names.length < 2; p = p.parent) if (p.name) names.push(p.name);
      return names.join(' < ') || o.type;
    };
    scene.traverse((o) => {
      const mesh = o as THREE.Mesh;
      if (!mesh.material) return;
      for (const material of Array.isArray(mesh.material) ? mesh.material : [mesh.material]) {
        const props = renderer.properties.get(material) as { currentProgram?: object; programs?: Map<string, object> };
        const programs = props.programs ? [...props.programs.values()] : props.currentProgram ? [props.currentProgram] : [];
        for (const program of programs)
          if (wanted.get(program) === '') wanted.set(program, `${material.type}${material.name ? ` "${material.name}"` : ''} on ${label(o)}`);
      }
    });
    for (const stall of stalls) {
      const programs = this.programsOf.get(stall);
      if (!programs) continue;
      this.programsOf.delete(stall);
      stall.newPrograms = programs.map((p) => {
        const named = wanted.get(p);
        if (named) return named;
        const { name, cacheKey } = p as { name?: string; cacheKey?: string };
        return `${name || '(not in scene: shadow, post or unloaded)'} [${(cacheKey ?? '').slice(0, 48)}]`;
      });
    }
  }

  private startGpuSample(): void {
    const { renderer } = this.game.ctx;
    if (renderer.passTimes) return; // an explicit profile is running
    this.gpu.clear();
    renderer.passTimes = this.gpu;
    this.gpuUntil = performance.now() + 1000;
  }

  private finishGpuSample(): void {
    const { renderer } = this.game.ctx;
    this.gpuUntil = 0;
    if (renderer.passTimes !== this.gpu) return;
    const frames = renderer.gpuFrames;
    renderer.passTimes = null;
    if (!frames) return;
    let total = 0;
    const passes = new Map<string, number>();
    for (const [k, v] of this.gpu) {
      total += v / frames;
      passes.set(k, v / frames);
    }
    this.gpuSample = { frames, totalMs: round(total), passesMs: this.top(passes, 0.2) };
  }

  private top(map: ReadonlyMap<string, number>, min: number): Record<string, number> {
    const out: Record<string, number> = {};
    for (const [k, v] of [...map].sort((a, b) => b[1] - a[1])) if (v >= min) out[k] = round(v);
    return out;
  }

  private eventsSince(since: number): [number, string][] {
    const out: [number, string][] = [];
    for (let n = 0; n < 64; n++) {
      const i = (this.eventHead - 1 - n) & 63;
      const t = this.eventTimes[i]!;
      if (!this.eventTypes[i] || t < since) break;
      out.push([round(t - this.t0), this.eventTypes[i]!]);
    }
    return out.reverse();
  }

  /** Characters and other objects on screen, counted when the page is idle. */
  private scanEntities(): void {
    this.lastScan = performance.now();
    const scene = this.game.ctx.renderer.scene;
    const run = () => {
      const t = performance.now();
      const skeletons = new Set<THREE.Skeleton>();
      let objects = 0, meshes = 0, skinned = 0, instanced = 0, instances = 0, lights = 0, points = 0;
      scene.traverseVisible((o) => {
        objects++;
        const m = o as THREE.Mesh & { isSkinnedMesh?: boolean; isInstancedMesh?: boolean; isLight?: boolean; isPoints?: boolean; count?: number; skeleton?: THREE.Skeleton };
        if (m.isSkinnedMesh) {
          skinned++;
          if (m.skeleton) skeletons.add(m.skeleton);
        } else if (m.isInstancedMesh) {
          instanced++;
          instances += m.count ?? 0;
        } else if (m.isMesh) meshes++;
        else if (m.isLight) lights++;
        else if (m.isPoints) points++;
      });
      this.entities = { objects, meshes, skinnedMeshes: skinned, skeletons: skeletons.size, instancedMeshes: instanced, instances, lights, points, scanMs: round(performance.now() - t) };
    };
    if ('requestIdleCallback' in window) requestIdleCallback(run, { timeout: 2000 });
    else setTimeout(run, 0);
  }

  private observeLongFrames(): void {
    const types = PerformanceObserver.supportedEntryTypes ?? [];
    const type = types.includes('long-animation-frame') ? 'long-animation-frame' : types.includes('longtask') ? 'longtask' : null;
    if (!type) return;
    const observer = new PerformanceObserver((list) => {
      for (const entry of list.getEntries()) this.loaf.push(entry as LoafEntry);
      const cutoff = performance.now() - 30000;
      while (this.loaf.length && this.loaf[0]!.startTime + this.loaf[0]!.duration < cutoff) this.loaf.shift();
    });
    // Buffered: long frames from loading the game, before this recorder started.
    observer.observe({ type, buffered: true });
    this.releases.push(() => observer.disconnect());
    queueMicrotask(() => {
      const boot = (performance.getEntriesByType(type) as LoafEntry[]).filter((e) => e.startTime < this.t0);
      if (!boot.length) return;
      this.queue.push({
        type: 'boot',
        t: 0,
        longFrames: boot.length,
        totalMs: round(boot.reduce((a, e) => a + e.duration, 0)),
        worst: [...boot].sort((a, b) => b.duration - a.duration).slice(0, 15).map((e) => this.describeLoaf(e)),
      });
    });
  }

  private describeLoaf(e: LoafEntry) {
    return {
      at: round(e.startTime),
      ms: round(e.duration),
      blockingMs: round(e.blockingDuration ?? 0),
      renderMs: e.renderStart ? round(e.startTime + e.duration - e.renderStart) : 0,
      scripts: (e.scripts ?? [])
        .filter((s) => s.duration >= 3)
        .sort((a, b) => b.duration - a.duration)
        .slice(0, 6)
        .map((s) => ({
          ms: round(s.duration),
          invoker: s.invoker,
          fn: s.sourceFunctionName,
          src: `${shortSource(s.sourceURL)}${s.sourceCharPosition >= 0 ? `@${s.sourceCharPosition}` : ''}`,
          layoutMs: round(s.forcedStyleAndLayoutDuration),
        })),
    };
  }

  private startProfiler(): void {
    if (!this.profilerCtor) return;
    try {
      this.profiler = new this.profilerCtor({ sampleInterval: 10, maxBufferSize: 2000 });
      this.profilerStart = performance.now();
    } catch {
      // The page was served without `Document-Policy: js-profiling`.
      this.profiler = null;
    }
  }

  /** Close the profiler segment, attach what it saw to the stalls in it, write them out. */
  private async rotate(): Promise<void> {
    const until = performance.now();
    const profiler = this.profiler;
    this.profiler = null;
    this.startProfiler();
    const ready = this.pending.filter((s) => s.end < until - 300);
    if (ready.length) this.pending.splice(0, ready.length);
    let trace: ProfilerTrace | null = null;
    if (profiler) {
      try {
        trace = await profiler.stop();
      } catch {
        trace = null;
      }
    }
    this.namePrograms(ready);
    for (const stall of ready) {
      stall.resources = this.resourcesNear(stall);
      const loaf = this.loaf.filter((e) => e.startTime < stall.end && e.startTime + e.duration > stall.start);
      if (loaf.length) stall.loaf = loaf.slice(0, 4).map((e) => this.describeLoaf(e));
      if (stall.gapMs >= STALL.gap && loaf.length) {
        let scriptMs = 0;
        let top: LoafScript | null = null;
        for (const e of loaf)
          for (const script of e.scripts ?? []) {
            if (shortSource(script.sourceURL).endsWith('game/loop.ts')) continue;
            const ms = Math.min(stall.end, script.startTime + script.duration) - Math.max(stall.start, script.startTime);
            if (ms <= 0) continue;
            scriptMs += ms;
            if (!top || script.duration > top.duration) top = script;
          }
        stall.between = {
          scriptMs: round(scriptMs),
          top: top ? `${top.sourceFunctionName || top.invoker} ${shortSource(top.sourceURL)}` : null,
        };
      }
      if (trace) stall.samples = this.samplesIn(trace, stall.start, stall.end);
      const { start: _s, end: _e, ...out } = stall;
      this.queue.push(out);
    }
    if (++this.rotations % WINDOW_ROTATIONS === 0) this.closeWindow();
    this.flush(false);
  }

  private samplesIn(trace: ProfilerTrace, from: number, to: number) {
    const self = new Map<string, number>();
    const stack = new Map<string, number>();
    let count = 0;
    const label = (frameId: number) => {
      const f = trace.frames[frameId]!;
      const src = f.resourceId !== undefined ? shortSource(trace.resources[f.resourceId] ?? '') : '';
      return `${f.name || '(anonymous)'}${src ? ` ${src}:${f.line ?? 0}` : ''}`;
    };
    for (const sample of trace.samples) {
      if (sample.timestamp < from || sample.timestamp > to) continue;
      count++;
      if (sample.stackId === undefined) {
        self.set('(idle or native)', (self.get('(idle or native)') ?? 0) + 1);
        continue;
      }
      const seen = new Set<string>();
      let id: number | undefined = sample.stackId;
      let first = true;
      while (id !== undefined) {
        const node: { frameId: number; parentId?: number } = trace.stacks[id]!;
        const name = label(node.frameId);
        if (first) self.set(name, (self.get(name) ?? 0) + 1);
        first = false;
        if (!seen.has(name)) {
          seen.add(name);
          stack.set(name, (stack.get(name) ?? 0) + 1);
        }
        id = node.parentId;
      }
    }
    if (!count) return undefined;
    const best = (m: Map<string, number>, n: number) => [...m].sort((a, b) => b[1] - a[1]).slice(0, n);
    return { count, self: best(self, 8), stack: best(stack, 20) };
  }

  private closeWindow(): void {
    const { ctx } = this.game;
    const now = performance.now();
    const seconds = (now - this.windowStart) / 1000;
    const pick = (values: Float32Array, n: number) => {
      const list = Array.from(values.subarray(0, Math.min(n, 4096))).sort((a, b) => a - b);
      const q = (p: number) => round(list[Math.max(0, Math.ceil(list.length * p) - 1)] ?? 0);
      return { p50: q(0.5), p95: q(0.95), max: q(1) };
    };
    const per = (m: Map<string, number>, n: number, keep: number) =>
      Object.fromEntries([...m].sort((a, b) => b[1] - a[1]).slice(0, keep).map(([k, v]) => [k, Math.round((v / Math.max(1, n)) * 100) / 100]));
    if (this.frames) {
      const loop = pick(this.loopMs, this.frames);
      this.queue.push({
        type: 'window',
        t: round(this.windowStart - this.t0),
        seconds: round(seconds),
        ...this.where(),
        frames: this.frames,
        interrupted: this.interrupted || undefined,
        fps: round(this.submits / seconds),
        loopMs: loop,
        submitMs: pick(this.submitMs, this.intervals),
        notSubmitted: this.skipped,
        stalls: this.stallCount,
        systemsMs: per(this.windowCpu, this.frames, 10),
        passesMs: per(this.windowPasses, this.frames, 8),
        calls: Math.round(this.calls / Math.max(1, this.drawn)),
        triangles: Math.round(this.triangles / Math.max(1, this.drawn)),
        resolution: round(ctx.renderer.resolutionScale * 100) / 100,
        entities: this.entities,
        gpuMsPerFrame: this.gpuSample,
        heapMB: this.hasHeap ? Math.round(this.heapNow() / 1048576) : undefined,
        // heapUpdates near 0: the browser reports a coarse heap, so GC cannot be seen.
        gc: this.hasHeap ? { allocatedMBps: round(this.allocatedMB / seconds), freedMB: round(this.freedMB), collections: this.collections, heapUpdates: round(this.heapChanges / Math.max(1, this.frames)) } : undefined,
        shadersCompiled: this.compiled,
        downloads: { count: this.resourceCount, kB: Math.round(this.resourceKB) },
        resolutionChanges: this.resolutionChanges,
        counters: this.counters(),
        events: Object.fromEntries([...this.windowEvents].sort((a, b) => b[1] - a[1]).slice(0, 12)),
      });
    }
    this.frames = this.submits = this.intervals = this.drawn = this.skipped = this.stallCount = this.calls = this.triangles = 0;
    this.windowCpu.clear();
    this.windowPasses.clear();
    this.windowEvents.clear();
    this.windowStart = now;
    this.interrupted = false;
    this.heapChanges = this.allocatedMB = this.freedMB = this.collections = this.compiled = 0;
    this.resourceCount = this.resourceKB = this.resolutionChanges = 0;
    this.gpuSample = null;
    this.scanEntities();
    this.startGpuSample();
  }

  private flush(leaving: boolean): void {
    if (!this.queue.length || this.sinkFailures >= 3) {
      if (this.queue.length > MAX_QUEUED) this.queue.splice(0, this.queue.length - MAX_QUEUED);
      return;
    }
    const records = this.queue.splice(0);
    const body = JSON.stringify({ session: this.session, records });
    if (leaving && navigator.sendBeacon) {
      navigator.sendBeacon(SINK, new Blob([body], { type: 'application/json' }));
      return;
    }
    fetch(SINK, { method: 'POST', headers: { 'content-type': 'application/json' }, body, keepalive: body.length < 60000 })
      .then((r) => {
        if (!r.ok) throw new Error(String(r.status));
        this.sinkFailures = 0;
      })
      .catch(() => {
        this.sinkFailures++;
        this.queue.unshift(...records);
        if (this.queue.length > MAX_QUEUED) this.queue.splice(0, this.queue.length - MAX_QUEUED);
      });
  }
}
