// Pure proximity-based faction recommendation for observing players.
// Being closer to ink threats recommends joining humans (villager) to push back;
// being closer to human settlements or players recommends joining ink to ambush.
import { TUNING } from '@/content/tuning';
import type { Faction } from './patch';
import { peacefulVillage, savedProgress, type SceneRef, type WorldState } from './state';
import { influenceOf, saturationAt } from './wilderness/drain';
import { townDistance, type Entrance, type Wilderness } from './wilderness/generator';
import { cleansedNear, inkWellInChunk, wellSeeping } from './wilderness/ink-wells';
import { occupationAmount } from './wilderness/occupation';
import { wildMonstersInChunk } from './wilderness/wild-monsters';

export interface FactionPeer {
  readonly faction: Faction;
  readonly x: number;
  readonly z: number;
}

export interface FactionAnchor {
  readonly faction: Faction;
  readonly distance: number;
  readonly label: string;
}

export interface FactionHint {
  /** Closer to ink -> 'villager'; closer to human -> 'ink'. */
  readonly recommended: Faction;
  readonly reason: string;
  readonly human: FactionAnchor | null;
  readonly ink: FactionAnchor | null;
  readonly counts: { readonly villagers: number; readonly inks: number };
}

function planarDistance(
  wilderness: Wilderness,
  from: { readonly x: number; readonly z: number },
  to: { readonly x: number; readonly z: number },
): number {
  const offset = wilderness.planet?.offset(from, to);
  return offset ? Math.hypot(offset.x, offset.z) : Math.hypot(to.x - from.x, to.z - from.z);
}

function townClearance(wilderness: Wilderness, entrance: Entrance, pos: { readonly x: number; readonly z: number }): number {
  const offset = wilderness.planet?.offset(pos, entrance);
  if (!offset) return Math.max(0, townDistance(entrance, pos.x, pos.z));
  const dx = Math.max(Math.abs(offset.x) - entrance.size / 2, 0);
  const dz = Math.max(Math.abs(offset.z) - entrance.size / 2, 0);
  return Math.hypot(dx, dz);
}

function formatDistance(metres: number): string {
  const rounded = Math.round(metres);
  if (rounded < 15) return '附近';
  if (rounded >= 1000) return `${(rounded / 1000).toFixed(1)} 公里`;
  return `${rounded} 米`;
}

/**
 * Evaluate nearby human and ink anchors around an observing player and recommend
 * the opposing faction so gameplay starts close to active conflict.
 */
export function recommendFaction(
  wilderness: Wilderness,
  state: WorldState,
  scene: SceneRef,
  pos: { readonly x: number; readonly z: number },
  peers: readonly FactionPeer[] = [],
): FactionHint {
  let human: FactionAnchor | null = null;
  let ink: FactionAnchor | null = null;
  let villagers = 0;
  let inks = 0;

  const consider = (faction: Faction, distance: number, label: string): void => {
    if (!Number.isFinite(distance) || distance < 0) return;
    if (faction === 'villager') {
      if (!human || distance < human.distance) human = { faction, distance, label };
    } else {
      if (!ink || distance < ink.distance) ink = { faction, distance, label };
    }
  };

  for (const peer of peers) {
    if (peer.faction === 'villager') villagers++;
    else inks++;
    consider(peer.faction, planarDistance(wilderness, pos, peer), peer.faction === 'villager' ? '人类玩家' : '墨怪玩家');
  }

  if (scene.kind === 'city') {
    const saved = state.cities.get(scene.id);
    const friendly = saved?.completed === true || peacefulVillage(state, scene.id);
    consider(
      friendly ? 'villager' : 'ink',
      0,
      saved?.completed ? '已恢复村庄' : friendly ? '和平村庄' : '沦陷村庄',
    );
  }

  const nearbyTowns = wilderness.entrancesNear(pos.x, pos.z, 2);
  for (const town of nearbyTowns) {
    const saved = state.cities.get(town.cityId);
    const friendly = saved?.completed === true || peacefulVillage(state, town.cityId);
    const dist = townClearance(wilderness, town, pos);
    consider(
      friendly ? 'villager' : 'ink',
      dist,
      saved?.completed ? '已恢复村庄' : friendly ? '和平村庄' : '沦陷村庄',
    );
  }

  if (scene.kind === 'wild') {
    for (const occ of state.wildOccupations.values()) {
      if (occupationAmount(occ, state.clock) <= 0) continue;
      consider('ink', Math.max(0, planarDistance(wilderness, pos, occ) - occ.radius), '墨怪占领区');
    }

    for (const site of state.inkAreas.values()) {
      if (site.scene.kind !== 'wild') continue;
      consider('ink', planarDistance(wilderness, pos, site), '墨染区域');
    }

    // Check immediate 3x3 chunks for seeping ink wells and wild monsters when the land is grey.
    const influences = nearbyTowns.map((t) => influenceOf(t, savedProgress(state, t.cityId)));
    const size = TUNING.world.chunkSize;
    const baseCx = Math.floor(pos.x / size);
    const baseCz = Math.floor(pos.z / size);
    const cleansedCenters = cleansedNear(wilderness, pos.x, pos.z, state.cleansed);
    for (let dx = -1; dx <= 1; dx++) {
      for (let dz = -1; dz <= 1; dz++) {
        const cx = baseCx + dx;
        const cz = baseCz + dz;
        const mx = (cx + 0.5) * size;
        const mz = (cz + 0.5) * size;
        const sat = saturationAt(mx, mz, influences, cleansedCenters);
        if (sat >= TUNING.combat.wild.greyBelow) continue;
        const well = inkWellInChunk(wilderness, cx, cz);
        const cleansed = !!(well && state.cleansed.has(well.id));
        if (well && !cleansed && wellSeeping(sat)) {
          consider('ink', planarDistance(wilderness, pos, well), '墨泉');
        }
        for (const monster of wildMonstersInChunk(wilderness, cx, cz, sat, cleansed)) {
          if (state.hunted.has(monster.id)) continue;
          consider('ink', planarDistance(wilderness, pos, monster), '野生墨怪');
        }
      }
    }
  }

  const nearestHuman = human as FactionAnchor | null;
  const nearestInk = ink as FactionAnchor | null;

  if (nearestInk && (!nearestHuman || nearestInk.distance <= nearestHuman.distance)) {
    const distText = formatDistance(nearestInk.distance);
    const where = distText === '附近' ? `附近有${nearestInk.label}` : `距${nearestInk.label} ${distText}`;
    return {
      recommended: 'villager',
      reason: `${where} · 推荐成为人类迎战`,
      human: nearestHuman,
      ink: nearestInk,
      counts: { villagers, inks },
    };
  }

  if (nearestHuman) {
    const distText = formatDistance(nearestHuman.distance);
    const where = distText === '附近' ? `附近有${nearestHuman.label}` : `距${nearestHuman.label} ${distText}`;
    return {
      recommended: 'ink',
      reason: `${where} · 推荐成为墨怪潜伏`,
      human: nearestHuman,
      ink: nearestInk,
      counts: { villagers, inks },
    };
  }

  return {
    recommended: 'villager',
    reason: '自由探索后定下身份，也可前往祭坛或墨泉洗礼',
    human: null,
    ink: null,
    counts: { villagers, inks },
  };
}
