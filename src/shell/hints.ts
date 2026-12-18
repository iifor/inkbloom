// Lessons the player only needs once or twice.
// Remembered per browser, not per world: they are about the player, so a second world does
// not teach the same things again. Storage can be missing (private windows); then lessons
// are simply shown again next time.
const KEY = 'inkbloom:hints';
const SIGHTS_KEY = 'inkbloom:traveller-sights';
const MAX_SIGHT_WORLDS = 20;

export interface SavedSights {
  altar: boolean;
  ink: boolean;
}

function readSightsMap(): Record<string, SavedSights> {
  try {
    const raw = localStorage.getItem(SIGHTS_KEY);
    const parsed = raw ? (JSON.parse(raw) as Record<string, SavedSights>) : {};
    return parsed && typeof parsed === 'object' ? parsed : {};
  } catch {
    return {};
  }
}

function writeSightsMap(map: Record<string, SavedSights>): void {
  try {
    const keys = Object.keys(map);
    while (keys.length > MAX_SIGHT_WORLDS) delete map[keys.shift()!];
    localStorage.setItem(SIGHTS_KEY, JSON.stringify(map));
  } catch {
    // remembered for this session only
  }
}

export function loadTravellerSights(worldKey: string): SavedSights {
  const entry = readSightsMap()[worldKey];
  return { altar: entry?.altar === true, ink: entry?.ink === true };
}

export function saveTravellerSights(worldKey: string, sights: SavedSights): void {
  const map = readSightsMap();
  map[worldKey] = { altar: sights.altar, ink: sights.ink };
  writeSightsMap(map);
}

export function clearTravellerSights(worldKey: string): void {
  const map = readSightsMap();
  if (!(worldKey in map)) return;
  delete map[worldKey];
  writeSightsMap(map);
}

let seen: Record<string, number> | null = null;

function load(): Record<string, number> {
  if (seen) return seen;
  try {
    const raw = localStorage.getItem(KEY);
    seen = raw ? (JSON.parse(raw) as Record<string, number>) : {};
  } catch {
    seen = {};
  }
  return seen;
}

/**
 * Whether lesson `id` should still be shown (fewer than `times` showings so far). If it should,
 * it is counted as shown.
 */
export function lesson(id: string, times = 1): boolean {
  const s = load();
  const n = s[id] ?? 0;
  if (n >= times) return false;
  s[id] = n + 1;
  try {
    localStorage.setItem(KEY, JSON.stringify(s));
  } catch {
    // remembered for this session only
  }
  return true;
}
