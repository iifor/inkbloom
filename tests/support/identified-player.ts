import { afterEach, beforeEach, vi } from 'vitest';
import { createWorldState } from '@/world/state';
import * as slices from '@/world/net/slices';

/** Arrange a player who has already completed the altar ritual. */
export function residentWorld(...args: Parameters<typeof createWorldState>) {
  const state = createWorldState(...args);
  state.observing = false;
  return state;
}

/** Multiplayer scenarios that exercise progression beyond the initial ritual. */
export function useResidentPlayers() {
  const newPlayer = slices.newSlice;
  beforeEach(() => {
    vi.spyOn(slices, 'newSlice').mockImplementation(() => ({ ...newPlayer(), observing: false }));
  });
  afterEach(() => vi.mocked(slices.newSlice).mockRestore());
}
