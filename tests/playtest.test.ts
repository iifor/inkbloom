import { describe, expect, it } from 'vitest';
import {
  MAX_EVENTS,
  MAX_SAMPLES,
  addEvent,
  addFlow,
  addSample,
  clock,
  newLog,
  noteClaim,
  parseLog,
  report,
  type CityLog,
} from '@/world/playtest';

const NOW = new Date('2026-11-02T10:00:00Z');
const city = (): CityLog => ({ name: '橘石城', firstEntered: 100, seconds: 0, firstClaim: {} });

describe('playtest log', () => {
  it('books gains and spending separately under the change that caused them', () => {
    const log = newLog('w', NOW);
    addFlow(log, 'defeat', 10);
    addFlow(log, 'defeat', 10);
    addFlow(log, 'death', -10);
    expect(log.gain.defeat).toEqual({ ink: 20, count: 2 });
    expect(log.spend.death).toEqual({ ink: 10, count: 1 });
    addFlow(log, 'assign', 0);
    expect(log.gain.assign).toBeUndefined();
    expect(log.spend.assign).toBeUndefined();
  });

  it('times the first change of control for each faction from entry', () => {
    const c = city();
    noteClaim(c, 'ink', 130);
    noteClaim(c, 'villager', 400);
    noteClaim(c, 'ink', 500);
    expect(c.firstClaim).toEqual({ ink: 30, villager: 300 });
  });

  it('keeps the newest events and the whole sample history at lower resolution', () => {
    const log = newLog('w', NOW);
    for (let i = 0; i < MAX_EVENTS + 10; i++) addEvent(log, { t: i, kind: 'level', text: String(i) });
    expect(log.events).toHaveLength(MAX_EVENTS);
    expect(log.events[0]!.t).toBe(10);
    for (let i = 0; i <= MAX_SAMPLES; i++)
      addSample(log, { t: i * 60, level: 1, ink: 0, scene: '野外' });
    expect(log.samples.length).toBeLessThanOrEqual(MAX_SAMPLES);
    expect(log.samples[0]!.t).toBe(0);
  });

  it('starts fresh for another world, another version or a broken file', () => {
    const log = newLog('w', NOW);
    log.sessions = 3;
    const text = JSON.stringify(log);
    expect(parseLog(text, 'w', NOW).sessions).toBe(3);
    expect(parseLog(text, 'other', NOW).sessions).toBe(0);
    expect(parseLog('{"version":1,"world":"w"}', 'w', NOW).sessions).toBe(0);
    expect(parseLog('{not json', 'w', NOW).sessions).toBe(0);
    expect(parseLog(null, 'w', NOW).world).toBe('w');
  });

  it('writes a readable report with the raw log attached', () => {
    const log = newLog('w', NOW);
    log.sessions = 1;
    log.cities.c1 = city();
    noteClaim(log.cities.c1, 'villager', 400);
    noteClaim(log.cities.c1, 'ink', 460);
    addFlow(log, 'defeat', 30);
    log.rejections['墨不足（需要 N，剩 N）'] = 4;
    addEvent(log, { t: 90, kind: 'death', text: '在野外倒下，掉了 12 墨' });
    const md = report(log, 3725);
    expect(md).toContain('# 试玩报告：w');
    expect(md).toContain('游戏时间 62:05，其中有记录的 0:00');
    expect(md).toContain('首次进村后 5:00，明澜夺回祭坛');
    expect(md).toContain('首次进村后 6:00，玄墨占领村庄');
    expect(md).toContain('| 打败据点墨怪 | 墨 30 | 1 |');
    expect(md).toContain('墨不足（需要 N，剩 N） | 4');
    expect(md).toContain('- 1:30 在野外倒下，掉了 12 墨');
    const raw = md.slice(md.indexOf('```json') + 7, md.lastIndexOf('```'));
    expect(JSON.parse(raw).world).toBe('w');
  });

  it('formats play time as minutes and seconds', () => {
    expect(clock(0)).toBe('0:00');
    expect(clock(61.9)).toBe('1:01');
    expect(clock(3600)).toBe('60:00');
  });
});
