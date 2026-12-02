import { afterEach, expect, it, vi } from 'vitest';
import { AiWalking } from '@/shell/ai-walking';

afterEach(() => vi.useRealTimers());

it('holds forward through a two-second decision and renews it without a key-up', () => {
  vi.useFakeTimers();
  const input = { setHeld: vi.fn() };
  const walk = new AiWalking(input);
  walk.start('forward', 800, () => true);
  vi.advanceTimersByTime(2200);
  walk.start('forward', 800, () => true);
  expect(input.setHeld.mock.calls).toEqual([['forward', true]]);
  walk.start('left', 500, () => true);
  walk.stop();
  expect(input.setHeld.mock.calls.slice(1)).toEqual([
    ['forward', false],
    ['left', true],
    ['left', false],
  ]);
});

it('stops on a changed scene or target, and bounds movement during slow inference', () => {
  vi.useFakeTimers();
  const walk = new AiWalking({ setHeld: vi.fn() });
  let safe = true;
  walk.start('forward', 500, () => safe);
  safe = false;
  vi.advanceTimersByTime(80);
  expect(walk.active).toBe(false);
  expect(walk.interrupted).toBe(true);
  walk.start('forward', 500, () => true);
  vi.advanceTimersByTime(3600);
  expect(walk.active).toBe(false);
  expect(walk.interrupted).toBe(false);
});
