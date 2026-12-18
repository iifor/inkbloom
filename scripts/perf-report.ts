// Summarise stall recordings (src/shell/perf-recorder.ts) from artifacts/perf/*.jsonl.
//   npx vite-node scripts/perf-report.ts               the newest session
//   npx vite-node scripts/perf-report.ts -- all        every session together
//   npx vite-node scripts/perf-report.ts -- <file...>  the given sessions
//   npx vite-node scripts/perf-report.ts -- compare <before> <after>
//                                                      two scenario runs, phase by phase
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { resolve } from 'node:path';

type Rec = Record<string, any>;
const DIR = resolve(process.cwd(), 'artifacts/perf');
const severity = (s: Rec) => Math.max(s.loopMs, s.gapMs, s.submitMs ?? 0);
const fmt = (n: number) => (Math.round(n * 10) / 10).toFixed(1);
const pad = (s: string | number, n: number) => String(s).padEnd(n);
const lpad = (s: string | number, n: number) => String(s).padStart(n);
const GENERIC = /^(tick|step|runSubstep|renderFrame|render|draw|clock\.clock|\(anonymous\)) /;

function pickFiles(args: string[]): string[] {
  const all = (() => {
    try {
      return readdirSync(DIR).filter((f) => f.endsWith('.jsonl')).map((f) => resolve(DIR, f));
    } catch {
      return [];
    }
  })().sort((a, b) => statSync(a).mtimeMs - statSync(b).mtimeMs);
  if (args[0] === 'all') return all;
  if (args.length) return args.map((a) => resolve(a));
  return all.slice(-1);
}

const args = process.argv.slice(2).filter((a) => a !== '--');
const read = (f: string): Rec[] =>
  readFileSync(f, 'utf8')
    .split('\n')
    .filter(Boolean)
    .flatMap((line) => {
      try {
        return [JSON.parse(line) as Rec];
      } catch {
        return [];
      }
    });

if (args[0] === 'compare') {
  const [a, b] = args.slice(1).map((f) => resolve(f));
  if (!a || !b) throw new Error('compare needs two recordings');
  const phasesOf = (f: string) => new Map(read(f).filter((r) => r.type === 'phase').map((r) => [r.name as string, r]));
  const before = phasesOf(a), after = phasesOf(b);
  const arrow = (x: number | undefined, y: number | undefined, lowerIsBetter = true) => {
    if (x === undefined || y === undefined) return lpad(`${x ?? '-'} → ${y ?? '-'}`, 20);
    const change = x ? Math.round(((y - x) / x) * 100) : 0;
    const good = lowerIsBetter ? y < x : y > x;
    return lpad(`${x} → ${y} ${change ? `(${change > 0 ? '+' : ''}${change}%${good ? ' ✓' : ''})` : ''}`, 30);
  };
  console.log(`before ${a}\nafter  ${b}\n`);
  console.log(`  ${pad('phase', 15)}${lpad('fps', 30)}${lpad('loop p95 ms', 30)}${lpad('worst stall ms', 30)}${lpad('stall ms / min', 30)}`);
  for (const name of new Set([...before.keys(), ...after.keys()])) {
    const x = before.get(name), y = after.get(name);
    console.log(`  ${pad(name, 15)}${arrow(x?.fps, y?.fps, false)}${arrow(x?.loopMs.p95, y?.loopMs.p95)}${arrow(x?.worstMs, y?.worstMs)}${arrow(x?.stallMsPerMin, y?.stallMsPerMin)}`);
  }
  process.exit(0);
}

const files = pickFiles(args);
if (!files.length) {
  console.log(`No recordings in ${DIR}. Play the dev build (npm run dev) for a while first.`);
  process.exit(0);
}
const records: Rec[] = files.flatMap(read);
const of = (type: string) => records.filter((r) => r.type === type);

for (const s of of('session')) console.log(`session ${s.session}  ${s.startedAt}\n  ${s.gpu}  dpr ${s.dpr}  ${s.viewport?.join('x')}  seed ${s.seed}  terrain v${s.terrainVersion}  self-profiling ${s.selfProfiling}`);
for (const b of of('build')) console.log(`  build ${b.commit}${b.dirty ? ' (+local changes)' : ''}`);

const boot = of('boot')[0];
if (boot) {
  console.log(`\n== Loading: ${boot.longFrames} long frames, ${fmt(boot.totalMs)} ms total; worst:`);
  for (const f of boot.worst.slice(0, 8))
    console.log(`  ${lpad(fmt(f.ms), 7)} ms  ${f.scripts.slice(0, 2).map((s: Rec) => `${s.fn || s.invoker} ${s.src} (${fmt(s.ms)})`).join(' | ') || '(no script attribution)'}`);
}

