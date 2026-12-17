import { readFile } from 'node:fs/promises';
import { Group } from 'three';
import { GLTFLoader } from 'three/examples/jsm/loaders/GLTFLoader.js';
import { describe, expect, it, vi } from 'vitest';
import { sharedGltfLoader } from '@/engine/render/gltf-loader';
import { TUNING } from '@/content/tuning';
import { npcBattles } from '@/systems/combat/npc-combat';
import { WellGarrison } from '@/systems/wilderness/well-garrison';
import { modelForResident, residentInfo, successorSeed } from '@/systems/figures/resident-models';
import { applyPatch } from '@/world/patch';
import { NPC_REPLENISH_SECONDS } from '@/world/infection';
import { layoutCache, worldPatchContext } from '@/world/net/patch-context';
import { placeOf, validPatch } from '@/world/net/validate';
import { applyFix } from '@/world/net/fix';
import { cityStates, createWorldState, deserializeWorld, garrisonPost, serializeWorld, wellGuardStanding } from '@/world/state';
import { createWilderness } from '@/world/wilderness/generator';
import { inkWellsNear, wellGarrisonSize, wellGuards } from '@/world/wilderness/ink-wells';
import { chunkMinglanInfluence } from '@/world/wilderness/wild-monsters';
import { headless } from './support/headless';

const w = createWilderness(4242);
const xuanmo = (): number => 0;
const ctx = worldPatchContext(w, layoutCache(w), xuanmo);
const well = inkWellsNear(w, 0, 0, 2500).find((x) => chunkMinglanInfluence(w, x.cx, x.cz, xuanmo) < TUNING.combat.wild.frontierBelow)!;
const relief = TUNING.combat.wells.relief;

function heldState() {
  const state = createWorldState('t', w.seed);
  for (const g of wellGuards(w, well, chunkMinglanInfluence(w, well.cx, well.cz, xuanmo)))
    expect(applyPatch(state, { kind: 'hunt', monster: g.id, npc: true }, ctx).ok).toBe(true);
  expect(state.heldWells.has(well.id)).toBe(true);
  return state;
}

describe('well guards die for good', () => {
  it('a fallen guard stays down until relief arrives from the villages', () => {
    const state = heldState();
    const fell = { kind: 'wellGuardFell', well: well.id, guard: 0 } as const;
    expect(applyPatch(state, fell, ctx).ok).toBe(true);
    expect(wellGuardStanding(state, garrisonPost(well.id, 0))).toBe(false);
    expect(applyPatch(state, fell, ctx).ok).toBe(false);
    expect(applyPatch(state, { ...fell, guard: wellGarrisonSize(well) }, ctx).ok).toBe(false);
    // the loss is kept by the save, and by the server's fix
    expect(deserializeWorld(serializeWorld(state)).garrisonLosses.get(garrisonPost(well.id, 0))).toBe(state.clock);
    const peer = createWorldState('t', w.seed);
    applyFix(peer, { garrisonLosses: [[garrisonPost(well.id, 0), 5], ['constructor', 1]] });
    expect([...peer.garrisonLosses]).toEqual([[garrisonPost(well.id, 0), 5]]);
    state.clock += relief;
    expect(wellGuardStanding(state, garrisonPost(well.id, 0))).toBe(true);
    expect(applyPatch(state, fell, ctx).ok).toBe(true);
  });

  it('losing the whole garrison loses the well, and its monsters come back', () => {
    const state = heldState();
    state.observing = false;
    const size = wellGarrisonSize(well);
    for (let i = 0; i < size; i++) {
      expect(state.heldWells.has(well.id)).toBe(true);
      expect(applyPatch(state, { kind: 'wellGuardFell', well: well.id, guard: i, byPlayer: true }, ctx).ok).toBe(true);
    }
    expect(state.heldWells.has(well.id)).toBe(false);
    expect(state.garrisonLosses.size).toBe(0);
    expect(applyPatch(state, { kind: 'wellGuardFell', well: well.id, guard: 0 }, ctx).ok).toBe(false);
    state.clock += TUNING.combat.wildRespawnSeconds;
    expect(applyPatch(state, { kind: 'cleanse', well: well.id }, ctx).ok).toBe(false);
  });

  it('is checked from the network and placed at the well', () => {
    const fell = { kind: 'wellGuardFell', well: well.id, guard: 3 } as const;
    expect(validPatch(fell)).toEqual(fell);
    expect(validPatch({ ...fell, guard: 1.5 })).toBeNull();
    expect(validPatch({ ...fell, guard: -1 })).toBeNull();
    expect(validPatch({ ...fell, well: 'constructor' })).toBeNull();
    const at = placeOf(fell)!;
    expect(Math.hypot(at.x - well.x, at.z - well.z)).toBeLessThan(TUNING.world.chunkSize);
  });

  it('the body is gone after a while, and relief walks in to the empty post', async () => {
    const bytes = await readFile('public/models/kaykit/knight.glb');
    const source = await sharedGltfLoader.parseAsync(bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength), '');
    const loader = vi.spyOn(GLTFLoader.prototype, 'loadAsync').mockResolvedValue(source);
    const h = headless(), root = new Group();
    const spring = { ...well, seed: 0, x: 0, y: 0, z: 0 };
    Object.assign(h.ctx, { wilderness: { heightAt: () => 0, entrancesNear: () => [{ x: 200, z: 0 }] } });
    h.ctx.state.heldWells.add(well.id);
    const applied: unknown[] = [];
    h.ctx.apply = (p) => (applied.push(p), applyPatch(h.ctx.state, p, ctx));
    const team = new WellGarrison(h.ctx, root, spring);
    const tick = (n: number) => {
      for (let i = 0; i < n; i++) {
        h.ctx.state.clock += 0.1;
        team.update(0.1);
      }
    };
    try {
      h.place(200, 0, 200);
      tick(1);
      await vi.waitFor(() => expect(root.children).toHaveLength(5));
      const fighter = [...npcBattles(h.ctx).people][0]!;
      fighter.damage(1e6);
      const index = applied.length ? (applied[0] as { guard: number }).guard : -1;
      expect(applied).toEqual([{ kind: 'wellGuardFell', well: well.id, guard: index }]);
      expect(h.ctx.state.garrisonLosses.has(garrisonPost(well.id, index))).toBe(true);
      tick(30);
      expect(fighter.hp).toBe(0);
      expect(root.children).toHaveLength(5);
      tick(40);
      expect(root.children).toHaveLength(4);
      // not back in the 18 s a stunned guard used to need
      tick(200);
      expect(root.children).toHaveLength(4);
      // relief, sent from the village to the east, walks to the post
      h.ctx.state.clock += relief;
      tick(1);
      expect(root.children).toHaveLength(5);
      const newcomer = root.children[4]!;
      expect(newcomer.position.x).toBeGreaterThan(25);
      tick(200);
      expect(Math.hypot(newcomer.position.x, newcomer.position.z)).toBeLessThan(6);
    } finally {
      team.dispose();
      loader.mockRestore();
    }
  });
});

