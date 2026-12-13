// The only way saved world state changes. Systems build a Patch and call applyPatch; the
// result says whether it happened and why not. Patches carry ids, never amounts: the rules
// here look the amounts up, so a guest in multiplayer cannot claim more than the rules give.
import { PALETTE } from '@/content/palette';
import { TUNING } from '@/content/tuning';
import { BRUSH_TIERS } from '@/content/brush-tiers';
import { type CitySkeleton, standingMonsters, studioOpen } from './city/features';
import { blockStates, studioStockSince } from './city/blocks';
import { DRAINED, ORIGINAL, coloredRatio, graffiti, surfaceCost, type SurfaceInfo } from './paint/surfaces';
import { releaseAround } from './paint/release';
import { type SceneRef, type WorldState, cityStates, sourceReady, wildMonsterBack } from './state';
import { ENEMIES } from '@/content/enemies';
import { ATTRIBUTES, MILESTONES, XP, type Attribute } from '@/content/progression';
import { PAINTABLE } from '@/content/palette';
import { levelOf, loseHumanGrowth, milestone } from './progression';
import { WEAPONS } from '@/content/weapons';
import type { PigmentSource } from './wilderness/sources';
import type { WildMonster } from './wilderness/wild-monsters';
import type { Ruin } from './wilderness/ruins';
import { type InkWell, wellOfGuard } from './wilderness/ink-wells';

import { NPC_REPLENISH_SECONDS, NPC_REPLENISH_DISTANCE, areaKey, infectionCount, inInfectionArea, loseInkGrowth, sameScene, type InkSite } from './infection';
import { ALTAR_GUARDS, liberation } from './city/liberation';
import { occupationAmount } from './wilderness/occupation';
import { atTravelAltar, type AltarSite } from './city/travel-altar';
import { canStartCounterattack } from './counterattack';

export type Faction = 'villager' | 'ink';
export type FactionPatch = { readonly kind: 'chooseFaction'; readonly faction: Faction; readonly altar?: string };

export type Patch = { readonly fall?: InkSite } & (
  | { readonly kind: 'startCounterattack'; readonly city: string; readonly mode: 'raid' | 'expedition'; readonly gate: number }
  | { readonly kind: 'finishCounterattack'; readonly city: string }
  | { readonly kind: 'paintInkPool'; readonly pool: string }
  | { readonly kind: 'defeatReborn'; readonly pool: string; readonly npc?: true }
  | {
      readonly kind: 'occupyWild';
      readonly area: string;
      readonly x: number;
      readonly z: number;
      readonly members: readonly string[];
    }
  | { readonly kind: 'rescueInvader'; readonly city: string; readonly wave: 'raid' | 'tide'; readonly slot: number; readonly waveStart?: number }
  | { readonly kind: 'captureVillage'; readonly city: string; readonly person: string }
  | { readonly kind: 'baptize'; readonly city: string }
  | FactionPatch
  | { readonly kind: 'infectNpc'; readonly person: string; readonly site: InkSite; readonly byPlayer?: true; readonly thrown?: true }
  | { readonly kind: 'defeatNpc'; readonly person: string; readonly site: InkSite; readonly home?: InkSite; readonly byPlayer?: true; readonly thrown?: true }
  | { readonly kind: 'replenishNpc'; readonly person: string }
  | { readonly kind: 'residentArrived'; readonly person: string; readonly returnedAt: number }
  | { readonly kind: 'overrun'; readonly person: string; readonly site: InkSite }
  | { readonly kind: 'defeatInfected'; readonly npc?: true; readonly person: string; readonly site?: InkSite }
  | { readonly kind: 'restore'; readonly city: string; readonly surface: number }
  | { readonly kind: 'paint'; readonly city: string; readonly surface: number; readonly color: number }
  | { readonly kind: 'drain'; readonly city: string; readonly surface: number }
  /** Soak up an ink stain in a city. */
  | { readonly kind: 'collect'; readonly city: string; readonly stain: number }
  /** Refine all held ink into generic pigment at a studio (index into skeleton.studios). */
  | { readonly kind: 'refine'; readonly city: string; readonly studio: number }
  /** Harvest a wilderness pigment source. */
  | { readonly kind: 'harvest'; readonly source: string }
  /** A stronghold monster was defeated: mark it and pay its ink. */
  | { readonly kind: 'defeat'; readonly city: string; readonly monster: number; readonly npc?: true }
  | { readonly kind: 'defeatAltarGuard'; readonly city: string; readonly guard: number; readonly npc?: true }
  | { readonly kind: 'restoreAltar'; readonly city: string }
  /** A wilderness monster was defeated: pay its ink; it comes back after a while. */
  | { readonly kind: 'hunt'; readonly monster: string; readonly npc?: true }
  /** Cleanse an ink well whose guards are down: it runs clear for good. */
  | { readonly kind: 'enterInkWell'; readonly well: string }
  | { readonly kind: 'cleanse'; readonly well: string }
  /** The player died here: drop a share of held ink at this spot. */
  | {
      readonly kind: 'death';
      readonly inkBlow?: number;
      readonly inkMonster?: true;
      readonly scene: SceneRef;
      readonly x: number;
      readonly y: number;
      readonly z: number;
    }
  /** Pick the dropped ink back up. */
  | { readonly kind: 'recover' }
  /** Reach a ruin: unlock its crayon (or take pigment if already known). */
  | { readonly kind: 'discover'; readonly ruin: string }
  /** Hand a resident their wish (a recolored house, or the pigment they asked for). */
  /** Take the generic pigment a thriving block's studio has made. */
  | { readonly kind: 'collectStock'; readonly city: string; readonly studio: number }
  /** Plant an ink mark in the wilderness to travel back to. */
  | { readonly kind: 'mark'; readonly x: number; readonly y: number; readonly z: number }
  | { readonly kind: 'unmark'; readonly id: string }
  /** Spend an attribute point. */
  | { readonly kind: 'assign'; readonly attr: Attribute }
  /** An ink tide was held: pay the reward. */
  | { readonly kind: 'tideHeld'; readonly city: string }
  /** Buy the next brush tier. */
  | { readonly kind: 'upgrade'; readonly tool: 'brush' }
  /** Mark a city restored once every block has colour, and pay the reward. */
  | { readonly kind: 'complete'; readonly city: string }
  /** Pay pigment or ink for an action (pushing back an ink tide). Fails if short. */
  | { readonly kind: 'spend'; readonly generic?: number; readonly ink?: number }
  | {
      readonly kind: 'grant';
      readonly generic?: number;
      readonly ink?: number;
      readonly unlock?: readonly number[];
    });

