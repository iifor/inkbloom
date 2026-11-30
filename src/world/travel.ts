// Discovered usable village altars and ink marks form a travel ring. Hold E at an altar,
// or F at a mark, to reach the next stop. Only the player's final position is saved.

/** The restored city after `current` in a stable order, or null when there is nowhere to go. */
export function travelStopsAfter(restored: readonly string[], current: string): string[] {
  const ring = [...restored].sort();
  const index = ring.indexOf(current);
  return index < 0 ? [] : [...ring.slice(index + 1), ...ring.slice(0, index)];
}

export function nextDestination(restored: readonly string[], current: string): string | null {
  return travelStopsAfter(restored, current)[0] ?? null;
}
