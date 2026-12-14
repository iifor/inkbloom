// The only way saved world state changes. Systems build a Patch and call applyPatch; the
// result says whether it happened and why not. Patches carry ids, never amounts: the rules
// here look the amounts up, so a guest in multiplayer cannot claim more than the rules give.
import { TUNING } from '@/content/tuning';
import type { CitySkeleton } from './city/features';
import { XUANMO_SURFACE, MINGLAN_SURFACE } from './city/surfaces';
import { type SceneRef, type WorldState, cityStates, wildMonsterBack } from './state';
import { ENEMIES } from '@/content/enemies';
import { ATTRIBUTES, MILESTONES, XP, type Attribute } from '@/content/progression';
import { levelOf, loseHumanGrowth, milestone } from './progression';
import { WEAPONS } from '@/content/weapons';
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
  /** Record the first visit to a ruin. */
  | { readonly kind: 'discover'; readonly ruin: string }
  /** Plant an ink mark in the wilderness to travel back to. */
  | { readonly kind: 'mark'; readonly x: number; readonly y: number; readonly z: number }
  | { readonly kind: 'unmark'; readonly id: string }
  /** Spend an attribute point. */
  | { readonly kind: 'assign'; readonly attr: Attribute }
  /** Claim a personal reward after the village altar has been restored. */
  | { readonly kind: 'complete'; readonly city: string }
);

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

function observerAction(patch: Patch): boolean {
  switch (patch.kind) {
    case 'baptize': case 'enterInkWell': case 'chooseFaction':
    case 'occupyWild': case 'overrun': case 'residentArrived':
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
    case 'defeatReborn': return p.pool;
    default: return undefined;
  }
}
export function applyPatch(state: WorldState, patch: Patch, ctx: PatchContext): PatchResult {
  if (state.observing && !observerAction(patch)) return fail('请先在村庄祭坛或野外墨泉选择阵营');
  const r = applyRules(state, patch, ctx);
  if (r.ok) {
    const id = fallenId(patch);
    if (id && patch.fall) {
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
          return fail(faction === 'ink' ? '在墨池洗礼只能加入玄墨' : '在祭坛洗礼只能加入明澜');
      }
      state.observing = false;
      state.infectedAt = patch.faction === 'ink' ? (state.infectedAt ?? {
        scene: site.scene, x: site.x, y: site.y, z: site.z,
      }) : null;
      return OK;
    }
    case 'occupyWild': {
      const rule = TUNING.occupation;
      if (!rule.enabled) return fail('野外占领已关闭');
      const old = state.wildOccupations.get(patch.area);
      const existing = old?.clearedAt === undefined ? old : undefined;
      if (old?.clearedAt !== undefined && occupationAmount(old, state.clock) > 0)
        return fail('这片区域的墨域尚未消退');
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
    case 'defeatReborn': {
      return fail('墨迹不再生成怪物，请刷新游戏');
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
        return fail('请前往明澜村庄的祭坛接受洗礼');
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
    case 'discover': {
      const r = ctx.ruinOf(patch.ruin);
      if (!r) return fail('这里没有遗迹');
      if (state.discovered.includes(r.id)) return fail('已经找到过了');
      state.discovered.push(r.id);
      state.growth.xp += XP.ruinFound;
      return OK;
    }
    case 'mark': {
      if (state.marks.length >= TUNING.marks.max)
        return fail(`最多 ${TUNING.marks.max} 个墨迹标记（右键收回一个）`);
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
    default:
      break;
  }

  const skel = ctx.cityOf(patch.city);
  if (!skel) return fail('城市不存在');
  const { states, defeated } = cityStates(state, patch.city, skel);
  if (
    state.cities.get(patch.city)!.peaceful &&
    (patch.kind === 'complete' || patch.kind === 'restoreAltar' || patch.kind === 'defeatAltarGuard')
  )
    return fail('这座村庄处于和平状态，无需修复');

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
      states.fill(XUANMO_SURFACE);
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
      if (state.infectedAt) return fail('仅明澜阵营可以修复祭坛或领取奖励');
      if (saved.completed && previouslyRewarded) return fail('已经领取过解放奖励');
      if (patch.kind === 'restoreAltar') {
        if (saved.completed) return fail('祭坛已经恢复');
        if (!ctx.altarOf?.(patch.city)) return fail('这里没有祭坛大本营');
        const progress = liberation(skel, saved);
        if (!progress.unlocked) return fail('先清除至少 50% 的村庄墨怪');
        if (!progress.captured) return fail('先击败祭坛大本营的全部驻守墨怪');
        // Ownership changes only here. Surface appearance follows that decision.
        saved.completed = true;
        saved.restoredAt ??= state.clock;
        states.fill(MINGLAN_SURFACE);
        defeated.fill(1);
      } else if (!saved.completed) {
        return fail('请先修复祭坛');
      }
      if (previouslyRewarded) return OK;
      inv.ink += TUNING.city.completeReward.ink;
      state.growth.xp += XP.cityRestored;
      milestone(state.growth, restored, MILESTONES.cityRestored);
      inv.glider = true;
      return OK;
    }
    case 'defeat': {
      const m = skel.monsters[patch.monster];
      if (!m) return fail('没有这只墨怪');
      if (defeated[patch.monster]) return fail('已经打败了');
      defeated[patch.monster] = 1;
      if (!patch.npc) inv.ink += ENEMIES[m.type]?.ink ?? 0;
      if (!patch.npc) state.growth.xp += XP.monster;
      return OK;
    }
    default:
      return fail('无法识别的操作');
  }
}
