// Wilderness camps follow loaded terrain chunks. Trees and towers block their routes.
// Well guards return on a timer; other defeated monsters only while an uncleansed well seeps
// nearby. Either can come back while its chunk stays loaded, out of the players' sight.
import * as THREE from 'three';
import { TUNING } from '@/content/tuning';
import type { PhysicsWorld } from '@/engine/physics/world';
import type { GameContext } from '@/game/types';
import { BIOMES } from '@/content/biomes';
import { MonsterGroup } from '@/systems/combat/monsters';
import { shared } from '@/engine/render/ink-material';
import { OccupationWatch, occupationAmount } from '@/world/wilderness/occupation';
import { hashAt } from '@/world/math/hash';
import { monsterAccents } from '@/world/monster-accents';
import { cachedTerrainNav } from '@/world/nav/terrain-cache';
import { wildMonsterBack } from '@/world/state';
import { chunkKey, type WildChunk } from '@/world/wilderness/chunk';
import { inkWellInChunk, wellGuards, wellOfGuard } from '@/world/wilderness/ink-wells';
import {
  chunkMinglanInfluence,
  type WildMonster,
  wildMonstersInChunk,
  occupiedMonsterById,
} from '@/world/wilderness/wild-monsters';
import { worded } from '@/world/wording';
import { wildReturnDelay } from '@/world/wilderness/ink-spread';

export class WildMonsterCamps {
  readonly group: MonsterGroup;
  private readonly release: () => void;
  private readonly chunks = new Map<string, WildChunk>();
  /** Each loaded chunk's monsters, living or not, so the defeated can come back. */
  private readonly natives = new Map<string, WildMonster[]>();
  /** Marking palettes cached by habitat while each chunk is loaded. */
  private readonly colors = new Map<string, readonly number[]>();
  private guardT = 0;
  private readonly blocked = new Set<string>();
  private readonly navigation: ReturnType<typeof cachedTerrainNav>;
  private readonly occupation = new OccupationWatch();

  constructor(
    private readonly ctx: GameContext,
    physics: PhysicsWorld,
    root: THREE.Object3D,
    material: THREE.Material,
  ) {
    this.group = new MonsterGroup(ctx, physics, root, material);
    // a monster another player hunted (in a server world) is gone here too
    this.release = ctx.events.on('patch:applied', ({ patch }) => {
      if (patch.kind === 'hunt') this.group.dismiss(patch.monster);
    });
    const n = TUNING.world.chunkSize / TUNING.world.cellSize;
    const height = (ix: number, iz: number): number => {
      const c = this.chunks.get(chunkKey(Math.floor(ix / n), Math.floor(iz / n)));
      if (c) return c.heights[(iz - c.cz * n) * n + (ix - c.cx * n)]!;
      return ctx.wilderness.heightAt((ix + 0.5) * TUNING.world.cellSize, (iz + 0.5) * TUNING.world.cellSize);
    };
    // towns are off limits: their walls and houses are not in the terrain
    const cell = TUNING.world.cellSize;
    this.navigation = cachedTerrainNav(
      height,
      (ix, iz) =>
        this.blocked.has(`${ix},${iz}`) ||
        ctx.wilderness.townAt((ix + 0.5) * cell, (iz + 0.5) * cell) !== null,
      (x0, z0, x1, z1) => {
        let loaded = true;
        for (let cx = Math.floor(x0 / n); cx <= Math.floor(x1 / n); cx++)
          for (let cz = Math.floor(z0 / n); cz <= Math.floor(z1 / n); cz++)
            if (!this.chunks.has(chunkKey(cx, cz))) loaded = false;
        if (loaded) return;
        return ctx.wilderness.prepareHeights(
          (x0 + 0.5) * cell, (z0 + 0.5) * cell, (x1 + 0.5) * cell, (z1 + 0.5) * cell,
        );
      },
    );
    this.group.nav = this.navigation;
  }

