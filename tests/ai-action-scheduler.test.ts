import { expect, it } from 'vitest';
import { AiActionScheduler } from '@/shell/ai-action-scheduler';

it('waits for the cancelled action to release inputs before handing them over', async () => {
  const scheduler = new AiActionScheduler(),
    lifetime = new AbortController();
  const events: string[] = [];
  let clean!: () => void;
  const cleanup = new Promise<void>((resolve) => {
    clean = resolve;
  });
  const model = scheduler.run(lifetime.signal, async (signal) => {
    try {
      events.push('held');
      await new Promise<void>((_, reject) =>
        signal.addEventListener('abort', () => reject(signal.reason), { once: true }),
      );
    } finally {
      await cleanup;
      events.push('released');
    }
  });
  const rejected = expect(model).rejects.toMatchObject({ name: 'AbortError' });
  await Promise.resolve();
  const takeover = scheduler.interrupt().then(() => events.push('instinct'));
  await Promise.resolve();
  expect(events).toEqual(['held']);
  clean();
  await takeover;
  await rejected;
  expect(events).toEqual(['held', 'released', 'instinct']);
  expect(scheduler.revision).toBe(1);
});

it('does not start work after the AI lifetime ends', async () => {
  const life = new AbortController();
  life.abort();
  let called = false;
  await expect(
    new AiActionScheduler().run(life.signal, async () => {
      called = true;
    }),
  ).rejects.toBeDefined();
  expect(called).toBe(false);
});
