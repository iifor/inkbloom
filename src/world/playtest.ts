// The playtest log: what happened while someone played, kept in the browser so the numbers in
// content/tuning.ts can be tuned from real play instead of guesses. Nothing leaves the browser
// unless the player exports the report from the pause menu. Pure data and formatting; the
// recording system is systems/playtest/playtest-system.ts.

export const PLAYTEST_VERSION = 2;
/** Oldest entries are dropped beyond these, so the log stays a few hundred KB at most. */
export const MAX_EVENTS = 1500;
export const MAX_SAMPLES = 720;

/** Ink moved by one kind of change. */
export interface Flow {
  ink: number;
  count: number;
}

export interface CityLog {
  name: string;
  /** Play clock when first entered. */
  firstEntered: number;
  /** Play seconds spent inside. */
  seconds: number;
  /** Seconds from first entry to the first observed takeover by each faction. */
  firstClaim: Partial<Record<'villager' | 'ink', number>>;
}

export interface Sample {
  /** Play clock. */
  t: number;
  level: number;
  ink: number;
  scene: string;
}

export type EventKind = 'session' | 'death' | 'level' | 'city' | 'unlock';

export interface LogEvent {
  t: number;
  kind: EventKind;
  text: string;
}

export interface PlaytestLog {
  version: typeof PLAYTEST_VERSION;
  world: string;
  /** Real date the log was started (ISO). */
  created: string;
  sessions: number;
  wildSeconds: number;
  cities: Record<string, CityLog>;
  gain: Record<string, Flow>;
  spend: Record<string, Flow>;
  /** Refused changes grouped by reason. */
  rejections: Record<string, number>;
  combat: {
    shots: number;
    hits: number;
    kills: number;
    dealt: number;
    taken: number;
    absorbed: number;
    deaths: number;
  };
  samples: Sample[];
  events: LogEvent[];
}

export function newLog(world: string, now: Date): PlaytestLog {
  return {
    version: PLAYTEST_VERSION,
    world,
    created: now.toISOString(),
    sessions: 0,
    wildSeconds: 0,
    cities: {},
    gain: {},
    spend: {},
    rejections: {},
    combat: { shots: 0, hits: 0, kills: 0, dealt: 0, taken: 0, absorbed: 0, deaths: 0 },
    samples: [],
    events: [],
  };
}

/** Read a stored log; anything unreadable, older or for another world starts a fresh one. */
export function parseLog(text: string | null, world: string, now: Date): PlaytestLog {
  if (!text) return newLog(world, now);
  try {
    const j = JSON.parse(text) as Partial<PlaytestLog>;
    if (j.version !== PLAYTEST_VERSION || j.world !== world) return newLog(world, now);
    // fill anything a hand-edited or truncated log lost
    return { ...newLog(world, now), ...j } as PlaytestLog;
  } catch {
    return newLog(world, now);
  }
}

/** Book the ink change under the action that caused it. */
export function addFlow(log: PlaytestLog, kind: string, delta: number): void {
  if (!delta) return;
  const book = delta > 0 ? log.gain : log.spend;
  const flow = (book[kind] ??= { ink: 0, count: 0 });
  flow.ink += Math.abs(delta);
  flow.count++;
}

export function addEvent(log: PlaytestLog, e: LogEvent): void {
  log.events.push(e);
  if (log.events.length > MAX_EVENTS) log.events.splice(0, log.events.length - MAX_EVENTS);
}

export function addSample(log: PlaytestLog, s: Sample): void {
  log.samples.push(s);
  // keep the whole history at half the resolution rather than losing the start
  if (log.samples.length > MAX_SAMPLES) log.samples = log.samples.filter((_, i) => i % 2 === 0);
}

export function noteClaim(city: CityLog, faction: 'villager' | 'ink', t: number): void {
  city.firstClaim[faction] ??= Math.round(t - city.firstEntered);
}