  /** Show a loaded chunk's monsters. Returns a function that removes them again. */
  add(chunk: WildChunk): () => void {
    const key = chunkKey(chunk.cx, chunk.cz);
    this.chunks.set(key, chunk);
    const cell = chunk.cell;
    const mine: string[] = [];
    const block = (x: number, z: number): void => {
      const k = `${Math.floor(x / cell)},${Math.floor(z / cell)}`;
      this.blocked.add(k);
      mine.push(k);
    };
    for (const t of chunk.trees) block(t.x, t.z);
    for (const r of chunk.ruins)
      for (let dx = -10; dx <= 10; dx += cell)
        for (let dz = -10; dz <= 10; dz += cell) block(r.x + dx, r.z + dz);
    // Loaded heights replace the procedural fallback, and trees/towers change obstacles.
    this.navigation.invalidate();

    // Local flowers and minerals carry more weight than the common ground and canopy.
    const biome =
      BIOMES[
        this.ctx.wilderness.biomeAt(
          (chunk.cx + 0.5) * TUNING.world.chunkSize,
          (chunk.cz + 0.5) * TUNING.world.chunkSize,
        )
      ]!;
    const accents = monsterAccents([
      ...chunk.sources.flatMap((s) => [s.color, s.color, s.color]),
      biome.ground,
      biome.treeColor,
    ]);
    this.colors.set(key, accents);
    const minglan = chunkMinglanInfluence(this.ctx.wilderness, chunk.cx, chunk.cz, (c) => this.ctx.cities.progress(c));
    const cleansed = this.ctx.state.cleansed.has(`w${chunk.cx}_${chunk.cz}`) || this.ctx.state.heldWells.has(`w${chunk.cx}_${chunk.cz}`);
    const natives = wildMonstersInChunk(this.ctx.wilderness, chunk.cx, chunk.cz, minglan, cleansed);
    this.natives.set(key, natives);
    const back = this.returning();
    for (const m of natives) if (back(m.id)) this.spawn(m, key);
    for (const a of this.ctx.state.wildOccupations.values())
      for (const id of a.members) {
        if (!id.startsWith(`${key}:`) || this.group.has(id) || !back(id)) continue;
        const m = occupiedMonsterById(this.ctx.wilderness, id);
        if (m) this.spawn(m, key);
      }
    return () => {
      this.group.clear(key);
      this.chunks.delete(key);
      this.natives.delete(key);
      this.colors.delete(key);
      for (const k of mine) this.blocked.delete(k);
      this.navigation.invalidate();
    };
  }

  /** Whether a monster is back, with one well survey per chunk for this pass. */
  private returning(): (id: string) => boolean {
    const { state, wilderness } = this.ctx;
    const delays = new Map<string, number | null>();
    const delay = (id: string) => {
      const chunk = id.slice(0, id.indexOf(':'));
      if (!delays.has(chunk)) delays.set(chunk, wildReturnDelay(wilderness, state, id, c => this.ctx.cities.progress(c)));
      return delays.get(chunk)!;
    };
    return id => wildMonsterBack(state, id, delay);
  }

  private spawn(m: WildMonster, key: string): void {
    // Guards and returning monsters appear only where no player can watch them do it.
    if (wellOfGuard(m.id) || this.ctx.state.hunted.has(m.id)) {
      const radius = TUNING.combat.wells.spawnSafeRadius;
      const p = this.ctx.player.position;
      if (Math.hypot(p.x - m.x, p.z - m.z) < radius ||
          (this.ctx.net && !this.ctx.net.spawnAreaClear?.(m.x, m.z, radius))) return;
    }
    // none in or right by the arena: it is for players fighting each other
    const arena = this.ctx.arena?.site;
    if (arena && Math.hypot(m.x - arena.x, m.z - arena.z) < arena.radius + 25) return;
    const roll = hashAt(this.ctx.state.seed, m.id);
    this.group.spawn(m.type, new THREE.Vector3(m.x, m.y + 0.05, m.z), {
      tag: key,
      key: m.id,
      roamRadius: wellOfGuard(m.id) ? 6 : roll % 4 === 0 ? 56 + roll % 33 : 16 + roll % 13,
      accents: this.colors.get(key),
      onDefeat: (byNpc, pos) => {
        // the ink count on the HUD ticks up: no message
        this.ctx.apply({ kind: 'hunt', monster: m.id, fall: { scene: this.ctx.scenes.active.ref, x: pos.x, y: pos.y, z: pos.z }, ...(byNpc ? { npc: true } : {}) });
      },
    });
  }

