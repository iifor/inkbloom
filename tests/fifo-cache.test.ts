import { expect, it } from 'vitest';
import { FifoCache } from '@/world/fifo-cache';

it('evicts in insertion order even when the oldest entry is read or updated', () => {
  const cache = new FifoCache<string, number>(2);
  cache.set('first', 0);
  cache.set('second', 2);
  expect(cache.get('first')).toBe(0);
  cache.set('first', 1);
  cache.set('third', 3);
  expect(cache.size).toBe(2);
  expect(cache.get('first')).toBeUndefined();
  expect(cache.get('second')).toBe(2);
  cache.set('first', 4);
  expect(cache.get('second')).toBeUndefined();
  expect(cache.get('third')).toBe(3);
  expect(cache.get('first')).toBe(4);
});

it.each([1, 3, 48_000])(
  'matches FIFO Map eviction through repeated wraparound at capacity %s',
  (capacity) => {
    const cache = new FifoCache<number | undefined, number | undefined>(capacity);
    const reference = new Map<number | undefined, number | undefined>();
    let random = 42;
    for (let i = 0; i < capacity * 4 + 30; i++) {
      random = (Math.imul(random, 1664525) + 1013904223) >>> 0;
      const key = i % 11 === 0 ? undefined : i % 7 === 0 ? random % capacity : i;
      const value = i % 13 === 0 ? undefined : -i;
      if (!reference.has(key) && reference.size === capacity)
        reference.delete(reference.keys().next().value!);
      reference.set(key, value);
      cache.set(key, value);
      if (i % 997 === 0 || i < 30) {
        expect(cache.size).toBe(reference.size);
        for (const probe of [key, i - capacity, i - 1, undefined])
          expect(cache.get(probe)).toBe(reference.get(probe));
      }
    }
    expect(cache.size).toBe(reference.size);
    for (const [key, value] of reference) expect(cache.get(key)).toBe(value);
  },
);
