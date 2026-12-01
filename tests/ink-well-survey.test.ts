import { expect, it, vi } from 'vitest';
import { createWilderness } from '@/world/wilderness/generator';
import { cleansedNear, inkWellsNear } from '@/world/wilderness/ink-wells';

it('does not survey any terrain for empty or distant cleansed-well records', () => {
  const world = createWilderness(4242);
  const survey = vi.spyOn(world, 'entrancesNear').mockImplementation(() => {
    throw new Error('Unrelated terrain survey');
  });
  try {
    for (const known of [new Map(), new Map([['w2000_2000', 1]])]) {
      expect(inkWellsNear(world, 6000, 6000, 500, known)).toEqual([]);
      expect(cleansedNear(world, 6000, 6000, known)).toEqual([]);
    }
    expect(survey).not.toHaveBeenCalled();
  } finally {
    survey.mockRestore();
  }
});

it('keeps the exact range, ordering and positions of the selected wells', () => {
  const expected = inkWellsNear(createWilderness(4242), 0, 0, 1200);
  expect(expected.length).toBeGreaterThan(1);
  const known = new Map(expected.filter((_, i) => i % 2 === 0).map((w) => [w.id, 42]));
  const actual = inkWellsNear(createWilderness(4242), 0, 0, 1200, known);
  expect(actual).toEqual(expected.filter((w) => known.has(w.id)));
  const first = actual[0]!;
  expect(
    inkWellsNear(createWilderness(4242), first.x + 501, first.z, 500, new Map([[first.id, 42]])),
  ).toEqual([]);
});
