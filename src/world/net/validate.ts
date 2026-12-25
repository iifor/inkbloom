// What a client may ask for, checked field by field before the rules see it. applyPatch was
// written for patches the game itself builds, so it trusts their shapes: a string where an index
// belongs, NaN where an amount belongs, or an Array method name as an index would get through
// it. Every patch from the network is rebuilt here from known fields only (so nothing extra is
// stored or passed on), or refused.
import { ATTRIBUTES } from '@/content/progression';
import { TUNING } from '@/content/tuning';
import type { Patch } from '../patch';
import { WORLD_COORD_LIMIT as MAX_COORD } from '../planet/surface';
import { validInkSite } from '../infection';
import { wildId } from '../wilderness/occupation';
import type { SceneRef } from '../state';

/** Largest index into a per-town list. */
const MAX_INDEX = 100_000;

const CITY = /^c-?\d{1,6}_-?\d{1,6}$/;
/** Wilderness monster id. */
const WILD_ID = /^-?\d{1,6},-?\d{1,6}:\d{1,4}$/;
/** A ruin: its cell on the ruin grid ("r<gx>_<gz>"). */
const RUIN_ID = /^r-?\d{1,5}_-?\d{1,5}$/;
const MARK_ID = /^[\w-]{1,24}$/;
/** An ink well: its chunk ("w<cx>_<cz>"). */
const WELL_ID = /^w-?\d{1,6}_-?\d{1,6}$/;
const PERSON_ID = /^(resident|outing|traveller):[\w,:.-]{1,100}$/;

const isIndex = (v: unknown, max = MAX_INDEX): v is number =>
  Number.isInteger(v) && (v as number) >= 0 && (v as number) < max;
const isCoord = (v: unknown): v is number =>
  typeof v === 'number' && Number.isFinite(v) && Math.abs(v) <= MAX_COORD;

export function validScene(v: unknown): SceneRef | null {
  const s = v as { kind?: unknown; id?: unknown } | null;
  if (s?.kind === 'wild') return { kind: 'wild' };
  if (s?.kind === 'city' && typeof s.id === 'string' && CITY.test(s.id)) return { kind: 'city', id: s.id };
  return null;
}

export const validCity = (v: unknown): v is string => typeof v === 'string' && CITY.test(v);

/**
 * Roughly where in the world a patch acts (a town's chunk, a source's, monster's or ink well's
 * chunk, a ruin's cell), or null for patches about the player's own things. The server only judges
 * patches near the player who sent them, so nobody can make it work out far-off places.
 */
export function placeOf(patch: Patch): { x: number; z: number } | null {
  if (patch.kind === 'occupyWild') return patch;
  if ((patch.kind === 'infectNpc' || patch.kind === 'defeatNpc') || patch.kind === 'overrun') return patch.site;
  if (patch.kind === 'death' && patch.inkMonster) return patch;
  const size = TUNING.world.chunkSize;
  const chunk = (cx: string, cz: string): { x: number; z: number } => ({
    x: (Number(cx) + 0.5) * size,
    z: (Number(cz) + 0.5) * size,
  });
  if ('city' in patch) {
    const m = /^c(-?\d+)_(-?\d+)$/.exec(patch.city);
    return m ? chunk(m[1]!, m[2]!) : null;
  }
  const wild = patch.kind === 'hunt' ? patch.monster : null;
  if (wild) {
    const m = /^(-?\d+),(-?\d+):/.exec(wild);
    return m ? chunk(m[1]!, m[2]!) : null;
  }
  if (patch.kind === 'cleanse' || patch.kind === 'enterInkWell' || patch.kind === 'wellGuardFell') {
    const m = /^w(-?\d+)_(-?\d+)$/.exec(patch.well);
    return m ? chunk(m[1]!, m[2]!) : null;
  }
  if (patch.kind === 'discover') {
    const m = /^r(-?\d+)_(-?\d+)$/.exec(patch.ruin);
    const span = TUNING.structures.ruinGrid * size;
    return m ? { x: (Number(m[1]) + 0.5) * span, z: (Number(m[2]) + 0.5) * span } : null;
  }
  return null;
}

