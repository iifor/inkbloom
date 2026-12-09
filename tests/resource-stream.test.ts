import { expect, it, vi } from 'vitest';
import { ResourceStream } from '@/engine/render/resource-stream';

const flush = async () => { for (let i = 0; i < 10; i++) await Promise.resolve(); };

it('gives approaching assets priority and starts only one background download', async () => {
  const fetch = vi.fn(async () => new ArrayBuffer(4));
  const stream = new ResourceStream(fetch);
  stream.prefetch('later'); stream.prefetch('near', 100);
  stream.tick(false);
  expect(fetch).not.toHaveBeenCalled();
  stream.tick(true); stream.tick(true);
  expect(fetch.mock.calls).toEqual([['near']]);
  await flush();
  await stream.demand('near');
  expect(fetch).toHaveBeenCalledTimes(1);
});

it('shares an in-flight speculative download with a required model', async () => {
  let finish!: (bytes: ArrayBuffer) => void;
  const fetch = vi.fn(() => new Promise<ArrayBuffer>(resolve => { finish = resolve; }));
  const stream = new ResourceStream(fetch);
  stream.prefetch('model'); stream.tick(true);
  const required = stream.demand('model');
  finish(new ArrayBuffer(8));
  await required; await flush();
  stream.prefetch('model'); stream.tick(true);
  expect(fetch).toHaveBeenCalledTimes(1);
});

it('required requests bypass the queue and pause speculative starts', async () => {
  let finish!: (bytes: ArrayBuffer) => void;
  const fetch = vi.fn(() => new Promise<ArrayBuffer>(resolve => { finish = resolve; }));
  const stream = new ResourceStream(fetch);
  stream.prefetch('optional'); stream.prefetch('required');
  const required = stream.demand('required');
  stream.tick(true);
  expect(fetch.mock.calls).toEqual([['required']]);
  finish(new ArrayBuffer(1)); await required;
});

it('evicts speculative bytes to stay within the memory budget', async () => {
  const fetch = vi.fn(async () => new ArrayBuffer(4));
  const stream = new ResourceStream(fetch, 4);
  stream.prefetch('a'); stream.tick(true); await flush();
  stream.prefetch('b'); stream.tick(true); await flush();
  await stream.demand('b');
  expect(fetch).toHaveBeenCalledTimes(2);
  await stream.demand('a');
  expect(fetch).toHaveBeenCalledTimes(3);
});

it('a speculative failure is silent and a required request retries', async () => {
  const fetch = vi.fn().mockRejectedValueOnce(new Error('offline')).mockResolvedValue(new ArrayBuffer(2));
  const stream = new ResourceStream(fetch);
  stream.prefetch('a'); stream.tick(true); await flush();
  expect((await stream.demand('a')).byteLength).toBe(2);
  expect(fetch).toHaveBeenCalledTimes(2);
});

it('bounds the queue and clears stale work when leaving the world', async () => {
  const fetch = vi.fn(async () => new ArrayBuffer(1));
  const stream = new ResourceStream(fetch);
  for (let i = 0; i < 60; i++) stream.prefetch(String(i), i);
  for (let i = 0; i < 60; i++) { stream.tick(true); await flush(); }
  expect(fetch).toHaveBeenCalledTimes(32);
  stream.prefetch('stale'); stream.clearQueue(); stream.tick(true);
  expect(fetch).toHaveBeenCalledTimes(32);
});
