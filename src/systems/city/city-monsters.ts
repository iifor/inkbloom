// Street guards, the altar garrison and counterattacks on defended settlements.
import * as THREE from 'three';
import { NPC_REPLENISH_SECONDS, NPC_REPLENISH_DISTANCE } from '@/world/infection';
import { enemyIndex, ENEMIES } from '@/content/enemies';
import { makeBody, type PhysicsWorld } from '@/engine/physics/world';
import type { GameContext } from '@/game/types';
import { worldRef } from '@/game/types';
import { MonsterGroup } from '@/systems/combat/monsters';
import { type CityLayout, groundAt } from '@/world/city/layout';
import { hashInts } from '@/world/math/hash';
import { cityNav } from '@/world/nav/grids';
import { monsterAccents } from '@/world/monster-accents';
import { ALTAR_GUARDS, liberation } from '@/world/city/liberation';
import { travelAltar } from '@/world/city/travel-altar';
import { COUNTERATTACK, livingPopulation, partySize, type Counterattack } from '@/world/counterattack';
import { CounterattackTrial, safeCounterattackSpawn } from '@/systems/combat/counterattack-trial';
import { findPath } from '@/world/nav/path';
import { worded } from '@/world/wording';

/** Every third raider is a weasel, the rest blots: the old three-strong raid, repeated. */
const raiderType = (slot: number): number => enemyIndex(slot % 3 === 1 ? 'weasel' : 'blot');

export class CityMonsters {
  private reinforceIn = 0;
  readonly group: MonsterGroup;
  private readonly release: () => void;
  private readonly blockAccents = new Map<number, number[]>();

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
        accents: this.accentsOf(m.chunk),
      });
    });
  }

  /** Match each guard's accents to the local buildings. */
  private accentsOf(chunk: number): number[] {
    let c = this.blockAccents.get(chunk);
    if (!c) {
      c = monsterAccents(
        this.layout.surfaces.filter((s) => s.chunk === chunk && s.kind !== 'ground').map((s) => s.color),
      );
      this.blockAccents.set(chunk, c);
    }
    return c;
  }

  private defeat(i: number, byNpc: boolean, at: { x: number; y: number; z: number }): void {
    const city = this.layout.id;
    const saved = this.ctx.state.cities.get(city);
    const wasLocked = saved && !liberation(this.layout, saved).unlocked;
    const result = this.ctx.apply({
      kind: 'defeat', fall: { ...at, scene: worldRef(this.ctx.scenes.active.ref) }, city, monster: i,
      ...(byNpc ? { npc: true } : {}),
    });
    if (result.ok && wasLocked && !this.ctx.state.infectedAt && liberation(this.layout, saved).unlocked)
      this.ctx.events.emit('toast', { text: '村里的墨怪打退一半了，去祭坛，那里还守着几只', seconds: 5 });
  }

  /** The raid this village would face now; the world fixes the real number when it starts. */
  private expectedRaid(): number {
    const w = this.ctx.wilderness;
    return partySize(livingPopulation(this.ctx.state, this.layout.id, this.layout.residents.length,
      w && ((x, z) => w.townAt(x, z, 8)?.cityId)));
  }

  /** Raiders stand in rows of three across the gate. */
  private raidSpots(gateIndex: number, size: number): THREE.Vector3[] {
    const { layout } = this, gate = layout.gates[gateIndex];
    if (!gate) return [];
    const x = layout.ox + (gate.ix + 0.5) * layout.cell, z = layout.oz + (gate.iz + 0.5) * layout.cell;
    const rows = Math.ceil(size / 3);
    return Array.from({ length: size }, (_, i) => {
      const across = (i % 3 - 1) * 1.1, along = (Math.floor(i / 3) - (rows - 1) / 2) * 1.4;
      const px = x + (gate.dir % 2 ? across : along), pz = z + (gate.dir % 2 ? along : across);
      return new THREE.Vector3(px, groundAt(layout, px, pz) + 0.05, pz);
    });
  }

  private safeRaidSpots(spots: THREE.Vector3[], size: number): boolean {
    return spots.length === size && spots.every((p, i) => {
      const enemy = ENEMIES[raiderType(i)]!;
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
          this.ctx.events.emit('toast', {
            text: worded(this.ctx.state, {
              villager: cleared ? '进村的墨怪都打退了' : '进村的墨怪退走了',
              ink: cleared ? '进村的那几具墨身没了动静' : '进村的那几具墨身离开了',
              traveller: cleared ? '进村的墨怪都倒下了' : '进村的墨怪离开了',
            }),
            seconds: 4,
          });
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
      const size = this.expectedRaid();
      for (let n = 0; n < layout.gates.length; n++) {
        const gate = (first + n) % layout.gates.length, spots = this.raidSpots(gate, size);
        if (this.safeRaidSpots(spots, size) &&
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
    const size = this.raid.size ?? COUNTERATTACK.size;
    const spots = this.raidSpots(this.raid.gate, size);
    if (!this.safeRaidSpots(spots, size)) return;
    const waveStart = Math.floor(this.raid.at);
    for (let i = 0; i < spots.length; i++) {
      const fallen = `${layout.id}:raid:${i}:${waveStart}`;
      if (this.ctx.state.inkPools.has(fallen) || this.ctx.state.rescueHomes.has(fallen)) continue;
      this.group.spawn(raiderType(i), spots[i]!, {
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
          accents: [0, 1, 3, 4, 7],
          onDefeat: (npc, at) => {
            const result = this.ctx.apply({
              kind: 'defeatAltarGuard', fall: { ...at, scene: worldRef(this.ctx.scenes.active.ref) },
              city: this.layout.id,
              guard: i,
              ...(npc ? { npc: true } : {}),
            });
            if (result.ok && !this.ctx.state.infectedAt && liberation(this.layout, saved).captured)
              this.ctx.events.emit('toast', {
                text: '祭坛边的墨怪都打退了，回到祭坛长按 E 修好它，让村里人回家',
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