  /** Guards whose time away is up come back to their well, and the ink refills the land near seeping wells. */
  private returnGuards(): void {
    const back = this.returning();
    for (const [key, chunk] of this.chunks) {
      for (const m of this.natives.get(key) ?? [])
        if (this.ctx.state.hunted.has(m.id) && !this.group.has(m.id) && back(m.id)) this.spawn(m, key);
      const well = inkWellInChunk(this.ctx.wilderness, chunk.cx, chunk.cz);
      if (!well || this.ctx.state.cleansed.has(well.id) || this.ctx.state.heldWells.has(well.id)) continue;
      const minglan = chunkMinglanInfluence(this.ctx.wilderness, chunk.cx, chunk.cz, (c) =>
        this.ctx.cities.progress(c),
      );
      for (const g of wellGuards(this.ctx.wilderness, well, minglan))
        if (wildMonsterBack(this.ctx.state, g.id) && !this.group.has(g.id)) this.spawn(g, key);
    }
  }

  update(dt: number): void {
    this.group.update(dt);
    this.updateOccupation(dt);
    this.guardT -= dt;
    if (this.guardT <= 0) {
      this.guardT = 3;
      this.returnGuards();
    }
  }

  private updateOccupation(dt: number): void {
    const { state, player, wilderness } = this.ctx;
    const rule = TUNING.occupation;
    const arena = this.ctx.arena?.site;
    const allowed = (x: number, z: number) =>
      !wilderness.townAt(x, z, rule.radius + 4) &&
      (!arena || Math.hypot(x - arena.x, z - arena.z) >= arena.radius + rule.radius + 4);
    const claims = this.occupation.update(dt, this.group.occupants(), state.wildOccupations, state.clock);
    for (const claim of claims) {
      if (!allowed(claim.x, claim.z)) continue;
      const fresh =
        !state.wildOccupations.has(claim.area) ||
        state.wildOccupations.get(claim.area)!.clearedAt !== undefined;
      if (
        this.ctx.apply({ kind: 'occupyWild', ...claim }).ok &&
        fresh &&
        Math.hypot(claim.x - player.position.x, claim.z - player.position.z) < 100
      )
        this.ctx.events.emit('toast', {
          text: worded(state, {
            villager: '墨怪在这一带住下了 · 打退它们，墨就不会再往外漫',
            ink: '这一带的墨脉正在接上',
            traveller: '墨怪聚在这一带，地面正在变黑',
          }),
          seconds: 4,
        });
    }
    const nearest =
      rule.enabled && !this.ctx.arena?.inside
        ? [...state.wildOccupations.values()]
            .map((a) => ({ a, amount: occupationAmount(a, state.clock) }))
            .filter((v) => v.amount > 0)
            .sort(
              (a, b) =>
                Math.hypot(a.a.x - player.position.x, a.a.z - player.position.z) -
                Math.hypot(b.a.x - player.position.x, b.a.z - player.position.z),
            )
            .slice(0, shared.uWildOccupations.value.length)
        : [];
    shared.uWildOccupationCount.value = nearest.length;
    nearest.forEach(({ a, amount }, i) => shared.uWildOccupations.value[i]!.set(a.x, a.z, a.radius, amount));
  }

  dispose(): void {
    this.occupation.clear();
    shared.uWildOccupationCount.value = 0;
    this.release();
    this.group.dispose();
  }
}