export type PatchResult = { readonly ok: true } | { readonly ok: false; readonly reason: string };

export interface PatchContext {
  playerSite?(): InkSite;
  springNear?(site: InkSite, state: WorldState): InkSite;
  villageNear?(x: number, z: number): string;
  canOccupyWild?(x: number, z: number, radius: number): boolean;
  /** A city's skeleton, or null when the city is unknown. */
  cityOf(city: string): CitySkeleton | null;
  /** A real, reachable altar; absent in rule fixtures that have no altar. */
  altarOf?(city: string): AltarSite | null;
  /** A wilderness pigment source by id, or null. */
  sourceOf(id: string): PigmentSource | null;
  /** A wilderness monster by id as the land is now, or null. */
  wildMonsterOf(id: string): WildMonster | null;
  /** A ruin by id, or null. */
  ruinOf(id: string): Ruin | null;
  /** An ink well by id as the land is now: whether it seeps, and its guards; null if none.
   * (Left out where no wells are in play, as in some tests: then nothing can be cleansed.) */
  inkWellOf?(
    id: string,
  ): { readonly well: InkWell; readonly seeping: boolean; readonly guards: readonly WildMonster[] } | null;
}

const fail = (reason: string): PatchResult => ({ ok: false, reason });
const OK: PatchResult = { ok: true };

/** Start the studio clock when the last drained surface regains colour. */
function markThriving(
  state: WorldState,
  city: string,
  skel: CitySkeleton,
  states: Uint8Array,
  chunk: number,
): void {
  const saved = state.cities.get(city)!;
  if ((saved.stockFrom[chunk] ?? -1) >= 0) return;
  if (coloredRatio(states, skel.surfaces, chunk) < TUNING.blocks.thrivingAt) return;
  saved.stockFrom[chunk] = state.clock;
}

/** After a surface gains colour: the first time its block reaches 有色, pay experience and
 * the block milestones (first block ever; the city's 5th, 10th, ... block). */
function blockMilestones(
  state: WorldState,
  city: string,
  surfaces: readonly SurfaceInfo[],
  states: Uint8Array,
  coloredOnce: Uint8Array,
  chunk: number,
  reward = true,
): void {
  if (state.cities.get(city)?.peaceful) return;
  if (coloredOnce[chunk] || coloredRatio(states, surfaces, chunk) < TUNING.blocks.coloredAt) return;
  coloredOnce[chunk] = 1;
  if (!reward) return;
  const g = state.growth;
  g.xp += XP.blockColored;
  milestone(g, 'first-block', MILESTONES.firstBlockColored);
  const count = coloredOnce.reduce((a, b) => a + b, 0);
  if ((MILESTONES.cityBlocks as readonly number[]).includes(count))
    milestone(g, `city:${city}:blocks:${count}`, MILESTONES.cityBlocksPoint);
}

