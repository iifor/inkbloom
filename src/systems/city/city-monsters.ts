// A city's monsters: the strongholds guarding drained blocks (saved when defeated) and the
// monsters an ink tide brings (gone when the tide ends).
import * as THREE from 'three';
import { NPC_REPLENISH_SECONDS, NPC_REPLENISH_DISTANCE } from '@/world/infection';
import { enemyIndex, ENEMIES } from '@/content/enemies';
import { TUNING } from '@/content/tuning';
import { makeBody, type PhysicsWorld } from '@/engine/physics/world';
import type { GameContext } from '@/game/types';
import { MonsterGroup } from '@/systems/combat/monsters';
import { blockBounds, depthFrom } from '@/world/city/blocks';
import { standingMonsters } from '@/world/city/features';
import { ROAD_NONE, type CityLayout, groundAt } from '@/world/city/layout';
import { hashInts } from '@/world/math/hash';
import { cityNav } from '@/world/nav/grids';
import { stolenColors } from '@/world/paint/stolen';
import { ALTAR_GUARDS, liberation } from '@/world/city/liberation';
import { travelAltar } from '@/world/city/travel-altar';
import { COUNTERATTACK, type Counterattack } from '@/world/counterattack';
import { CounterattackTrial, safeCounterattackSpawn } from '@/systems/combat/counterattack-trial';
import { findPath } from '@/world/nav/path';

export class CityMonsters {
  private reinforceIn = 0;
  readonly group: MonsterGroup;
  private readonly release: () => void;
  private readonly palettes = new Map<number, number[]>();

  private readonly trial: CounterattackTrial;
  private raid?: Counterattack;
  private raidSpawned = false;
  private raidCheck = 0;

  constructor(
    private readonly ctx: GameContext,
    private readonly layout: CityLayout,
    private readonly defeated: Uint8Array,
    private readonly physics: PhysicsWorld,
    root: THREE.Object3D,
    material: THREE.Material,
  ) {
    this.trial = new CounterattackTrial(ctx, layout.id);
    this.group = new MonsterGroup(ctx, physics, root, material);
    this.group.nav = cityNav(layout);
    // a guard another player defeated (in a server world) leaves here too
    this.release = ctx.events.on('patch:applied', ({ patch }) => {
      if (patch.kind === 'captureVillage' && patch.city === layout.id) this.spawnGarrison();
      if (patch.kind === 'defeat' && patch.city === layout.id)
        this.group.dismiss(`stronghold:${patch.monster}`);
      if (patch.kind === 'defeatAltarGuard' && patch.city === layout.id)
        this.group.dismiss(`altar:${patch.guard}`);
      if (patch.kind === 'rescueInvader' && patch.city === layout.id)
        this.group.dismiss(`${patch.wave}:${patch.slot}`);
    });
    this.spawnGarrison();
  }

  private spawnGarrison(): void {
    const { layout, defeated } = this;
    const captured = [...this.ctx.state.infectedPeople.values()].reduce((latest, slot) =>
      slot.fallenHuman && (slot.scene.kind === 'city' ? slot.scene.id === layout.id :
        this.ctx.wilderness?.townAt(slot.x, slot.z)?.cityId === layout.id)
        ? Math.max(latest, slot.since ?? -Infinity) : latest, -Infinity);
    if (this.ctx.state.clock - captured < NPC_REPLENISH_SECONDS) return;
    layout.monsters.forEach((m, i) => {
      if (defeated[i] || this.group.has(`stronghold:${i}`)) return;
      if (Number.isFinite(captured) && (Math.hypot(this.ctx.player.position.x - m.x, this.ctx.player.position.z - m.z) < NPC_REPLENISH_DISTANCE ||
          (this.ctx.net && !this.ctx.net.spawnAreaClear?.(m.x, m.z, NPC_REPLENISH_DISTANCE)))) return;
      this.group.spawn(m.type, new THREE.Vector3(m.x, groundAt(layout, m.x, m.z) + 0.05, m.z), {
        tag: 'stronghold',
        key: `stronghold:${i}`,
        onDefeat: (byNpc, at) => this.defeat(i, byNpc, at),
        colors: this.colorsOf(m.chunk),
      });
    });
  }

  /** A block's own colours (what its walls and roofs were before the ink), which its
   * monsters wear: they stole them. */
  private colorsOf(chunk: number): number[] {
    let c = this.palettes.get(chunk);
    if (!c) {
      c = stolenColors(
        this.layout.surfaces.filter((s) => s.chunk === chunk && s.kind !== 'ground').map((s) => s.color),
      );
      this.palettes.set(chunk, c);
    }
    return c;
  }