/** A patch a client may send, rebuilt from its known fields; null when anything is off. */
export function validPatch(raw: unknown): Patch | null {
  const p = raw as Record<string, unknown> | null;
  if (!p || typeof p !== 'object') return null;
  const base = parsePatch(p);
  if (!base || p.fall === undefined) return base;
  if (!['hunt', 'defeat', 'defeatAltarGuard', 'rescueInvader', 'defeatInfected', 'defeatReborn'].includes(base.kind) ||
      !validInkSite(p.fall)) return null;
  const { scene, x, y, z } = p.fall;
  return { ...base, fall: { scene: validScene(scene)!, x, y, z } };
}
function parsePatch(p: Record<string, unknown>): Patch | null {
  switch (p.kind) {
    case 'chooseFaction':
      return (p.faction === 'villager' || p.faction === 'ink') && (p.altar === undefined || validCity(p.altar))
        ? { kind: 'chooseFaction', faction: p.faction, ...(p.altar === undefined ? {} : { altar: p.altar }) }
        : null;
    case 'defeatReborn':
      return typeof p.pool === 'string' && /^[\w,:.-]{1,120}$/.test(p.pool)
        ? { kind: p.kind, pool: p.pool, ...(p.npc === true ? { npc: true as const } : {}) }
        : null;
    case 'occupyWild':
      return wildId(p.area) && isCoord(p.x) && isCoord(p.z) && Array.isArray(p.members) &&
        p.members.length > 0 && p.members.length <= 64 && p.members.every(wildId) &&
        new Set(p.members).size === p.members.length
        ? { kind: 'occupyWild', area: p.area, x: p.x, z: p.z, members: [...p.members] } : null;
    case 'defeat':
      return validCity(p.city) && isIndex(p.monster)
        ? {
            kind: 'defeat',
            city: p.city,
            monster: p.monster,
            ...(p.npc === true ? { npc: true as const } : {}),
          }
        : null;
    case 'rescueInvader':
      return validCity(p.city) && (p.wave === 'raid' || p.wave === 'tide') && isIndex(p.slot)
        ? { kind: p.kind, city: p.city, wave: p.wave, slot: p.slot, ...(Number.isSafeInteger(p.waveStart) ? { waveStart: p.waveStart as number } : {}) } : null;
    case 'startCounterattack':
      return validCity(p.city) && (p.mode === 'raid' || p.mode === 'expedition') && isIndex(p.gate, 16)
        ? { kind: p.kind, city: p.city, mode: p.mode, gate: p.gate } : null;
    case 'finishCounterattack':
      return validCity(p.city) ? { kind: p.kind, city: p.city } : null;
    case 'captureVillage':
      return validCity(p.city) && typeof p.person === 'string' && PERSON_ID.test(p.person)
        ? { kind: 'captureVillage', city: p.city, person: p.person } : null;
    case 'defeatAltarGuard':
      return validCity(p.city) && isIndex(p.guard, 3)
        ? { kind: 'defeatAltarGuard', city: p.city, guard: p.guard, ...(p.npc === true ? { npc: true as const } : {}) }
        : null;
    case 'baptize':
    case 'restoreAltar':
    case 'complete':
      return validCity(p.city) ? { kind: p.kind, city: p.city } : null;
    case 'hunt':
      return typeof p.monster === 'string' && WILD_ID.test(p.monster)
        ? { kind: 'hunt', monster: p.monster, ...(p.npc === true ? { npc: true as const } : {}) }
        : null;
    case 'wellGuardFell':
      return typeof p.well === 'string' && WELL_ID.test(p.well) && typeof p.guard === 'number' && Number.isInteger(p.guard) && p.guard >= 0 && p.guard < 100
        ? { kind: 'wellGuardFell', well: p.well, guard: p.guard, ...(p.byPlayer === true ? { byPlayer: true as const } : {}) } : null;
    case 'enterInkWell':
    case 'cleanse':
      return typeof p.well === 'string' && WELL_ID.test(p.well) ? { kind: p.kind, well: p.well } : null;
    case 'discover':
      return typeof p.ruin === 'string' && RUIN_ID.test(p.ruin) ? { kind: 'discover', ruin: p.ruin } : null;
    case 'replenishNpc':
      if (typeof p.person !== 'string' || !PERSON_ID.test(p.person)) return null;
      if (p.from === undefined) return { kind: 'replenishNpc', person: p.person };
      return validInkSite(p.from) && validScene(p.from.scene) ? { kind: 'replenishNpc', person: p.person,
        from: { scene: validScene(p.from.scene)!, x: p.from.x, y: p.from.y, z: p.from.z } } : null;
    case 'residentArrived':
      return typeof p.person === 'string' && PERSON_ID.test(p.person) && p.person.startsWith('resident:') &&
        typeof p.returnedAt === 'number' && Number.isFinite(p.returnedAt)
        ? { kind: 'residentArrived', person: p.person, returnedAt: p.returnedAt } : null;
    case 'defeatInfected':
      if (p.site !== undefined && (!validInkSite(p.site) || !validScene(p.site.scene))) return null;
      return typeof p.person === 'string' && PERSON_ID.test(p.person)
        ? { kind: 'defeatInfected', person: p.person, ...(p.npc === true ? { npc: true as const } : {}), ...(validInkSite(p.site) ? { site: { x: p.site.x, y: p.site.y, z: p.site.z, scene: validScene(p.site.scene)! } } : {}) }
        : null;
    case 'defeatNpc':
    case 'infectNpc':
    case 'overrun': {
      if (p.kind === 'defeatNpc' && p.home !== undefined && !validInkSite(p.home)) return null;
      if (!validInkSite(p.site) || typeof p.person !== 'string' || !(PERSON_ID.test(p.person) || (p.kind === 'overrun' && p.person === 'player'))) return null;
      const {x,y,z,scene} = p.site;
      if (!validScene(scene)) return null;
      return {kind:p.kind,person:p.person,site:{x,y,z,scene:validScene(scene)!},
        ...(p.kind === 'defeatNpc' && validInkSite(p.home) ? { home: p.home } : {}),
        ...((p.kind === 'infectNpc' || p.kind === 'defeatNpc') && p.byPlayer === true ? { byPlayer: true as const, ...(p.thrown === true ? { thrown: true as const } : {}) } : {})};
    }
    case 'death': {
      const scene = validScene(p.scene);
      return scene && isCoord(p.x) && isCoord(p.y) && isCoord(p.z)
        ? { kind: 'death', scene, x: p.x, y: p.y, z: p.z, ...(typeof p.inkBlow === 'number' && Number.isSafeInteger(p.inkBlow) ? {inkBlow:p.inkBlow} : {}), ...(p.inkMonster === true ? {inkMonster:true as const} : {}) }
        : null;
    }
    case 'recover':
      return { kind: 'recover' };
    case 'mark':
      return isCoord(p.x) && isCoord(p.y) && isCoord(p.z) ? { kind: 'mark', x: p.x, y: p.y, z: p.z } : null;
    case 'unmark':
      return typeof p.id === 'string' && MARK_ID.test(p.id) ? { kind: 'unmark', id: p.id } : null;
    case 'assign':
      return ATTRIBUTES.some((a) => a.key === p.attr)
        ? { kind: 'assign', attr: p.attr as (typeof ATTRIBUTES)[number]['key'] }
        : null;
    case 'claimRealm':
      return p.variant === 0 || p.variant === 1 || p.variant === 2
        ? { kind: 'claimRealm', variant: p.variant }
        : null;
    default:
      return null;
  }
}
