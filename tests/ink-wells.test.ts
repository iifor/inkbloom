import { readFile } from 'node:fs/promises';
import { Group, Vector3 } from 'three';
import { GLTFLoader } from 'three/examples/jsm/loaders/GLTFLoader.js';
import { sharedGltfLoader } from '@/engine/render/gltf-loader';
import { npcBattles } from '@/systems/combat/npc-combat';
import { WellGarrison } from '@/systems/wilderness/well-garrison';
import { ResidentFigure } from '@/systems/figures/kaykit-villager';
import { headless } from './support/headless';
import { describe, expect, it, vi } from 'vitest';
import { TUNING } from '@/content/tuning';
import { applyPatch } from '@/world/patch';
import { layoutCache, worldPatchContext } from '@/world/net/patch-context';
import { placeOf, validPatch } from '@/world/net/validate';
import { applyFix } from '@/world/net/fix';
import { createWorldState, deserializeWorld, serializeWorld } from '@/world/state';
import { minglanInfluenceAt } from '@/world/wilderness/influence';
import { createWilderness } from '@/world/wilderness/generator';
import {
  wellGarrisonSize,
  inkWellById,
  inkWellInChunk,
  inkWellsNear,
  wellGuards,
  wellOfGuard,
} from '@/world/wilderness/ink-wells';
import { chunkMinglanInfluence, wildMonsterById, wildMonstersInChunk } from '@/world/wilderness/wild-monsters';

const w = createWilderness(4242);
const wells = inkWellsNear(w, 0, 0, 2500);
const xuanmoControl = (): number => 0;
const ctx = worldPatchContext(w, layoutCache(w), xuanmoControl);
const well = wells.find((x) => chunkMinglanInfluence(w, x.cx, x.cz, xuanmoControl) < TUNING.combat.wild.frontierBelow)!;

describe('ink wells', () => {
  it('seep around Xuanmo settlements, consistently for all players', () => {
    expect(wells.length).toBeGreaterThan(3);
    for (const x of wells) {
      expect(w.townAt(x.x, x.z, 25)).toBeNull();
      expect(inkWellById(w, x.id)).toEqual(x);
    }
    expect(inkWellInChunk(createWilderness(4242), well.cx, well.cz)).toEqual(well);
    expect(inkWellById(w, 'w9999_9999')).toBeNull();
  });

  it('are guarded while they seep, and the guards are the chunk’s own monsters', () => {
    const guards = wellGuards(w, well, 0);
    expect(guards.length).toBeGreaterThanOrEqual(2);
    const chunk = wildMonstersInChunk(w, well.cx, well.cz, 0);
    for (const g of guards) {
      expect(chunk).toContainEqual(g);
      expect(wellOfGuard(g.id)).toBe(well.id);
      expect(wildMonsterById(w, g.id, 0)).toEqual(g);
      expect(Math.hypot(g.x - well.x, g.z - well.z)).toBeLessThan(10);
    }
    // a cleansed well or a well in Minglan territory has none
    expect(wellGuards(w, well, 0, true)).toEqual([]);
    expect(wellGuards(w, well, 1)).toEqual([]);
    expect(wildMonstersInChunk(w, well.cx, well.cz, 0, true).some((m) => wellOfGuard(m.id))).toBe(false);
  });
});

describe('ink spring occupation', () => {
  it('posts visible guards, intercepts both intruders and returns to station', async () => {
    const bytes = await readFile('public/models/kaykit/knight.glb');
    const source = await sharedGltfLoader.parseAsync(bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength), '');
    const loader = vi.spyOn(GLTFLoader.prototype, 'loadAsync').mockResolvedValue(source);
    const h = headless(), root = new Group();
    Object.assign(h.ctx, { wilderness: { heightAt: () => 0 } });
    const team = new WellGarrison(h.ctx, root, { ...well, seed: 0, x: 0, y: 0, z: 0 });
    const battles = npcBattles(h.ctx);
    const tick = (n: number) => {
      for (let i = 0; i < n; i++) {
        h.ctx.state.clock += 0.05;
        team.update(0.05);
      }
    };
    try {
      h.place(25, 0, 0);
      tick(1);
      await vi.waitFor(() => expect(root.children).toHaveLength(5));
      const posts = root.children.map(p => p.position.clone());
      const gait = vi.spyOn(ResidentFigure.prototype, 'update');
      try {
        root.children[0]!.position.x += 1.4;
        tick(1);
        expect(gait).toHaveBeenCalledWith(0.05, false, 'walk', undefined,
          root.children[0]!.position.distanceToSquared(h.ctx.player.position));
        expect(gait).toHaveBeenCalledWith(0.05, false, 'idle', undefined,
          root.children[1]!.position.distanceToSquared(h.ctx.player.position));
        tick(20);
        expect(root.children[0]!.position.distanceTo(posts[0]!)).toBeLessThan(0.15);
      } finally {
        gait.mockRestore();
      }
      h.place(0, 0, 6);
      const hp = h.combat.hp;
      h.ctx.state.observing = true;
      tick(30);
      expect([...battles.people].every(person => !person.target)).toBe(true);
      expect(h.combat.hp).toBe(hp);
      h.ctx.state.observing = false;
      tick(20);
      expect(h.combat.hp).toBeLessThan(hp);
      h.place(25, 0, 0);
      let hits = 0;
      battles.enemies.add({ position: new Vector3(5, 0, 2), radius: 0.5, physics: h.physics,
        alive: () => hits === 0, damage: () => hits++ });
      tick(100);
      expect(hits).toBe(1);
      tick(120);
      root.children.forEach((p, i) => expect(p.position.distanceTo(posts[i]!)).toBeLessThan(0.15));
    } finally {
      team.dispose();
      loader.mockRestore();
    }
    expect(battles.people.size).toBe(0);
  });

  it('lets the visitor transform once while the spring seeps', () => {
    const state = createWorldState('t', w.seed);
    const enter = { kind: 'enterInkWell', well: well.id } as const;
    expect(validPatch(enter)).toEqual(enter);
    expect(applyPatch(state, enter, worldPatchContext(w, layoutCache(w), () => 1)).ok).toBe(false);
    expect(applyPatch(state, enter, ctx).ok).toBe(true);
    expect(state.observing).toBe(false);
    expect(state.infectedAt).toMatchObject({ x: well.x, z: well.z, scene: { kind: 'wild' } });
    expect(applyPatch(state, enter, ctx).ok).toBe(false);
  });

  it('assigns a persistent garrison when an NPC defeats the last defender', () => {
    const state = createWorldState('t', w.seed);
    const guards = wellGuards(w, well, chunkMinglanInfluence(w, well.cx, well.cz, xuanmoControl));
    for (const guard of guards) {
      expect(state.heldWells.has(well.id)).toBe(false);
      expect(applyPatch(state, { kind: 'hunt', monster: guard.id, npc: true }, ctx).ok).toBe(true);
    }
    expect(deserializeWorld(serializeWorld(state)).heldWells.has(well.id)).toBe(true);
    for (const kind of ['enterInkWell', 'cleanse'] as const)
      expect(applyPatch(state, { kind, well: well.id }, ctx).ok).toBe(false);
    for (const spring of wells) {
      expect(wellGarrisonSize(spring)).toBeGreaterThanOrEqual(5);
      expect(wellGarrisonSize(spring)).toBeLessThanOrEqual(10);
    }
  });
});