const windows = of('window');
if (windows.length) {
  console.log('\n== Timeline (10 s windows; * = an explicit profile() took the loop)');
  const short: Record<string, string> = { monsters: 'mons', 'town residents': 'town', 'wild people': 'wppl', 'wild animals': 'wani', deer: 'deer', travellers: 'trav' };
  console.log(`  ${pad('t(s)', 6)}${pad('scene', 18)}${lpad('fps', 5)}${lpad('p95', 6)}${lpad('max', 6)}${lpad('stall', 6)}${lpad('draws', 6)}${lpad('ktri', 6)}${lpad('gpu', 6)}${lpad('MB/s', 6)}${lpad('gc', 4)}${lpad('shdr', 5)}${lpad('dl kB', 7)}  ${Object.values(short).map((k) => lpad(k, 5)).join('')}  top systems (ms/frame)`);
  for (const w of windows) {
    const top = Object.entries(w.systemsMs as Record<string, number>).slice(0, 3).map(([k, v]) => `${k} ${v}`).join(', ');
    const counts = Object.keys(short).map((k) => lpad(w.counters?.[k] ?? '-', 5)).join('');
    console.log(`  ${pad(Math.round(w.t / 1000), 6)}${pad(String(w.scene).slice(0, 17), 18)}${lpad(w.interrupted ? '*' : Math.round(w.fps), 5)}${lpad(fmt(w.loopMs.p95), 6)}${lpad(Math.round(w.loopMs.max), 6)}${lpad(w.stalls, 6)}${lpad(w.calls, 6)}${lpad(Math.round(w.triangles / 1000), 6)}${lpad(w.gpuMsPerFrame ? fmt(w.gpuMsPerFrame.totalMs) : '-', 6)}${lpad(w.gc ? fmt(w.gc.allocatedMBps) : '-', 6)}${lpad(w.gc?.collections ?? '-', 4)}${lpad(w.shadersCompiled ?? '-', 5)}${lpad(w.downloads?.kB ?? '-', 7)}  ${counts}  ${top}`);
  }
  const coarse = windows.filter((w) => w.gc && w.gc.heapUpdates < 0.05).length;
  if (coarse > windows.length / 2)
    console.log('  (this browser reports the heap coarsely, so garbage collections are not visible: start Chrome with --enable-precise-memory-info)');
}

const phases = of('phase');
if (phases.length) {
  const end = of('scenario').find((r) => r.stage === 'end');
  console.log(`\n== Scenario phases${end?.skipped?.length ? ` (skipped: ${end.skipped.join(', ')})` : ''}`);
  console.log(`  ${pad('phase', 15)}${lpad('s', 5)}${lpad('fps', 6)}${lpad('p50', 6)}${lpad('p95', 6)}${lpad('max', 7)}${lpad('stalls', 7)}${lpad('worst', 7)}${lpad('lost ms/min', 12)}  active`);
  for (const p of phases) {
    const busy = Object.entries(p.counters ?? {}).filter(([, v]) => (v as number) > 0).map(([k, v]) => `${k} ${v}`).join(', ');
    console.log(`  ${pad(p.name, 15)}${lpad(Math.round(p.seconds), 5)}${lpad(Math.round(p.fps), 6)}${lpad(fmt(p.loopMs.p50), 6)}${lpad(fmt(p.loopMs.p95), 6)}${lpad(Math.round(p.loopMs.max), 7)}${lpad(p.stalls, 7)}${lpad(Math.round(p.worstMs), 7)}${lpad(Math.round(p.stallMsPerMin), 12)}  ${busy}`);
  }
}

/** One line for what a stall spent its time on. */
function cause(s: Rec): string {
  const top = (o: Rec | undefined) => Object.entries(o ?? {}).sort((a, b) => (b[1] as number) - (a[1] as number))[0]?.[0];
  if (s.gapMs >= 50 && s.gapMs >= s.loopMs) {
    // Only a long animation frame shows main-thread work between frames; without one, or
    // when its scripts explain little of the gap, nothing ran: the page waited.
    if (s.between?.top && s.between.scriptMs >= 0.4 * s.gapMs) return `between frames: ${s.between.top}`;
    if (s.heapFreedMB >= 1) return 'between frames: garbage collection (heap dropped ≥ 1 MB)';
    return 'between frames: main thread idle (waiting on GPU or display)';
  }
  if (s.loopMs >= 34) {
    const system = top(s.systems) ?? '?';
    if (s.programsAdded > 0 || s.newPrograms?.length) return `shader compile in ${system}`;
    const explained = Object.values(s.systems ?? {}).reduce((a: number, v) => a + (v as number), 0);
    if (s.heapFreedMB >= 1 && explained < 0.5 * s.loopMs) return 'garbage collection inside the loop (heap dropped ≥ 1 MB)';
    if (system === '(draw)') return `draw: ${top(s.passes) ?? '?'}`;
    return `system: ${system}`;
  }
  return s.submitted ? 'slow presentation (GPU)' : 'GPU queue full (frame skipped)';
}

