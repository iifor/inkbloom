import type { WorldState } from './state';
import { npcInfected } from './infection';

/** `cooldown` spaces trials across the world; `village` is one village's wait with no seeping
 * well within `threatChunks` chunks, shortened by each such well (up to three). */
export const COUNTERATTACK = {
  size: 3, cooldown: 900, warmup: 180, lifetime: 360, spawnDistance: 60, village: 3600, threatChunks: 4,
  /** Raid and expedition parties: `perRoot` × √(living residents), between `min` and `max`. */
  party: { min: 2, max: 8, perRoot: 0.4 },
} as const;

/** How many go: monsters raiding a village, or villagers it sends out. A hamlet of 30 sends or
 * faces 2, a village of 200 about 6, a city 8. Square root: a big town does not field an army. */
export function partySize(living: number): number {
  const { min, max, perRoot } = COUNTERATTACK.party;
  return Math.max(min, Math.min(max, Math.round(Math.sqrt(Math.max(0, living)) * perRoot)));
}

/** Residents of `city` still alive and themselves: its `residents` homes, less those whose
 * occupant died or was taken by the ink and has not been replaced. `villageOf` names the
 * village a wilderness home belongs to. */
export function livingPopulation(
  state: Pick<WorldState, 'infectedPeople'>,
  city: string,
  residents: number,
  villageOf?: (x: number, z: number) => string | null | undefined,
): number {
  let gone = 0;
  for (const [id, record] of state.infectedPeople) {
    if (!id.startsWith('resident:') || !npcInfected(state.infectedPeople, id)) continue;
    const home = record.home ?? record;
    if (home.scene.kind === 'city' ? home.scene.id === city : villageOf?.(home.x, home.z) === city) gone++;
  }
  return Math.max(0, residents - gone);
}

/** Seconds a village waits after its last trial: 3600 with no seeping well nearby, down to 900 with three. */
export const villageCooldown = (threat: number) => COUNTERATTACK.village / (1 + Math.min(3, Math.max(0, threat)));
export interface Counterattack {
  at: number;
  mode: 'raid' | 'expedition';
  gate: number;
  /** Raiders in this raid, set by the world when it starts (older saves: `COUNTERATTACK.size`). */
  size?: number;
  finished?: boolean;
}
export function validCounterattack(value: unknown): value is Counterattack {
  if (!value || typeof value !== 'object') return false;
  const v = value as Counterattack;
  return Number.isFinite(v.at) && v.at >= 0 && (v.mode === 'raid' || v.mode === 'expedition') &&
    Number.isInteger(v.gate) && v.gate >= 0 && v.gate < 16 && (v.finished === undefined || typeof v.finished === 'boolean') &&
    (v.size === undefined || (Number.isInteger(v.size) && v.size >= 1 && v.size <= COUNTERATTACK.party.max));
}
/** Raids and expeditions share one clock per village, kept in the save. `threat` is the
 * number of seeping wells nearby (`seepingWellsNear`). */
export function canStartCounterattack(state: WorldState, city: string, threat = 0): boolean {
  const saved = state.cities.get(city);
  if (!saved || !(saved.peaceful || saved.completed) || state.clock < COUNTERATTACK.warmup) return false;
  const own = saved.counterattack;
  if (own && state.clock - own.at < villageCooldown(threat)) return false;
  for (const other of state.cities.values()) {
    const trial = other.counterattack;
    if (trial && (state.clock - trial.at < COUNTERATTACK.cooldown ||
      (!trial.finished && state.clock - trial.at < COUNTERATTACK.lifetime))) return false;
  }
  return true;
}
