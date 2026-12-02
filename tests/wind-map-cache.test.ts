import { expect, it } from 'vitest';
import { makeWindMap } from '@/engine/render/wind-map';

it('reuses the seeded tile without sharing writable pixels or texture lifetime', () => {
  const first = makeWindMap(42);
  const expected = first.image.data.slice();
  first.image.data.fill(0);
  first.dispose();
  const second = makeWindMap(42);
  const third = makeWindMap(42);
  try {
    expect(second).not.toBe(first);
    expect(second.image.data).not.toBe(first.image.data);
    expect(second.image.data).not.toBe(third.image.data);
    expect(second.image.data).toEqual(expected);
    expect(third.image.data).toEqual(expected);
  } finally {
    second.dispose();
    third.dispose();
  }
});

it('rebuilds the same pixels when another world replaces the single cached seed', () => {
  const first = makeWindMap(13),
    other = makeWindMap(97),
    revisited = makeWindMap(13);
  try {
    expect(other.image.data).not.toEqual(first.image.data);
    expect(revisited.image.data).toEqual(first.image.data);
  } finally {
    first.dispose();
    other.dispose();
    revisited.dispose();
  }
});