describe('cleansing a well', () => {
  it('waits for its guards, then pays once and stops them coming back', () => {
    const state = createWorldState('t', w.seed);
    state.observing = false;
    const blocked = applyPatch(state, { kind: 'cleanse', well: well.id }, ctx);
    expect(blocked.ok).toBe(false);
    const guards = wellGuards(w, well, chunkMinglanInfluence(w, well.cx, well.cz, xuanmoControl));
    for (const g of guards) expect(applyPatch(state, { kind: 'hunt', monster: g.id }, ctx).ok).toBe(true);
    const ink = state.inventory.ink;
    const xp = state.growth.xp;
    expect(applyPatch(state, { kind: 'cleanse', well: well.id }, ctx)).toEqual({ ok: true });
    expect(state.inventory.ink).toBe(ink + TUNING.combat.wells.ink);
    expect(state.growth.xp).toBeGreaterThan(xp);
    expect(state.cleansed.has(well.id)).toBe(true);
    expect(applyPatch(state, { kind: 'cleanse', well: well.id }, ctx).ok).toBe(false);
    // long after, the guards would be back: not at a cleansed well
    state.clock += TUNING.combat.wildRespawnSeconds + 1;
    expect(applyPatch(state, { kind: 'hunt', monster: guards[0]!.id }, ctx).ok).toBe(false);
  });

  it('cannot happen to a well that has dried up, or one that is not there', () => {
    const restored = worldPatchContext(w, layoutCache(w), () => 1);
    const state = createWorldState('t', w.seed);
    expect(applyPatch(state, { kind: 'cleanse', well: well.id }, restored).ok).toBe(false);
    expect(applyPatch(state, { kind: 'cleanse', well: 'w9999_9999' }, ctx).ok).toBe(false);
  });

  it('is checked from the network and placed at its chunk', () => {
    expect(validPatch({ kind: 'cleanse', well: well.id })).toEqual({ kind: 'cleanse', well: well.id });
    expect(validPatch({ kind: 'cleanse', well: 'constructor' })).toBeNull();
    expect(validPatch({ kind: 'cleanse', well: 7 })).toBeNull();
    const at = placeOf({ kind: 'cleanse', well: well.id })!;
    expect(Math.hypot(at.x - well.x, at.z - well.z)).toBeLessThan(TUNING.world.chunkSize);
  });

  it('is kept in the save and set by the server’s fix', () => {
    const state = createWorldState('t', w.seed);
    state.cleansed.set(well.id, 123);
    expect(deserializeWorld(serializeWorld(state)).cleansed.get(well.id)).toBe(123);
    const other = createWorldState('t', w.seed);
    applyFix(other, { cleansed: [[well.id, 456]] });
    expect(other.cleansed.get(well.id)).toBe(456);
    // the server refused it: put back (and so with a refused kill)
    applyFix(other, { cleansed: [[well.id, null]] });
    expect(other.cleansed.has(well.id)).toBe(false);
    other.hunted.set('1,2:50', 9);
    applyFix(other, { hunted: [['1,2:50', null]] });
    expect(other.hunted.has('1,2:50')).toBe(false);
  });

  it('increases Minglan influence only within the cleansed well radius', () => {
    const town = [{ x: well.x, z: well.z, half: 10, progress: 0 }];
    const r = TUNING.combat.wells.bloom;
    expect(minglanInfluenceAt(well.x, well.z, town)).toBe(0);
    expect(minglanInfluenceAt(well.x + 3, well.z, town, [{ x: well.x, z: well.z, r }])).toBe(1);
    expect(minglanInfluenceAt(well.x + r + 1, well.z, town, [{ x: well.x, z: well.z, r }])).toBe(0);
  });
});
