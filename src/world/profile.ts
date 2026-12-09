import { humanPlayerModel } from '@/content/player-model-roster';
// The player's character: a name and a look, kept per browser like the settings, so it carries
// across worlds. Chosen on the character screen before the first game; null until then.
// Later the world server keeps it per player (docs/game-design.md section 10).
import { CHARACTER_KEYS, type CharacterKey, HAIR_COLORS, type Look, SKIN_TONES } from '@/content/characters';
import { isPlayableInkModel, normalizeContinents, type ContinentName } from '@/content/continent-unlocks';
import type { WildModelKey } from '@/content/wild-models';
import { PALETTE } from '@/content/palette';
import type { KeyValue } from './store';

export interface Profile {
  name: string;
  look: Look;
  /** Optional 3D monster appearance used when playing the Ink Monster faction. */
  inkModel?: WildModelKey;
  /** Continents visited by this player (permanently unlocks their outfits & ink beast forms). */
  continents?: ContinentName[];
}

export const NAME_MAX = 12;
export const DEFAULT_NAME = '旅人';

const KEY = 'inkbloom:profile';

const index = (v: unknown, count: number): number | null =>
  Number.isInteger(v) && (v as number) >= 0 && (v as number) < count ? (v as number) : null;

/** A profile read back from storage, or null if there is none or it no longer makes sense. */
export function loadProfile(kv: KeyValue): Profile | null {
  type Raw = {
    name?: unknown;
    look?: Record<string, unknown>;
    inkModel?: unknown;
    continents?: unknown;
  } | null;
  let raw: Raw;
  try {
    raw = JSON.parse(kv.getItem(KEY) ?? 'null') as Raw;
  } catch {
    return null;
  }
  const look = validLook(raw?.look);
  if (!look) return null;
  const inkModel = isPlayableInkModel(raw?.inkModel) ? raw.inkModel : undefined;
  const continents = Array.isArray(raw?.continents) ? normalizeContinents(raw.continents) : undefined;
  return {
    name: cleanName(raw?.name),
    look,
    ...(inkModel ? { inkModel } : {}),
    ...(continents ? { continents } : {}),
  };
}

/** A look that names a real character and colours the game has, or null. The world server
 * uses it too, on what clients send. */
export function validLook(v: unknown): Look | null {
  const l = v as Record<string, unknown> | null | undefined;
  if (!l || !CHARACTER_KEYS.includes(l.character as CharacterKey)) return null;
  const skin = index(l.skin, SKIN_TONES.length);
  const hair = index(l.hair, HAIR_COLORS.length);
  const accent = index(l.accent, PALETTE.length);
  if (skin === null || hair === null || accent === null || !PALETTE[accent]!.paintable) return null;
  const coat = l.coat === undefined ? undefined : (index(l.coat, PALETTE.length) ?? undefined);
  const pants = l.pants === undefined ? undefined : (index(l.pants, PALETTE.length) ?? undefined);
  const boots = l.boots === undefined ? undefined : (index(l.boots, PALETTE.length) ?? undefined);
  return {
    character: humanPlayerModel(String(l.character))?.look ?? 'boatman',
    skin,
    hair,
    accent,
    ...(coat !== undefined ? { coat } : {}),
    ...(pants !== undefined ? { pants } : {}),
    ...(boots !== undefined ? { boots } : {}),
  };
}

export function saveProfile(kv: KeyValue, p: Profile): void {
  const payload: Record<string, unknown> = {
    name: cleanName(p.name),
    look: validLook(p.look),
  };
  if (p.inkModel && isPlayableInkModel(p.inkModel)) payload.inkModel = p.inkModel;
  if (p.continents) payload.continents = normalizeContinents(p.continents);
  kv.setItem(KEY, JSON.stringify(payload));
}

/** Trimmed, at most NAME_MAX characters, never empty. */
export function cleanName(v: unknown): string {
  const s = typeof v === 'string' ? [...v.trim()].slice(0, NAME_MAX).join('') : '';
  return s || DEFAULT_NAME;
}