  private defeat(i: number, byNpc: boolean, at: { x: number; y: number; z: number }): void {
    const m = this.layout.monsters[i]!;
    if (
      !this.ctx.apply({ kind: 'defeat', fall: { ...at, scene: this.ctx.scenes.active.ref }, city: this.layout.id, monster: i, ...(byNpc ? { npc: true } : {}) })
        .ok
    )
      return;
    // the kill shows itself (colour bursts back, the ink count ticks up): no message
    if (!this.ctx.state.infectedAt && standingMonsters(this.layout, this.defeated, m.chunk).length === 0)
      this.ctx.events.emit('toast', { text: '墨怪赶走了，可以上色了', seconds: 3 });
  }

  /** Stronghold monsters still standing in a block. */
  standing(chunk: number): number {
    return standingMonsters(this.layout, this.defeated, chunk).length;
  }

  /** Monsters that come in with a tide, on road cells near the edge it enters through. */
  spawnTide(chunk: number, from: number, onDefeat: () => void): void {
    const waveStart = Math.floor(this.ctx.state.clock);
    const { n, cell, roads, ox, oz } = this.layout;
    const bounds = blockBounds(chunk, this.layout);
    const spots: THREE.Vector3[] = [];
    for (let iz = 0; iz < n; iz++)
      for (let ix = 0; ix < n; ix++) {
        if (roads[iz * n + ix] === ROAD_NONE || this.layout.water[iz * n + ix]) continue;
        const x = ox + (ix + 0.5) * cell;
        const z = oz + (iz + 0.5) * cell;
        if (x < bounds.x0 || x >= bounds.x1 || z < bounds.z0 || z >= bounds.z1) continue;
        const depth = depthFrom({ kind: 'ground', chunk, color: 0, area: 0, x, z }, from, bounds);
        if (depth < 18) spots.push(new THREE.Vector3(x, groundAt(this.layout, x, z) + 0.05, z));
      }
    const [lo, hi] = TUNING.combat.tideMonsters;
    const count = lo + Math.floor(Math.random() * (hi - lo + 1));
    const giant = Math.random() < TUNING.combat.giantChance.tide;
    for (let k = 0; k < count && spots.length; k++) {
      const spot = spots.splice(Math.floor(Math.random() * spots.length), 1)[0]!;
      const type =
        giant && k === 0
          ? 'giant'
          : Math.random() < TUNING.combat.spitterChance
            ? 'spitter'
            : Math.random() < TUNING.combat.weaselChance
              ? 'weasel'
              : 'blot';
      // tide monsters come for this block's colour, and already wear it
      this.group.spawn(enemyIndex(type), spot, {
        tag: 'tide',
        key: `tide:${chunk * 16 + k}`,
        onDefeat: (_, at) => {
          this.ctx.apply({ kind: 'rescueInvader', fall: { ...at, scene: this.ctx.scenes.active.ref }, city: this.layout.id, wave: 'tide', waveStart, slot: chunk * 16 + k });
          onDefeat();
        },
        colors: this.colorsOf(chunk),
      });
    }
  }

  clearTide(): void {
    this.group.clear('tide');
  }

  private raidSpots(gateIndex: number): THREE.Vector3[] {
    const { layout } = this, gate = layout.gates[gateIndex];
    if (!gate) return [];
    const x = layout.ox + (gate.ix + 0.5) * layout.cell, z = layout.oz + (gate.iz + 0.5) * layout.cell;
    return Array.from({ length: COUNTERATTACK.size }, (_, i) => {
      const offset = (i - 1) * 1.1;
      const px = x + (gate.dir % 2 ? offset : 0), pz = z + (gate.dir % 2 ? 0 : offset);
      return new THREE.Vector3(px, groundAt(layout, px, pz) + 0.05, pz);
    });
  }

  private safeRaidSpots(spots: THREE.Vector3[]): boolean {
    return spots.length === COUNTERATTACK.size && spots.every((p, i) => {
      const enemy = ENEMIES[enemyIndex(i === 1 ? 'weasel' : 'blot')]!;
      return safeCounterattackSpawn(this.ctx, p) && !this.physics.overlapsBody(makeBody(p, enemy.halfWidth, enemy.height));
    });
  }

