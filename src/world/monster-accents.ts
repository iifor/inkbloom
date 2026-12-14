// Natural ink markings reflect the local habitat. A city block or wilderness chunk
// supplies a fixed palette, independent of combat, world progress and player inventory.
import { PALETTE, color } from '@/content/palette';

/** How colourful a palette entry is (0 for greys and creams, up to about 0.8). */
export function chroma(index: number): number {
  const c = PALETTE[index]?.rgb;
  if (!c) return 0;
  return Math.max(...c) - Math.min(...c);
}

/** Below this chroma, markings are difficult to distinguish on an ink silhouette. */
const DULL = 0.25;

/**
 * Up to `k` colours, most common first after weighting by how vivid each is. Dull colours only
 * count when nothing vivid is there; with nothing at all it falls back to red.
 */
export function monsterAccents(habitat: Iterable<number>, k = 2): number[] {
  const score = new Map<number, number>();
  for (const c of habitat) score.set(c, (score.get(c) ?? 0) + 1);
  const ranked = [...score]
    .map(([c, n]) => ({ c, s: n * Math.max(0.05, chroma(c)) }))
    .sort((a, b) => b.s - a.s || a.c - b.c);
  const vivid = ranked.filter((r) => chroma(r.c) >= DULL);
  const out = (vivid.length ? vivid : ranked).slice(0, k).map((r) => r.c);
  return out.length ? out : [color('red')];
}