/** Free colour around a fallen monster's post: the nearest
 * drained surfaces go back to their original colour, with the same experience and block
 * rewards as restoring them by brush. */
function release(
  state: WorldState,
  city: string,
  skel: CitySkeleton,
  states: Uint8Array,
  coloredOnce: Uint8Array,
  x: number,
  z: number,
  rule: { readonly radius: number; readonly max: number },
  reward = true,
): void {
  const freed = releaseAround(skel.surfaces, states, x, z, rule);
  const chunks = new Set<number>();
  for (const i of freed) {
    states[i] = ORIGINAL;
    if (reward) state.growth.xp += XP.surface;
    chunks.add(skel.surfaces[i]!.chunk);
  }
  for (const c of chunks) {
    blockMilestones(state, city, skel.surfaces, states, coloredOnce, c, reward);
    markThriving(state, city, skel, states, c);
  }
}

function observerAction(patch: Patch): boolean {
  switch (patch.kind) {
    case 'baptize': case 'enterInkWell': case 'chooseFaction':
    case 'occupyWild': case 'drain': case 'overrun': case 'residentArrived':
    case 'captureVillage': case 'rescueInvader': case 'replenishNpc':
    case 'startCounterattack': case 'finishCounterattack':
      return true;
    case 'infectNpc': case 'defeatNpc': return !patch.byPlayer;
    case 'defeat': case 'defeatAltarGuard': case 'hunt': case 'defeatInfected': case 'defeatReborn': return !!patch.npc;
    default: return false;
  }
}

export function fallenId(p: Patch): string | undefined {
  switch (p.kind) {
    case 'hunt': return 'wild:' + p.monster;
    case 'defeat': return p.city + ':guard:' + p.monster;
    case 'defeatAltarGuard': return p.city + ':altar:' + p.guard;
    case 'rescueInvader': return p.city + ':' + p.wave + ':' + p.slot + ':' + (p.waveStart ?? 0);
    case 'defeatInfected': return p.person;
    case 'defeatReborn': case 'paintInkPool': return p.pool;
    default: return undefined;
  }
}
export function applyPatch(state: WorldState, patch: Patch, ctx: PatchContext): PatchResult {
  if (state.observing && !observerAction(patch)) return fail('请先在村庄祭坛或野外墨泉选择阵营');
  const r = applyRules(state, patch, ctx);
  if (r.ok) {
    const id = fallenId(patch);
    if (id && patch.fall && patch.kind !== 'paintInkPool') {
      const old = state.inkPools.get(id);
      const type = patch.kind === 'hunt' ? ctx.wildMonsterOf(patch.monster)?.type :
        patch.kind === 'defeat' ? ctx.cityOf(patch.city)?.monsters[patch.monster]?.type :
        patch.kind === 'defeatAltarGuard' ? ALTAR_GUARDS[patch.guard] : old?.type;
      const person = patch.kind === 'defeatInfected' ? patch.person : old?.person;
      state.inkPools.set(id, { ...patch.fall, type: type ?? 0, since: state.clock,
        spring: ctx.springNear?.(patch.fall, state) ?? patch.fall, ...(person ? { person } : {}) });
    }
    unlockWeapons(state);
  }
  return r;
}

/** Weapons whose unlock condition is met now and are not owned yet; adds them. */
export function unlockWeapons(state: WorldState): string[] {
  const restored = [...state.cities.values()].filter((c) => c.completed).length;
  const level = levelOf(state.growth.xp);
  const fresh: string[] = [];
  for (const w of WEAPONS) {
    if (state.inventory.weapons.includes(w.key)) continue;
    const u = w.unlock;
    const met =
      u.kind === 'start' ||
      (u.kind === 'milestone' && state.growth.milestones.includes(u.id)) ||
      (u.kind === 'level' && level >= u.level) ||
      (u.kind === 'restored' && restored >= u.count);
    if (met) fresh.push(w.key);
  }
  state.inventory.weapons.push(...fresh);
  return fresh;
}

