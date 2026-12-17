import { expect, it, vi } from 'vitest';
import { readBytes, ResourceStream, type ByteProgress } from '@/engine/render/resource-stream';

const flush = async () => { for (let i = 0; i < 10; i++) await Promise.resolve(); };

it('gives approaching assets priority and starts only one background download', async () => {
  const fetch = vi.fn(async (_url: string) => new ArrayBuffer(4));
  const stream = new ResourceStream(fetch);
  stream.prefetch('later'); stream.prefetch('near', 100);
  stream.tick(false);
  expect(fetch).not.toHaveBeenCalled();
  stream.tick(true); stream.tick(true);
  expect(fetch.mock.calls.map(([url]) => url)).toEqual(['near']);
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
  const fetch = vi.fn((_url: string) => new Promise<ArrayBuffer>(resolve => { finish = resolve; }));
  const stream = new ResourceStream(fetch);
  stream.prefetch('optional'); stream.prefetch('required');
  const required = stream.demand('required');
  stream.tick(true);
  expect(fetch.mock.calls.map(([url]) => url)).toEqual(['required']);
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

it('reports progress to every required request sharing one download', async () => {
  let finish!: (bytes: ArrayBuffer) => void;
  let report!: ByteProgress;
  const fetch = vi.fn((_url: string, progress: ByteProgress) => {
    report = progress;
    return new Promise<ArrayBuffer>(resolve => { finish = resolve; });
  });
  const stream = new ResourceStream(fetch);
  stream.prefetch('hero'); stream.tick(true);
  const first = vi.fn(), second = vi.fn();
  const requests = [stream.demand('hero', first), stream.demand('hero', second)];
  report(3, 10);
  expect(first).toHaveBeenCalledWith(3, 10);
  expect(second).toHaveBeenCalledWith(3, 10);
  finish(new ArrayBuffer(10)); await Promise.all(requests);
  expect(fetch).toHaveBeenCalledTimes(1);
});

it('streams a body into one exact buffer with increasing progress', async () => {
  const body = () => new ReadableStream<Uint8Array>({
    start(c) { c.enqueue(Uint8Array.of(1, 2)); c.enqueue(Uint8Array.of(3)); c.close(); },
  });
  const progress = vi.fn();
  const bytes = await readBytes(new Response(body(), { headers: { 'Content-Length': '3' } }), progress);
  expect([...new Uint8Array(bytes)]).toEqual([1, 2, 3]);
  expect(progress.mock.calls).toEqual([[2, 3], [3, 3]]);
  // The encoded length says nothing about decoded bytes, so it must not drive the bar.
  const encoded = vi.fn();
  const plain = await readBytes(
    new Response(body(), { headers: { 'Content-Length': '2', 'Content-Encoding': 'gzip' } }), encoded);
  expect(plain.byteLength).toBe(3);
  expect(encoded).not.toHaveBeenCalled();
});