describe('the dead are replaced by newcomers', () => {
  it('someone new moves into the empty house, walking in from the village edge', () => {
    const h = headless();
    const site = { scene: { kind: 'city' as const, id: 'c0_0' }, x: 0, y: 0, z: 0 };
    cityStates(h.ctx.state, 'c0_0', { chunks: 1, surfaces: [], monsters: [], residents: [] });
    h.ctx.state.cities.get('c0_0')!.peaceful = true;
    h.ctx.state.player = { scene: site.scene, x: 1000, y: 0, z: 0, yaw: 0 };
    const person = 'resident:10';
    const from = { scene: site.scene, x: 40, y: 0, z: 0 };
    for (const generation of [1, 2]) {
      expect(h.ctx.apply({ kind: 'defeatNpc', person, site }).ok).toBe(true);
      h.ctx.state.clock += NPC_REPLENISH_SECONDS;
      expect(h.ctx.apply({ kind: 'replenishNpc', person, from }).ok).toBe(true);
      expect(h.ctx.state.infectedPeople.get(person)).toMatchObject({ generation, movedIn: true, returnFrom: from, defeated: true });
      expect(h.ctx.apply({ kind: 'residentArrived', person, returnedAt: h.ctx.state.clock }).ok).toBe(true);
      expect(h.ctx.state.infectedPeople.get(person)?.returnFrom).toBeUndefined();
      expect(deserializeWorld(serializeWorld(h.ctx.state)).infectedPeople.get(person)?.generation).toBe(generation);
      h.ctx.state.clock += 10;
    }
    // too far off (or another scene) and they simply turn up at the door
    expect(h.ctx.apply({ kind: 'defeatNpc', person, site }).ok).toBe(true);
    h.ctx.state.clock += NPC_REPLENISH_SECONDS;
    expect(h.ctx.apply({ kind: 'replenishNpc', person, from: { ...from, x: 900 } }).ok).toBe(true);
    expect(h.ctx.state.infectedPeople.get(person)?.returnFrom).toBeUndefined();
    expect(validPatch({ kind: 'replenishNpc', person, from })).toEqual({ kind: 'replenishNpc', person, from });
    expect(validPatch({ kind: 'replenishNpc', person, from: { x: 1 } })).toBeNull();
  });

  it('a newcomer looks new but keeps the trade of the house', () => {
    for (let seed = 1000; seed < 1200; seed++) {
      expect(successorSeed(seed, 0)).toBe(seed);
      const next = successorSeed(seed, 1);
      expect(next).not.toBe(seed);
      expect(successorSeed(seed, 2)).not.toBe(next);
      expect(residentInfo(modelForResident(next)).profession).toBe(residentInfo(modelForResident(seed)).profession);
    }
    expect(successorSeed(0xfffffff0, 3)).toBeLessThanOrEqual(0xffffffff);
  });
});