function applyRules(state: WorldState, patch: Patch, ctx: PatchContext): PatchResult {
  const inv = state.inventory;
  switch (patch.kind) {
    case 'chooseFaction': {
      if (patch.altar === undefined && !state.observing) return fail('请到村庄祭坛变更身份');
      const site = ctx.playerSite?.() ?? state.player;
      if (!site) return fail('出生位置还未就绪，请再试一次');
      if (patch.altar !== undefined) {
        const altar = ctx.altarOf?.(patch.altar);
        if (!altar || site.scene.kind !== 'city' || site.scene.id !== patch.altar || !atTravelAltar(altar, site))
          return fail('请站到祭坛上变更身份');
        const layout = ctx.cityOf(patch.altar);
        if (!layout) return fail('村庄不存在');
        cityStates(state, patch.altar, layout);
        const village = state.cities.get(patch.altar)!;
        const faction = village.peaceful || village.completed ? 'villager' : 'ink';
        if (patch.faction !== faction)
          return fail(faction === 'ink' ? '这里是墨池，只能洗礼为墨怪' : '这里是祭坛，只能洗礼为村民');
      }
      state.observing = false;
      state.infectedAt = patch.faction === 'ink' ? (state.infectedAt ?? {
        scene: site.scene, x: site.x, y: site.y, z: site.z,
      }) : null;
      return OK;
    }
    case 'occupyWild': {
      const rule = TUNING.occupation;
      if (!rule.enabled) return fail('野外抽色已关闭');
      const old = state.wildOccupations.get(patch.area);
      const existing = old?.clearedAt === undefined ? old : undefined;
      if (old?.clearedAt !== undefined && occupationAmount(old, state.clock) > 0)
        return fail('这里正在恢复颜色');
      const radius = existing?.radius ?? rule.radius;
      if (
        !Number.isFinite(patch.x) || !Number.isFinite(patch.z) ||
        ctx.canOccupyWild?.(patch.x, patch.z, radius) === false
      ) return fail('这里不是可占领的野外');
      if (existing && (existing.x !== patch.x || existing.z !== patch.z))
        return fail('占领区域不能移动');
      const members = [...new Set(patch.members)];
      if (!existing && !members.includes(patch.area)) return fail('缺少持续驻留的墨怪');
      if (!existing && [...state.wildOccupations.values()].some((a) =>
        (a.clearedAt === undefined || occupationAmount(a, state.clock) > 0) &&
        Math.hypot(a.x - patch.x, a.z - patch.z) <= a.radius))
        return fail('这里已被墨怪占领');
      if (!members.length || members.length > 64 || (!existing && members.length < rule.monsters))
        return fail('驻留墨怪不足');
      for (const id of members) {
        const m = ctx.wildMonsterOf(id);
        if (
          !m || !wildMonsterBack(state, id) || Math.hypot(m.x - patch.x, m.z - patch.z) > radius + 24 ||
          (wellOfGuard(id) && (state.cleansed.has(wellOfGuard(id)!) || state.heldWells.has(wellOfGuard(id)!)))
        ) return fail('这里没有这些墨怪');
      }
      const combined = [...new Set([...(existing?.members ?? []), ...members])];
      if (combined.length > 64) return fail('这个区域的墨怪太多');
      for (const [id, a] of state.wildOccupations)
        if (a.clearedAt !== undefined && occupationAmount(a, state.clock) === 0)
          state.wildOccupations.delete(id);
      state.wildOccupations.set(patch.area,
        existing ? { ...existing, members: combined }
          : { x: patch.x, z: patch.z, radius, startedAt: state.clock, members: combined });
      return OK;
    }
    case 'grant': {
      for (const c of patch.unlock ?? []) if (!PALETTE[c]?.paintable) return fail(`未知颜色 ${c}`);
      if (patch.generic) inv.generic = Math.max(0, inv.generic + patch.generic);
      if (patch.ink) inv.ink = Math.max(0, inv.ink + patch.ink);
      for (const c of patch.unlock ?? []) if (!state.unlocked.includes(c)) state.unlocked.push(c);
      return OK;
    }
    case 'upgrade': {
      const next = BRUSH_TIERS[inv.brushTier + 1];
      if (!next?.cost) return fail('笔刷已经是最好的了');
      if (inv.generic < next.cost.generic) return fail(`颜料不够（需要 ${next.cost.generic}）`);
      if (inv.ink < next.cost.ink) return fail(`墨不够（需要 ${next.cost.ink}）`);
      inv.generic -= next.cost.generic;
      inv.ink -= next.cost.ink;
      inv.brushTier += 1;
      return OK;
    }
    case 'defeatReborn': {
      return fail('墨迹不再生成怪物，请刷新游戏');
    }
    case 'paintInkPool': {
      return fail('战斗墨迹无法转换为村民');
    }
    case 'hunt': {
      const m = ctx.wildMonsterOf(patch.monster);
      if (!m) return fail('这里没有墨怪');
      if (!wildMonsterBack(state, m.id)) return fail('已经打败了');
      // a cleansed well has no guards any more
      const kept = wellOfGuard(m.id);
      if (kept && (state.cleansed.has(kept) || state.heldWells.has(kept))) return fail('这里没有墨怪');
      state.hunted.set(m.id, state.clock);
      if (kept && patch.npc) {
        const site = ctx.inkWellOf?.(kept);
        if (site?.seeping && site.guards.some(g => g.id === m.id) && site.guards.every(g => !wildMonsterBack(state, g.id)))
          state.heldWells.add(kept);
      }
      for (const [id, a] of state.wildOccupations) {
        if (!a.members.includes(m.id)) continue;
        const members = a.members.filter((id) => id !== m.id);
        state.wildOccupations.set(id, {
          ...a, members, ...(members.length ? {} : { clearedAt: state.clock }),
        });
      }
      if (!patch.npc) inv.ink += ENEMIES[m.type]?.ink ?? 0;
      if (!patch.npc) state.growth.xp += XP.monster;
      return OK;
    }
    case 'enterInkWell': {
      const site = ctx.inkWellOf?.(patch.well);
      if (!site?.seeping || state.cleansed.has(patch.well)) return fail('这里没有涌动的墨泉');
      if (state.heldWells.has(patch.well)) return fail('墨泉已被村民封锁');
      if (state.infectedAt) return fail('已经是墨怪了');
      const { x, y, z } = site.well;
      state.observing = false;
      state.infectedAt = { scene: { kind: 'wild' }, x, y, z };
      return OK;
    }
    case 'cleanse': {
      if (state.heldWells.has(patch.well)) return fail('墨泉已被村民封锁');
      const found = ctx.inkWellOf?.(patch.well);
      if (!found) return fail('这里没有墨泉');
      if (state.cleansed.has(found.well.id)) return fail('已经净化过了');
      if (!found.seeping) return fail('墨泉已经干了');
      const standing = found.guards.filter((g) => wildMonsterBack(state, g.id)).length;
      if (standing) return fail(`还有 ${standing} 只墨怪守着墨泉`);
      const W = TUNING.combat.wells;
      state.cleansed.set(found.well.id, state.clock);
      inv.ink += W.ink;
      inv.generic += W.pigment;
      state.growth.xp += XP.wellCleansed;
      return OK;
    }
    case 'infectNpc':
    case 'defeatNpc': {
      const previous = state.infectedPeople.get(patch.person);
      if (previous?.lost) return fail('这名感染者已被击败');
      if (previous?.defeated && state.clock - (previous.returnedAt ?? 0) < 3) return fail('村民正在恢复');
      if (!previous || previous.defeated) {
        // Explicit infection remains distinct from a combat death.
        state.infectedPeople.set(patch.person, { ...patch.site, since: state.clock,
          ...(patch.kind === 'defeatNpc' ? { fallenHuman: true as const, home: patch.home ?? patch.site, defeated: true, lost: true as const } : {}) });
        if (patch.byPlayer && state.infectedAt)
          state.infectedAt = { ...state.infectedAt, kills: (state.infectedAt.kills ?? 0) + 1, infections: infectionCount(state.infectedAt) + 1 };
      }
      return OK;
    }
    case 'replenishNpc': {
      const slot = state.infectedPeople.get(patch.person);
      if (!slot?.fallenHuman || !slot.lost || state.clock - (slot.since ?? state.clock) < NPC_REPLENISH_SECONDS)
        return fail('人口补充尚未就绪');
      const home = slot.home ?? slot;
      const city = home.scene.kind === 'city' ? home.scene.id : ctx.villageNear?.(home.x, home.z);
      const saved = city ? state.cities.get(city) : undefined;
      if (!saved || !(saved.peaceful || saved.completed)) return fail('此处不由明澜控制');
      if (state.player && Math.hypot(state.player.x - home.x, state.player.z - home.z) < NPC_REPLENISH_DISTANCE)
        return fail('玩家附近不补充人口');
      state.infectedPeople.set(patch.person, { x: home.x, y: home.y, z: home.z,
        scene: home.scene, defeated: true, returnedAt: state.clock });
      return OK;
    }
    case 'residentArrived': {
      const record = state.infectedPeople.get(patch.person);
      if (!record?.defeated || record.lost || record.returnedAt !== patch.returnedAt) return fail('无效的归家记录');
      if (record.returnFrom) {
        const { returnFrom, ...arrived } = record;
        state.infectedPeople.set(patch.person, arrived);
      }
      return OK;
    }
    case 'defeatInfected': {
      const person = state.infectedPeople.get(patch.person);
      if (!person) return fail('没有这名感染者');
      if (person.defeated) return fail('已经打败了');
      const { returnedAt, returnFrom, ...fallen } = person;
      state.infectedPeople.set(patch.person, { ...fallen, defeated: true, lost: true });
      return OK;
    }
    case 'overrun': {
      if (patch.person !== 'player' && state.infectedPeople.get(patch.person)?.defeated &&
          !state.infectedPeople.get(patch.person)?.fallenHuman)
        return fail('感染源已被打败');
      const site = patch.person === 'player' ? state.infectedAt : state.infectedPeople.get(patch.person);
      if (!site || !sameScene(site.scene, patch.site.scene) || site.x !== patch.site.x || site.z !== patch.site.z) return fail('此处没有感染源');
      state.inkAreas.set(areaKey(site), site);
      return OK;
    }
    case 'baptize': {
      const layout = !state.cities.has(patch.city) && ctx.cityOf(patch.city);
      if (layout) cityStates(state, patch.city, layout);
      const village = state.cities.get(patch.city);
      if ((!state.observing && !state.infectedAt) || !(village?.peaceful || village?.completed))
        return fail('只有正常村庄的祭坛可以洗礼');
      state.observing = false;
      state.infectedAt = null;
      return OK;
    }
    case 'death': {
      if (state.infectedAt) state.infectedAt = loseInkGrowth(state.infectedAt);
      else loseHumanGrowth(state.growth);
      const lost = Math.floor(inv.ink * TUNING.combat.deathInkShare);
      inv.ink -= lost;
      state.drop = { scene: patch.scene, x: patch.x, y: patch.y, z: patch.z, ink: lost };
      return OK;
    }
    case 'recover': {
      if (!state.drop) return fail('没有掉落的墨');
      inv.ink += state.drop.ink;
      state.drop = null;
      return OK;
    }
    case 'spend': {
      const g = Math.max(0, patch.generic ?? 0);
      const k = Math.max(0, patch.ink ?? 0);
      if (inv.generic < g) return fail('颜料不足');
      if (inv.ink < k) return fail('墨不足');
      inv.generic -= g;
      inv.ink -= k;
      return OK;
    }
    case 'discover': {
      const r = ctx.ruinOf(patch.ruin);
      if (!r) return fail('这里没有遗迹');
      if (state.discovered.includes(r.id)) return fail('已经找到过了');
      state.discovered.push(r.id);
      state.growth.xp += XP.ruinFound;
      if (!state.unlocked.includes(r.color)) state.unlocked.push(r.color);
      else inv.generic += TUNING.structures.ruinPigment;
      if (PAINTABLE.every((c) => state.unlocked.includes(c)))
        milestone(state.growth, 'all-colors', MILESTONES.allColors);
      return OK;
    }
    case 'mark': {
      if (state.marks.length >= TUNING.marks.max)
        return fail(`最多 ${TUNING.marks.max} 个墨迹标记（右键收回一个）`);
      if (inv.generic < TUNING.marks.cost) return fail(`颜料不够（要 ${TUNING.marks.cost}）`);
      inv.generic -= TUNING.marks.cost;
      state.marks.push({ id: `m${state.nextMark++}`, x: patch.x, y: patch.y, z: patch.z });
      return OK;
    }
    case 'unmark': {
      const i = state.marks.findIndex((m) => m.id === patch.id);
      if (i < 0) return fail('没有这个标记');
      state.marks.splice(i, 1);
      return OK;
    }
    case 'assign': {
      if (!ATTRIBUTES.some((a) => a.key === patch.attr)) return fail('没有这个属性');
      if (state.growth.points < 1) return fail('没有属性点');
      state.growth.points -= 1;
      state.growth.attrs[patch.attr] += 1;
      return OK;
    }
    case 'harvest': {
      if (state.infectedAt) return fail('墨怪无法采集颜料');
      const src = ctx.sourceOf(patch.source);
      if (!src) return fail('这里没有颜料');
      if (!sourceReady(state, src.id)) return fail('还没长回来');
      state.harvested.set(src.id, state.clock);
      inv.generic += src.amount;
      inv.ink += src.ink;
      if (PALETTE[src.color]?.paintable && !state.unlocked.includes(src.color))
        state.unlocked.push(src.color);
      if (PAINTABLE.every((c) => state.unlocked.includes(c)))
        milestone(state.growth, 'all-colors', MILESTONES.allColors);
      return OK;
    }
    default:
      break;
  }

  const skel = ctx.cityOf(patch.city);
  if (!skel) return fail('城市不存在');
  const { states, stains, defeated, coloredOnce } = cityStates(state, patch.city, skel);
  if (
    state.cities.get(patch.city)!.peaceful &&
    (patch.kind === 'complete' || patch.kind === 'drain' || patch.kind === 'tideHeld' || patch.kind === 'restoreAltar' || patch.kind === 'defeatAltarGuard')
  )
    return fail('这座村庄未受污染，无需修复或抵御墨潮');

  switch (patch.kind) {
    case 'rescueInvader': {
      if (!Number.isInteger(patch.slot) || patch.slot < 0 || patch.slot >= (patch.wave === 'raid' ? 3 : skel.chunks ** 2 * 16))
        return fail('没有这名入侵者');
      return OK;
    }
    case 'startCounterattack': {
      if (!canStartCounterattack(state, patch.city)) return fail('本次反攻未就绪');
      if (!Number.isInteger(patch.gate) || patch.gate < 0 || patch.gate >= 16) return fail('无效的出征入口');
      state.cities.get(patch.city)!.counterattack = { at: state.clock, mode: patch.mode, gate: patch.gate };
      return OK;
    }
    case 'finishCounterattack': {
      const trial = state.cities.get(patch.city)!.counterattack;
      if (!trial || trial.finished) return fail('没有进行中的反攻');
      trial.finished = true;
      return OK;
    }
    case 'captureVillage': {
      const saved = state.cities.get(patch.city)!;
      const site = state.infectedPeople.get(patch.person);
      const altar = ctx.altarOf?.(patch.city);
      if (!(saved.peaceful || saved.completed) || !patch.person.startsWith('resident:') ||
          !site || site.occupationClaimed || (site.defeated && !site.fallenHuman) || site.since === undefined || state.clock - site.since > 15 ||
          site.since <= (saved.restoredAt ?? -1) || !altar || !inInfectionArea(altar, site) || !state.inkAreas.has(areaKey(site)))
        return fail('村庄中心仍有守卫');
      state.infectedPeople.set(patch.person, { ...site, occupationClaimed: true });
      saved.peaceful = false;
      saved.completed = false;
      // Keep settlement history: surviving residents do not change faction on capture.
      saved.altarGuards = 0;
      saved.stockFrom.fill(-1);
      states.fill(DRAINED);
      defeated.fill(0);
      return OK;
    }
    case 'defeatAltarGuard': {
      const saved = state.cities.get(patch.city)!;
      if (saved.completed) return fail('村庄已经恢复');
      if (!ctx.altarOf?.(patch.city)) return fail('这里没有祭坛大本营');
      const type = ALTAR_GUARDS[patch.guard];
      if (!Number.isInteger(patch.guard) || type === undefined) return fail('没有这名驻守墨怪');
      if (!liberation(skel, saved).unlocked) return fail('先清除至少 50% 的村庄墨怪');
      const bit = 1 << patch.guard;
      if ((saved.altarGuards ?? 0) & bit) return fail('已经打败了');
      saved.altarGuards = (saved.altarGuards ?? 0) | bit;
      if (!patch.npc) {
        inv.ink += ENEMIES[type]!.ink;
        state.growth.xp += XP.monster;
      }
      return OK;
    }
    case 'restoreAltar':
    case 'complete': {
      // the town is restored once, for everyone; the reward is each player's own (in a server
      // world everyone who was there when it happened gets theirs)
      const saved = state.cities.get(patch.city)!;
      const restored = `city:${patch.city}:restored`;
      const previouslyRewarded = state.growth.milestones.includes(restored);
      if (saved.completed && previouslyRewarded) return fail('这座城已经恢复了');
      if (patch.kind === 'restoreAltar') {
        if (saved.completed) return fail('祭坛已经恢复');
        if (!ctx.altarOf?.(patch.city)) return fail('这里没有祭坛大本营');
        const progress = liberation(skel, saved);
        if (!progress.unlocked) return fail('先清除至少 50% 的村庄墨怪');
        if (!progress.captured) return fail('先击败祭坛大本营的全部驻守墨怪');
        // The seal releases the whole village. Keep the player's graffiti, and do not
        // pay hundreds of individual surface/monster rewards for this single action.
        for (let i = 0; i < states.length; i++) if (states[i] === DRAINED) states[i] = ORIGINAL;
        defeated.fill(1);
        stains.fill(1);
        coloredOnce.fill(1);
        for (let i = 0; i < saved.stockFrom.length; i++) if (saved.stockFrom[i]! < 0) saved.stockFrom[i] = state.clock;
        saved.tide.wave = null;
      } else if (!saved.completed) {
        const blocks = blockStates(states, skel.surfaces, skel.chunks);
        if (!blocks.every((b) => b === 'colored' || b === 'thriving')) return fail('还有街区没有颜色');
      }
      saved.restoredAt ??= state.clock;
      saved.completed = true;
      if (previouslyRewarded) return OK;
      inv.generic += TUNING.city.completeReward.generic;
      inv.ink += TUNING.city.completeReward.ink;
      state.growth.xp += XP.cityRestored;
      milestone(state.growth, restored, MILESTONES.cityRestored);
      inv.glider = true;
      return OK;
    }
    case 'tideHeld': {
      inv.generic += TUNING.tide.reward.generic;
      inv.ink += TUNING.tide.reward.ink;
      state.growth.xp += XP.tideHeld;
      milestone(state.growth, 'first-tide', MILESTONES.firstTideHeld);
      return OK;
    }
    case 'defeat': {
      const m = skel.monsters[patch.monster];
      if (!m) return fail('没有这只墨怪');
      if (defeated[patch.monster]) return fail('已经打败了');
      defeated[patch.monster] = 1;
      if (!patch.npc) inv.ink += ENEMIES[m.type]?.ink ?? 0;
      if (!patch.npc) state.growth.xp += XP.monster;
      release(state, patch.city, skel, states, coloredOnce, m.x, m.z, TUNING.release.monster, !patch.npc);
      return OK;
    }
    case 'collectStock': {
      const s = skel.studios[patch.studio];
      if (!s) return fail('画室不存在');
      const saved = state.cities.get(patch.city)!;
      const from = studioStockSince(coloredRatio(states, skel.surfaces, s.chunk), saved.stockFrom[s.chunk]);
      if (from < 0) return fail('这个街区还没有繁荣');
      const period = TUNING.economy.studioStockSeconds;
      const made = Math.min(TUNING.economy.studioStockCap, Math.floor((state.clock - from) / period));
      if (made < 1) return fail('还没有新的颜料');
      inv.generic += made;
      saved.stockFrom[s.chunk] = made >= TUNING.economy.studioStockCap ? state.clock : from + made * period;
      return OK;
    }
    case 'collect': {
      if (!skel.stains[patch.stain]) return fail('墨渍不存在');
      if (stains[patch.stain]) return fail('已经擦掉了');
      stains[patch.stain] = 1;
      inv.ink += TUNING.economy.inkPerStain;
      return OK;
    }
    case 'refine': {
      if (!skel.studios[patch.studio]) return fail('画室不存在');
      if (!studioOpen(skel, states, patch.studio)) return fail('画室还没开门');
      const made = Math.floor(inv.ink / TUNING.economy.inkPerGeneric);
      if (made === 0) return fail(`墨不够（需要 ${TUNING.economy.inkPerGeneric}）`);
      inv.ink -= made * TUNING.economy.inkPerGeneric;
      inv.generic += made;
      return OK;
    }
    default:
      break;
  }

  const info = skel.surfaces[patch.surface];
  if (!info) return fail('表面不存在');
  if (patch.kind !== 'drain' && standingMonsters(skel, defeated, info.chunk).length)
    return fail('这个街区还有墨怪，先赶走它们');
  const current = states[patch.surface]!;
  switch (patch.kind) {
    case 'drain':
      if (state.cities.get(patch.city)!.completed) return fail('村庄已经恢复，不再失色');
      states[patch.surface] = DRAINED;
      return OK;
    case 'restore': {
      if (current === ORIGINAL) return fail('已经是原色');
      const cost = surfaceCost(info);
      if (inv.generic < cost) return fail('颜料不足');
      inv.generic -= cost;
      states[patch.surface] = ORIGINAL;
      if (current === DRAINED) state.growth.xp += XP.surface;
      blockMilestones(state, patch.city, skel.surfaces, states, coloredOnce, info.chunk);
      if (current === DRAINED) markThriving(state, patch.city, skel, states, info.chunk);
      return OK;
    }
    case 'paint': {
      const def = PALETTE[patch.color];
      if (!def?.paintable) return fail('这种颜色不能涂鸦');
      if (!state.unlocked.includes(patch.color)) return fail('还没有这支蜡笔');
      if (current === graffiti(patch.color)) return fail('已经是这个颜色');
      const cost = surfaceCost(info);
      if (inv.generic < cost) return fail('颜料不足');
      inv.generic -= cost;
      states[patch.surface] = graffiti(patch.color);
      if (current === DRAINED) state.growth.xp += XP.surface;
      blockMilestones(state, patch.city, skel.surfaces, states, coloredOnce, info.chunk);
      if (current === DRAINED) markThriving(state, patch.city, skel, states, info.chunk);
      return OK;
    }
  }
}