const stalls = of('stall');
console.log(`\n== Stalls: ${stalls.length}${windows.length ? ` in ${Math.round(windows.reduce((a, w) => a + w.seconds, 0))} s` : ''}`);
if (stalls.length) {
  const groups = new Map<string, Rec[]>();
  for (const s of stalls) {
    const k = cause(s);
    groups.set(k, [...(groups.get(k) ?? []), s]);
  }
  console.log(`  ${lpad('count', 5)}${lpad('worst', 8)}${lpad('median', 8)}  cause  [examples: t(s) scene]`);
  for (const [k, list] of [...groups].sort((a, b) => b[1].reduce((x, s) => x + severity(s), 0) - a[1].reduce((x, s) => x + severity(s), 0))) {
    const ms = list.map(severity).sort((a, b) => a - b);
    const ex = [...list].sort((a, b) => severity(b) - severity(a)).slice(0, 2).map((s) => `${Math.round(s.t / 1000)} ${s.phase ?? s.scene}`).join('; ');
    console.log(`  ${lpad(list.length, 5)}${lpad(Math.round(ms.at(-1)!), 8)}${lpad(Math.round(ms[ms.length >> 1]!), 8)}  ${k}  [${ex}]`);
  }

  const self = new Map<string, number>();
  const inclusive = new Map<string, number>();
  let sampled = 0;
  for (const s of stalls) {
    if (!s.samples) continue;
    sampled += s.samples.count;
    for (const [n, c] of s.samples.self) self.set(n, (self.get(n) ?? 0) + c);
    for (const [n, c] of s.samples.stack) if (!GENERIC.test(n)) inclusive.set(n, (inclusive.get(n) ?? 0) + c);
  }
  if (sampled) {
    console.log(`\n== Functions on the stack during stalls (${sampled} samples at 10 ms)`);
    console.log('  self (where the time is spent):');
    for (const [n, c] of [...self].sort((a, b) => b[1] - a[1]).slice(0, 15)) console.log(`  ${lpad(c, 6)}  ${n}`);
    console.log('  inclusive (what called it):');
    for (const [n, c] of [...inclusive].sort((a, b) => b[1] - a[1]).slice(0, 25)) console.log(`  ${lpad(c, 6)}  ${n}`);
  }

  const programs = new Map<string, number>();
  for (const s of stalls) for (const p of s.newPrograms ?? []) programs.set(p, (programs.get(p) ?? 0) + 1);
  if (programs.size) {
    console.log('\n== Shaders compiled during stalls (candidates for warm-up)');
    for (const [p, c] of [...programs].sort((a, b) => b[1] - a[1]).slice(0, 25)) console.log(`  ${lpad(c, 4)}  ${p}`);
  }
  const downloads = new Map<string, { n: number; kB: number }>();
  for (const s of stalls) for (const r of s.resources ?? []) {
    const d = downloads.get(r.name) ?? { n: 0, kB: r.kB };
    d.n++;
    downloads.set(r.name, d);
  }
  if (downloads.size) {
    console.log('\n== Downloads finishing just before stalls (their parsing or upload may be the stall)');
    for (const [n, d] of [...downloads].sort((a, b) => b[1].n - a[1].n || b[1].kB - a[1].kB).slice(0, 15)) console.log(`  ${lpad(d.n, 4)}×  ${lpad(d.kB, 6)} kB  ${n}`);
  }

  console.log('\n== Worst 10');
  for (const s of [...stalls].sort((a, b) => severity(b) - severity(a)).slice(0, 10)) {
    const sys = Object.entries(s.systems).slice(0, 4).map(([k, v]) => `${k} ${v}`).join(', ');
    const passes = Object.entries(s.passes).slice(0, 3).map(([k, v]) => `${k} ${v}`).join(', ');
    console.log(`  t=${Math.round(s.t / 1000)}s ${s.scene} loop ${s.loopMs} gap ${s.gapMs} submit ${s.submitMs ?? '-'}  → ${cause(s)}`);
    if (sys) console.log(`      systems: ${sys}`);
    if (passes) console.log(`      passes: ${passes}`);
    if (s.newPrograms?.length) console.log(`      shaders: ${s.newPrograms.slice(0, 3).join('; ')}`);
    if (s.resources?.length) console.log(`      downloads: ${s.resources.slice(0, 3).map((r: Rec) => `${r.name} ${r.kB} kB`).join(', ')}`);
    if (s.heapFreedMB >= 1) console.log(`      heap freed: ${s.heapFreedMB} MB`);
    const busy = Object.entries(s.counters ?? {}).filter(([, v]) => (v as number) > 0).map(([k, v]) => `${k} ${v}`).join(', ');
    if (busy) console.log(`      active: ${busy}`);
    if (s.events.length) console.log(`      events: ${[...new Set(s.events.map((e: [number, string]) => e[1]))].join(', ')}`);
    const fn = s.samples?.stack.filter(([n]: [string]) => !GENERIC.test(n)).slice(0, 4).map(([n, c]: [string, number]) => `${n} ×${c}`).join(' < ');
    if (fn) console.log(`      stack: ${fn}`);
  }
}

const marks = of('mark');
if (marks.length) {
  console.log(`\n== F8 marks: ${marks.length}`);
  for (const m of marks) console.log(`  t=${Math.round(m.t / 1000)}s ${m.scene} fps ${m.fps ?? '-'}  stalls in the 5 s before: ${m.recentStalls.length}  (${m.note})`);
}
