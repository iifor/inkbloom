// What a client may ask for, checked field by field before the rules see it. applyPatch was
// written for patches the game itself builds, so it trusts their shapes: a string where an index
// belongs, NaN where an amount belongs, or an Array method name as an index would get through
// it. Every patch from the network is rebuilt here from known fields only (so nothing extra is
// stored or passed on), or refused.
import { ATTRIBUTES } from '@/content/progression';
import { PALETTE } from '@/content/palette';
import { TUNING } from '@/content/tuning';
import type { Patch } from '../patch';
import { WORLD_COORD_LIMIT as MAX_COORD } from '../planet/surface';
import { validInkSite } from '../infection';
import { wildId } from '../wilderness/occupation';
import type { SceneRef } from '../state';

/** Largest index into any per-town list (surfaces, stains, monsters, studios). */
const MAX_INDEX = 100_000;
/** Largest amount a `spend` may name. */
const MAX_AMOUNT = 100_000;

const CITY = /^c-?\d{1,6}_-?\d{1,6}$/;
/** A pigment source or wilderness monster: its chunk, then its number there ("cx,cz:k"). */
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
const isAmount = (v: unknown): v is number =>
  typeof v === 'number' && Number.isFinite(v) && v >= 0 && v <= MAX_AMOUNT;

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
  const wild = patch.kind === 'harvest' ? patch.source : patch.kind === 'hunt' ? patch.monster : null;
  if (wild) {
    const m = /^(-?\d+),(-?\d+):/.exec(wild);
    return m ? chunk(m[1]!, m[2]!) : null;
  }
  if (patch.kind === 'cleanse' || patch.kind === 'enterInkWell') {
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
    case 'defeatReborn': case 'paintInkPool':
      return typeof p.pool === 'string' && /^[\w,:.-]{1,120}$/.test(p.pool) ? { kind: p.kind, pool: p.pool, ...(p.kind === 'defeatReborn' && p.npc === true ? { npc: true as const } : {}) } : null;
    case 'occupyWild':
      return wildId(p.area) && isCoord(p.x) && isCoord(p.z) && Array.isArray(p.members) &&
        p.members.length > 0 && p.members.length <= 64 && p.members.every(wildId) &&
        new Set(p.members).size === p.members.length
        ? { kind: 'occupyWild', area: p.area, x: p.x, z: p.z, members: [...p.members] } : null;
    case 'restore':
    case 'drain':
      return validCity(p.city) && isIndex(p.surface)
        ? { kind: p.kind, city: p.city, surface: p.surface }
        : null;
    case 'paint':
      return validCity(p.city) &&
        isIndex(p.surface) &&
        isIndex(p.color, PALETTE.length) &&
        PALETTE[p.color]!.paintable
        ? { kind: 'paint', city: p.city, surface: p.surface, color: p.color }
        : null;
    case 'collect':
      return validCity(p.city) && isIndex(p.stain) ? { kind: 'collect', city: p.city, stain: p.stain } : null;
    case 'refine':
    case 'collectStock':
      return validCity(p.city) && isIndex(p.studio) ? { kind: p.kind, city: p.city, studio: p.studio } : null;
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
    case 'tideHeld':
      return validCity(p.city) ? { kind: p.kind, city: p.city } : null;
    case 'harvest':
      return typeof p.source === 'string' && WILD_ID.test(p.source)
        ? { kind: 'harvest', source: p.source }
        : null;
    case 'hunt':
      return typeof p.monster === 'string' && WILD_ID.test(p.monster)
        ? { kind: 'hunt', monster: p.monster, ...(p.npc === true ? { npc: true as const } : {}) }
        : null;
    case 'enterInkWell':
    case 'cleanse':
      return typeof p.well === 'string' && WELL_ID.test(p.well) ? { kind: p.kind, well: p.well } : null;
    case 'discover':
      return typeof p.ruin === 'string' && RUIN_ID.test(p.ruin) ? { kind: 'discover', ruin: p.ruin } : null;
    case 'replenishNpc':
      return typeof p.person === 'string' && PERSON_ID.test(p.person)
        ? { kind: 'replenishNpc', person: p.person } : null;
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
    case 'upgrade':
      return p.tool === 'brush' ? { kind: 'upgrade', tool: 'brush' } : null;
    case 'spend': {
      const generic = p.generic === undefined ? 0 : p.generic;
      const ink = p.ink === undefined ? 0 : p.ink;
      return isAmount(generic) && isAmount(ink) ? { kind: 'spend', generic, ink } : null;
    }
    // 'grant' hands things out without earning them: never from a client
    default:
      return null;
  }
}
