// Continent-based unlock mapping for human character outfits and 3D Ink Monster appearances.
// Players start with 洄禾 unlocked; visiting 枕岚, 落灯 or 赭泉 permanently unlocks that continent's
// human outfits and 3D ink beast forms.
import { playerPack, type CharacterKey } from './characters';
import { inkPlayerModel } from './player-model-roster';
import { WILD_MODELS, type WildModelKey } from './wild-models';

export const CONTINENT_ORDER = ['洄禾', '枕岚', '落灯', '赭泉'] as const;
export type ContinentName = (typeof CONTINENT_ORDER)[number];

export const STARTING_CONTINENTS: readonly ContinentName[] = ['洄禾'];

const VALID_CONTINENTS = new Set<string>(CONTINENT_ORDER);
const VALID_WILD_MODELS = new Set<string>(WILD_MODELS.map((m) => m.key));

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

export function isValidInkModel(v: unknown): v is WildModelKey {
  return !!inkPlayerModel(v) || (typeof v === 'string' && VALID_WILD_MODELS.has(v));
}

/** Ink avatars use their own clips, while human avatars use the shared articulated player rig. */
export function isPlayableInkModel(value: unknown): value is WildModelKey {
  return !!inkPlayerModel(value);
}

/** Which continent unlocks a given human character outfit. */
export function characterContinent(key: CharacterKey): ContinentName {
  const pack = playerPack(key);
  if (pack === 'classic' || pack === 'kenney') return '洄禾';
  if (pack === 'rpg' || pack === 'space') return '枕岚';
  if (pack === 'pirate' || pack === 'sushi') return '落灯';
  if (pack === 'cube' || pack === 'cyber' || pack === 'platformer' || pack === 'outbreak') return '赭泉';
  // Quaternius animated pack split by regional theme
  if (key.startsWith('animated/')) {
    const id = key.slice('animated/'.length);
    if (/^(Viking|Knight|Elf|Witch|Wizard)/.test(id)) return '枕岚';
    if (/^(Pirate|Kimono|Ninja(?!Sand)|Suit)/.test(id)) return '落灯';
    if (/^(NinjaSand|Cowboy|Goblin|Zombie)/.test(id)) return '赭泉';
  }
  return '洄禾';
}

/** Which continent unlocks a given 3D Ink Monster appearance. */
export function inkModelContinent(key: WildModelKey): ContinentName {
  if (
    key.startsWith('skeleton/') ||
    key.startsWith('dinosaurs/') ||
    key.startsWith('cyber/') ||
    /Cactus|Cactoro|Tribal|Dino/.test(key) ||
    (key.startsWith('cube/') && key !== 'cube/Yeti' && key !== 'cube/Demon' && key !== 'cube/Wizard' && key !== 'cube/Zombie')
  ) {
    return '赭泉';
  }
  if (/Yeti|Goleling|Dragon(?!$)|Ghost|Skull|Orc|Demon|Hywirl|cube\/Wizard/.test(key) && key !== 'cute/YellowDragon') {
    return '枕岚';
  }
  if (/Fish|Crab|Cthulhu|Squidle|Glub|Pigeon|Birb|Armabee|Frog|Penguin|YellowDragon|Alpaking/.test(key)) {
    return '落灯';
  }
  return '洄禾';
}

export function isCharacterUnlocked(key: CharacterKey, visited: readonly string[]): boolean {
  const need = characterContinent(key);
  return need === '洄禾' || visited.includes(need);
}

export function isInkModelUnlocked(key: WildModelKey, visited: readonly string[]): boolean {
  const need = inkModelContinent(key);
  return need === '洄禾' || visited.includes(need);
}
