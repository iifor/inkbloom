import { expect, it } from 'vitest';
import { ActionFeedbackLog } from '@/shell/ai-feedback';

const initial = { position: [0, 0, 0], hp: 100, scene: '河谷', form: 'human' };

it('reports measured movement while inference overlaps, then one final receipt', () => {
  let time = 0;
  const log = new ActionFeedbackLog(() => time);
  log.begin({ id: 'move', action: 'forward', intent: '走到河边' }, initial);
  time = 1200;
  log.sample({ ...initial, position: [3, 0, 4] });
  expect(log.receipts[0]).toMatchObject({ status: 'running', meters: 5, elapsedMs: 1200 });
  time = 1600;
  log.sample({ ...initial, position: [6, 0, 8], hp: 90 }, 'interrupted', '受到伤害');
  log.sample(initial); // A late sample cannot revive a completed input.
  expect(log.receipts).toHaveLength(1);
  expect(log.receipts[0]).toMatchObject({ status: 'interrupted', hpDelta: -10, meters: 10 });
});

it('retains the terminal resource change if a running sample is acknowledged late', () => {
  const log = new ActionFeedbackLog(() => 1);
  log.begin({ id: 'harvest', action: 'interactWith' }, { ...initial, ink: 7, pigment: 2 });
  log.sample(initial);
  const sent = log.receipts;
  log.record('本地状态变更 refine');
  log.sample({ ...initial, ink: 0, pigment: 9 }, 'input_finished');
  log.acknowledge(sent);
  expect(log.receipts[0]?.events).toEqual(['颜料 2 → 9', '墨量 7 → 0', '本地状态变更 refine']);
  log.receipts[0]!.events!.pop();
  expect(log.receipts[0]?.events).toHaveLength(3);
  log.acknowledge(log.receipts);
  expect(log.receipts).toHaveLength(0);
});

it('keeps lack of displacement distinct from a proven obstacle or successful interaction', () => {
  let time = 0;
  const log = new ActionFeedbackLog(() => time);
  log.begin({ id: 'stuck', action: 'forward' }, initial);
  time = 1500;
  log.sample(initial);
  expect(log.receipts[0]!.reason).toContain('可能受阻');
  log.sample(initial, 'input_finished');
  log.begin({ id: 'talk', action: 'talk' }, initial);
  log.sample(initial, 'not_executed', '提示已变');
  expect(log.receipts[1]).toMatchObject({ status: 'not_executed', meters: 0 });
});

it('does not count a scene teleport as walked distance and clears old receipts', () => {
  const log = new ActionFeedbackLog(() => 0);
  log.begin({ id: 'portal', action: 'interact' }, initial);
  log.sample({ ...initial, position: [1000, 50, 300], scene: '村子', form: 'ink' }, 'interrupted');
  expect(log.receipts[0]).toMatchObject({ meters: 0, sceneChanged: true, formChanged: true });
  log.reset();
  log.sample(initial);
  expect(log.receipts).toEqual([]);
});

it('bounds each player independently and returns immutable copies of receipts', () => {
  const one = new ActionFeedbackLog(() => 0),
    two = new ActionFeedbackLog(() => 0);
  for (let i = 0; i < 12; i++) {
    one.begin({ id: String(i), action: 'wait' }, initial);
    one.sample(initial, 'input_finished');
  }
  expect(one.receipts).toHaveLength(8);
  expect(two.receipts).toEqual([]);
  one.receipts[0]!.status = 'running';
  expect(one.receipts[0]!.status).toBe('input_finished');
});
