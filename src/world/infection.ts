import { ENEMIES } from '@/content/enemies';
import type { SceneRef } from './state';
import { WORLD_COORD_LIMIT } from './planet/surface';

export const INK_POOL_SECONDS = 10;

export interface InkPool extends InkSite {
  since: number;
  type: number;
  spring: InkSite;
  roaming?: { x: number; y: number; z: number };
  person?: string;
}
export interface InkSite {
  readonly scene: SceneRef;
  readonly x: number;
  readonly y: number;
  readonly z: number;
}

/** A defeated infection records when the original NPC returned home. */
export interface InfectedPerson extends InkSite {
  /** A vacant human population slot, not an infection or a converted character. */
  readonly fallenHuman?: true;
  readonly home?: InkSite;
  readonly occupationClaimed?: true;
  readonly defeated?: boolean;
  readonly returnedAt?: number;
  readonly returnFrom?: InkSite;
  readonly lost?: true;
  readonly since?: number;
  /** How many times this home has been taken by someone new: 0 (absent) is the first occupant. */
  readonly generation?: number;
  /** Set when a newcomer moved in at `returnedAt` (no ink to melt off; they walk in from the road). */
  readonly movedIn?: true;
}

export const NPC_REPLENISH_SECONDS = 900;
export const NPC_REPLENISH_DISTANCE = 60;
/** A newcomer starts this far from the house at most (from the village edge). */
export const NEWCOMER_REACH = 160;
/** Unwatched, a newcomer has settled in after this long, wherever they were on the road. */
export const NEWCOMER_SETTLE_SECONDS = 180;

export function npcInfected(people: ReadonlyMap<string, InfectedPerson>, id: string): boolean {
  const record = people.get(id);
  return !!record && (!record.defeated || !!record.lost);
}

export type PlayerInfection = InkSite & { readonly kills?: number; readonly infections?: number; readonly lostStacks?: number };
export const INK_GROWTH = { health: 10, attack: 2, resistance: 0.05 };

export function infectionCount(form: PlayerInfection | null): number {
  const count = form?.infections ?? 0;
  return Number.isSafeInteger(count) && count > 0 ? count : 0;
}
export function inkLevel(kills = 0): 1 | 2 | 3 {
  if (kills >= 5) return 3;
  if (kills >= 2) return 2;
  return 1;
}

export function inkStrength(form: PlayerInfection | null): number {
  const lost = form?.lostStacks ?? 0;
  return Math.max(0, infectionCount(form) - (Number.isSafeInteger(lost) && lost > 0 ? lost : 0));
}

export function loseInkGrowth(form: PlayerInfection): PlayerInfection {
  const level = inkLevel(form.kills);
  const strength = inkStrength(form);
  const keep = Math.floor(strength / 2);
  return { ...form, kills: level === 3 ? 2 : 0,
    lostStacks: infectionCount(form) - keep };
}
export function inkForm(kills = 0) {
  const forms = [0, 3, 2] as const;
  return forms[inkLevel(kills) - 1]!;
}
export const INFECTION_RADIUS = 36;
export function sameScene(a: SceneRef, b: SceneRef): boolean {
  return a.kind === b.kind && (a.kind === 'wild' || (b.kind === 'city' && a.id === b.id));
}
export function inInfectionArea(center: { x: number; z: number }, p: { x: number; z: number }): boolean {
  return (center.x - p.x) ** 2 + (center.z - p.z) ** 2 <= INFECTION_RADIUS ** 2;
}
export function areaKey(p: InkSite): string {
  return [p.scene.kind === 'wild' ? 'wild' : p.scene.id, Math.round(p.x), Math.round(p.z)].join(':');
}
export function validInkPool(pool: unknown): pool is InkPool {
  if (!validInkSite(pool)) return false;
  const p = pool as InkPool;
  return validInkSite(p.spring) && Number.isSafeInteger(p.type) && !!ENEMIES[p.type] &&
    Number.isFinite(p.since) && (p.person === undefined || typeof p.person === 'string') &&
    (p.roaming === undefined || validInkSite({ ...p.roaming, scene: p.spring.scene }));
}
export function validInkSite(v: unknown): v is InkSite {
  const s = v as Partial<InkSite> | null;
  return (
    !!s &&
    (s.scene?.kind === 'wild' || (s.scene?.kind === 'city' && /^c-?\d+_-?\d+$/.test(s.scene.id))) &&
    [s.x, s.y, s.z].every((n) => typeof n === 'number' && Number.isFinite(n) && Math.abs(n) <= WORLD_COORD_LIMIT)
  );
}
