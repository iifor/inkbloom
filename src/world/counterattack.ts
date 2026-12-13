import type { WorldState } from './state';

export const COUNTERATTACK = { size: 3, cooldown: 900, warmup: 180, lifetime: 360, spawnDistance: 60 } as const;
export interface Counterattack {
  at: number;
  mode: 'raid' | 'expedition';
  gate: number;
  finished?: boolean;
}
export function validCounterattack(value: unknown): value is Counterattack {
  if (!value || typeof value !== 'object') return false;
  const v = value as Counterattack;
  return Number.isFinite(v.at) && v.at >= 0 && (v.mode === 'raid' || v.mode === 'expedition') &&
    Number.isInteger(v.gate) && v.gate >= 0 && v.gate < 16 && (v.finished === undefined || typeof v.finished === 'boolean');
}
/** One finite trial per village, shared by both directions; loading a save never resets it. */
export function canStartCounterattack(state: WorldState, city: string): boolean {
  const saved = state.cities.get(city);
  if (!saved || saved.counterattack || !(saved.peaceful || saved.completed) || state.clock < COUNTERATTACK.warmup) return false;
  for (const other of state.cities.values()) {
    const trial = other.counterattack;
    if (trial && (state.clock - trial.at < COUNTERATTACK.cooldown ||
      (!trial.finished && state.clock - trial.at < COUNTERATTACK.lifetime))) return false;
  }
  return true;
}
