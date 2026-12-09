import { inkStrength, type PlayerInfection } from './infection';
import { levelOf, type Growth } from './progression';

/** Multipliers apply to native move damage and role HP only in outdoor player combat. */
export function factionCombatScale(growth: Growth, infection: PlayerInfection | null): number {
  if (infection) {
    const stacks = inkStrength(infection);
    return stacks >= 5 ? 1.10 : stacks >= 2 ? 1.05 : 1;
  }
  const level = levelOf(growth.xp);
  return level >= 7 ? 1.10 : level >= 4 ? 1.05 : 1;
}