const KIND_NAMES: Record<string, string> = {
  defeatAltarGuard: '击败祭坛守卫',
  restoreAltar: '修复祭坛',
  captureVillage: '占领村庄',
  defeat: '打败据点墨怪',
  hunt: '打败野外墨怪',
  death: '倒下掉墨',
  recover: '捡回掉落',
  discover: '发现遗迹',
  mark: '放墨迹标记',
  unmark: '收回标记',
  complete: '领取村庄奖励',
  spend: '消耗',
  grant: '奖励',
};

/** Minutes:seconds. */
export function clock(s: number): string {
  const m = Math.floor(s / 60);
  const r = Math.floor(s % 60);
  return `${m}:${String(r).padStart(2, '0')}`;
}

/** The report as Markdown, for the player to send back. The raw log goes in a JSON block. */
export function report(log: PlaytestLog, playClock: number): string {
  const L: string[] = [];
  const c = log.combat;
  const citySeconds = Object.values(log.cities).reduce((a, x) => a + x.seconds, 0);
  L.push(`# 试玩报告：${log.world}`, '');
  L.push(
    `开始于 ${log.created.slice(0, 16).replace('T', ' ')}，共 ${log.sessions} 次打开。这个世界的游戏时间 ${clock(playClock)}，其中有记录的 ${clock(citySeconds + log.wildSeconds)}。`,
    '',
  );
  L.push('## 概要', '');
  L.push('| 项目 | 数值 |', '|---|---|');
  L.push(`| 村庄 / 野外 | ${clock(citySeconds)} / ${clock(log.wildSeconds)} |`);
  L.push(`| 开枪 / 命中 / 击杀 | ${c.shots} / ${c.hits} / ${c.kills} |`);
  L.push(
    `| 造成伤害 / 受到伤害 / 护盾吸收 | ${Math.round(c.dealt)} / ${Math.round(c.taken)} / ${Math.round(c.absorbed)} |`,
  );
  L.push(`| 倒下 | ${c.deaths} |`);
  L.push('');

  for (const [id, city] of Object.entries(log.cities)) {
    L.push(`## ${city.name}（${id}）`, '');
    L.push(`停留时间 ${clock(city.seconds)}。`, '');
    const { villager, ink } = city.firstClaim;
    if (villager !== undefined) L.push(`- 首次进村后 ${clock(villager)}，明澜夺回祭坛。`);
    if (ink !== undefined) L.push(`- 首次进村后 ${clock(ink)}，玄墨占领村庄。`);
    if (villager !== undefined || ink !== undefined) L.push('');
  }

  L.push('## 墨收支', '');
  L.push('| 来源 | 得到 | 次数 |', '|---|---|---|');
  for (const [k, f] of Object.entries(log.gain).sort((a, b) => b[1].ink - a[1].ink))
    L.push(`| ${KIND_NAMES[k] ?? k} | 墨 ${f.ink} | ${f.count} |`);
  L.push('', '| 去处 | 花掉 | 次数 |', '|---|---|---|');
  for (const [k, f] of Object.entries(log.spend).sort((a, b) => b[1].ink - a[1].ink))
    L.push(`| ${KIND_NAMES[k] ?? k} | 墨 ${f.ink} | ${f.count} |`);
  L.push('');

  const rej = Object.entries(log.rejections).sort((a, b) => b[1] - a[1]);
  if (rej.length) {
    L.push('## 被拒绝的操作（卡住的地方）', '', '| 原因 | 次数 |', '|---|---|');
    for (const [r, n] of rej) L.push(`| ${r} | ${n} |`);
    L.push('');
  }

  if (log.samples.length) {
    L.push('## 资源曲线（每 5 分钟）', '', '| 时间 | 等级 | 墨 | 在哪 |', '|---|---|---|---|');
    let next = 0;
    for (const s of log.samples) {
      if (s.t < next) continue;
      next = s.t + 300;
      L.push(`| ${clock(s.t)} | ${s.level} | ${s.ink} | ${s.scene} |`);
    }
    L.push('');
  }

  if (log.events.length) {
    L.push('## 经过', '');
    for (const e of log.events) L.push(`- ${clock(e.t)} ${e.text}`);
    L.push('');
  }

  L.push('## 原始数据', '', '```json', JSON.stringify(log), '```', '');
  return L.join('\n');
}