  private advanceRaid(dt: number): void {
    this.raid ??= this.trial.take('raid');
    const now = this.ctx.state.clock;
    if (this.raidSpawned && this.raid) {
      const cleared = this.group.living('raid').length === 0;
      if (cleared || this.trial.record?.finished || now - this.raid.at >= COUNTERATTACK.lifetime) {
        this.group.clear('raid');
        this.trial.finish();
        if (this.ctx.scenes.active.ref.kind === 'city' && this.ctx.scenes.active.ref.id === this.layout.id)
          this.ctx.events.emit('toast', { text: cleared ? '这支来袭队伍已被击退' : '这支来袭队伍已撤离', seconds: 4 });
        this.raid = undefined;
        this.raidSpawned = false;
      }
      return;
    }
    this.raidCheck -= dt;
    if (this.raidCheck > 0) return;
    this.raidCheck = 3;
    const { layout } = this;
    if (!this.raid && this.trial.ready && !this.ctx.state.infectedAt) {
      const first = hashInts(layout.seed, 17) % layout.gates.length;
      for (let n = 0; n < layout.gates.length; n++) {
        const gate = (first + n) % layout.gates.length, spots = this.raidSpots(gate);
        if (this.safeRaidSpots(spots) &&
          findPath(this.group.nav!, spots[0]!, layout.square, 1500)) {
          this.trial.request('raid', gate);
          break;
        }
      }
      this.raid = this.trial.take('raid');
    }
    if (!this.raid) return;
    // Recheck after server acknowledgement; a player may have moved into the entrance.
    if (now - this.raid.at >= 30 || this.trial.record?.finished) {
      this.trial.finish(); this.raid = undefined; return;
    }
    const spots = this.raidSpots(this.raid.gate);
    if (!this.safeRaidSpots(spots)) return;
    const waveStart = Math.floor(this.raid.at);
    for (let i = 0; i < spots.length; i++) {
      const fallen = `${layout.id}:raid:${i}:${waveStart}`;
      if (this.ctx.state.inkPools.has(fallen) || this.ctx.state.rescueHomes.has(fallen)) continue;
      this.group.spawn(enemyIndex(i === 1 ? 'weasel' : 'blot'), spots[i]!, {
        tag: 'raid', key: `raid:${i}`,
        onDefeat: (_, at) => this.ctx.apply({ kind: 'rescueInvader', fall: { ...at, scene: { kind: 'city', id: layout.id } },
          city: layout.id, wave: 'raid', waveStart, slot: i }),
        destination: { x: layout.square.x + 3.5, z: layout.square.z }, roamRadius: 24,
      });
    }
    this.raidSpawned = true;
  }

  update(dt: number): void {
    const saved = this.ctx.state.cities.get(this.layout.id);
    if (saved?.completed || saved?.peaceful) {
      this.advanceRaid(dt);
      this.group.clear('stronghold');
      this.group.clear('altar');
      this.group.clear('tide');
      this.group.update(dt);
      return;
    }
    if (this.raid) { this.group.clear('raid'); this.trial.finish(); this.raid = undefined; this.raidSpawned = false; }
    this.reinforceIn -= dt;
    if (this.reinforceIn <= 0) {
      this.reinforceIn = 2;
      this.spawnGarrison();
    }
    const altar = travelAltar(this.layout);
    if (saved && altar && liberation(this.layout, saved).unlocked) {
      ALTAR_GUARDS.forEach((type, i) => {
        const bit = 1 << i;
        if ((saved.altarGuards ?? 0) & bit) {
          this.group.dismiss(`altar:${i}`);
          return;
        }
        if (this.group.has(`altar:${i}`)) return;
        const dx = i === 0 ? 0 : i === 1 ? -1.4 : 1.4;
        this.group.spawn(type, new THREE.Vector3(altar.x + dx, altar.y + 0.24, altar.z + (i ? -1 : 0)), {
          tag: 'altar',
          key: `altar:${i}`,
          colors: [0, 1, 3, 4, 7],
          onDefeat: (npc, at) => {
            const result = this.ctx.apply({
              kind: 'defeatAltarGuard', fall: { ...at, scene: this.ctx.scenes.active.ref },
              city: this.layout.id,
              guard: i,
              ...(npc ? { npc: true } : {}),
            });
            if (result.ok && !this.ctx.state.infectedAt && liberation(this.layout, saved).captured)
              this.ctx.events.emit('toast', {
                text: '大本营已攻下！回到祭坛，长按 E 修复，全村就能恢复颜色',
                seconds: 6,
              });
          },
        });
      });
    }
    this.group.update(dt);
  }

  dispose(): void {
    if (this.raid) this.trial.finish();
    this.release();
    this.group.dispose();
  }
}
