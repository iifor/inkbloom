import { TUNING } from '@/content/tuning';
import { inInfectionArea, inkStrength, type PlayerInfection } from './infection';
import { levelOf, type Growth } from './progression';
import { peacefulVillage, savedProgress, type SceneRef, type WorldState } from './state';
import { influenceOf, minglanInfluenceAt } from './wilderness/influence';
import type { Wilderness } from './wilderness/generator';
import { cleansedNear } from './wilderness/ink-wells';
import { occupationAmount } from './wilderness/occupation';

/** Multipliers apply to native move damage and role HP only in outdoor player combat. */
export function factionCombatScale(growth: Growth, infection: PlayerInfection | null): number {
  if (infection) {
    const stacks = inkStrength(infection);
    return stacks >= 6 ? 1.10 : stacks >= 3 ? 1.05 : 1;
  }
  const level = levelOf(growth.xp);
  return level >= 6 ? 1.10 : level >= 3 ? 1.05 : 1;
}

/** Whether a position counts as Xuanmo home turf (village, ink area, occupation, or wilderness frontier). */
export function inInkTurf(
  state: WorldState,
  wilderness: Wilderness | undefined,
  scene: SceneRef,
  pos: { readonly x: number; readonly z: number },
): boolean {
  if (scene.kind === 'city') {
    const saved = state.cities.get(scene.id);
    return !(saved?.completed === true || peacefulVillage(state, scene.id));
  }
  for (const site of state.inkAreas.values()) {
    if (site.scene.kind === 'wild' && inInfectionArea(site, pos)) return true;
  }
  for (const occ of state.wildOccupations.values()) {
    if (occupationAmount(occ, state.clock) <= 0) continue;
    const dx = occ.x - pos.x;
    const dz = occ.z - pos.z;
    if (dx * dx + dz * dz <= occ.radius * occ.radius) return true;
  }
  if (!wilderness) return false;
  const near = wilderness.entrancesNear(pos.x, pos.z, 1).map((t) => influenceOf(t, savedProgress(state, t.cityId)));
  const minglan = minglanInfluenceAt(pos.x, pos.z, near, cleansedNear(wilderness, pos.x, pos.z, state.cleansed));
  return minglan < TUNING.combat.wild.frontierBelow;
}
