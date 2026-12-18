// The continents a player has set foot on, kept with the profile. Everyone starts with 洄禾.
// Nothing is gated by the list yet: players have two heroes, and no continent owns an outfit.
import { inkPlayerModel } from './player-model-roster';
import type { WildModelKey } from './wild-models';

export const CONTINENT_ORDER = ['洄禾', '枕岚', '落灯', '赭泉'] as const;
export type ContinentName = (typeof CONTINENT_ORDER)[number];

export const STARTING_CONTINENTS: readonly ContinentName[] = ['洄禾'];

const VALID_CONTINENTS = new Set<string>(CONTINENT_ORDER);

/** Normalise a saved list of visited continents, always including the starting continent 洄禾. */
export function normalizeContinents(raw: unknown): ContinentName[] {
  const out = new Set<ContinentName>(STARTING_CONTINENTS);
  if (Array.isArray(raw)) {
    for (const item of raw) {
      if (typeof item === 'string' && VALID_CONTINENTS.has(item)) out.add(item as ContinentName);
    }
  }
  return CONTINENT_ORDER.filter((c) => out.has(c));
}

/** Ink avatars use their own clips, while human avatars use the shared articulated player rig. */
export function isPlayableInkModel(value: unknown): value is WildModelKey {
  return !!inkPlayerModel(value);
}
