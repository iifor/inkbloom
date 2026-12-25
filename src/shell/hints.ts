// Lessons the player only needs once or twice.
// Remembered per browser, not per world: they are about the player, so a second world does
// not teach the same things again. Storage can be missing (private windows); then lessons
// are simply shown again next time.
const KEY = 'inkbloom:hints';
const SIGHTS_KEY = 'inkbloom:traveller-sights';
const REALMS_KEY = 'inkbloom:realms';
const INK_ONBOARD_KEY = 'inkbloom:ink-onboarding';
const INK_CAPTURES_KEY = 'inkbloom:ink-captures';
const MAX_SIGHT_WORLDS = 20;

let inkOnboardCache: Record<string, boolean> | null = null;
let inkCapturesCache: Record<string, string[]> | null = null;

function readInkCapturesMap(): Record<string, string[]> {
  if (inkCapturesCache) return inkCapturesCache;
  try {
    const raw = localStorage.getItem(INK_CAPTURES_KEY);
    const parsed = raw ? (JSON.parse(raw) as Record<string, string[]>) : {};
    inkCapturesCache = parsed && typeof parsed === 'object' ? parsed : {};
  } catch {
    inkCapturesCache = {};
  }
  return inkCapturesCache;
}

function writeInkCapturesMap(map: Record<string, string[]>): void {
  try {
    const keys = Object.keys(map);
    while (keys.length > MAX_SIGHT_WORLDS) delete map[keys.shift()!];
    localStorage.setItem(INK_CAPTURES_KEY, JSON.stringify(map));
  } catch {
    // remembered for this session only
  }
}

export function loadInkCaptures(worldKey: string): readonly string[] {
  const list = readInkCapturesMap()[worldKey];
  return Array.isArray(list) ? list : [];
}

export function recordInkCapture(worldKey: string, cityId: string): void {
  const map = readInkCapturesMap();
  const list = (map[worldKey] ??= []);
  if (list.includes(cityId)) return;
  list.push(cityId);
  writeInkCapturesMap(map);
}

export function removeInkCapture(worldKey: string, cityId: string): void {
  const map = readInkCapturesMap();
  const list = map[worldKey];
  if (!list) return;
  const idx = list.indexOf(cityId);
  if (idx < 0) return;
  list.splice(idx, 1);
  writeInkCapturesMap(map);
}

function readInkOnboardMap(): Record<string, boolean> {
  if (inkOnboardCache) return inkOnboardCache;
  try {
    const raw = localStorage.getItem(INK_ONBOARD_KEY);
    const parsed = raw ? (JSON.parse(raw) as Record<string, boolean>) : {};
    inkOnboardCache = parsed && typeof parsed === 'object' ? parsed : {};
  } catch {
    inkOnboardCache = {};
  }
  return inkOnboardCache;
}

export function loadInkOnboardingDone(worldKey: string): boolean {
  return readInkOnboardMap()[worldKey] === true;
}

export function saveInkOnboardingDone(worldKey: string): void {
  const map = readInkOnboardMap();
  if (map[worldKey]) return;
  map[worldKey] = true;
  try {
    const keys = Object.keys(map);
    while (keys.length > MAX_SIGHT_WORLDS) delete map[keys.shift()!];
    localStorage.setItem(INK_ONBOARD_KEY, JSON.stringify(map));
  } catch {
    // remembered for this session only
  }
}

export interface SavedSights {
  altar: boolean;
  ink: boolean;
}

export interface RealmRecord {
  cleared: boolean;
  relics: number;
}

export type SavedRealms = Record<number, RealmRecord>;

let realmsCache: Record<string, SavedRealms> | null = null;

function readRealmsMap(): Record<string, SavedRealms> {
  if (realmsCache) return realmsCache;
  try {
    const raw = localStorage.getItem(REALMS_KEY);
    const parsed = raw ? (JSON.parse(raw) as Record<string, SavedRealms>) : {};
    realmsCache = parsed && typeof parsed === 'object' ? parsed : {};
  } catch {
    realmsCache = {};
  }
  return realmsCache;
}

export function loadRealmProgress(worldKey: string): SavedRealms {
  const entry = readRealmsMap()[worldKey];
  if (!entry || typeof entry !== 'object') return {};
  const out: SavedRealms = {};
  for (const variant of [0, 1, 2]) {
    const r = entry[variant];
    if (r && typeof r === 'object') {
      out[variant] = {
        cleared: r.cleared === true,
        relics: Number.isFinite(r.relics) ? Math.max(0, Math.min(3, Math.floor(r.relics))) : 0,
      };
    }
  }
  return out;
}

export function saveRealmProgress(worldKey: string, variant: number, cleared: boolean, relics: number): RealmRecord {
  const map = readRealmsMap();
  const world = (map[worldKey] ??= {});
  const prev = world[variant];
  const next: RealmRecord = {
    cleared: (prev?.cleared === true) || cleared,
    relics: Math.max(prev?.relics ?? 0, Math.max(0, Math.min(3, Math.floor(relics)))),
  };
  world[variant] = next;
  try {
    const keys = Object.keys(map);
    while (keys.length > MAX_SIGHT_WORLDS) delete map[keys.shift()!];
    localStorage.setItem(REALMS_KEY, JSON.stringify(map));
  } catch {
    // remembered for this session only
  }
  return next;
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
