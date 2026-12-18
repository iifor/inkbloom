// The infinite wilderness streams chunks, owns the collision world shared with towns,
// and hosts local wildlife, landmarks and the guardians of ink wells.
import { perfCounter } from '@/game/perf-counters';
import type { Trail } from '@/world/wilderness/paths';
import { choosePlayerSpawn } from '@/world/wilderness/player-spawn';
import { springsNear } from '@/world/wilderness/landmarks';
import { landingFor } from '@/systems/dungeon/trail';
import { inkWellInChunk, inkWellsNear, WELL_POOL_RADIUS } from '@/world/wilderness/ink-wells';
import * as THREE from 'three';
import { SEASONS } from '@/content/seasons';
import { TUNING } from '@/content/tuning';
import { makeBody, PhysicsWorld } from '@/engine/physics/world';
import { fromGeometryData, GeometryBuilder } from '@/engine/render/geometry-builder';
import { makeInkMaterial, shared } from '@/engine/render/ink-material';
import { countrysideSites } from '@/world/wilderness/countryside';
import { CountrysideProps } from './countryside';
import { RiverBoats } from './river-boats';
import { disposeTree } from '@/engine/resources';
import type { GameContext, GameScene } from '@/game/types';
import { calendarAt, calendarClock, evergreenness, grassCoverAt, seasonBlend } from '@/world/climate/calendar';
import { coastalWarmth } from '@/world/climate/temperature';
import { villageLawnKind } from '@/world/city/lawn';
import { chunkKey, generateWildChunkSteps } from '@/world/wilderness/chunk';
import { waterCurrentsOf } from '@/world/wilderness/water-current';
import { buildTerrainSteps, addChunkColliders } from './build-chunk';
import { spawnWalkSurface } from './build-spawn-circle';
import { WildTrees } from './wild-trees';
import { setBatchOrigin } from './batch-origin';
import { WildScenery } from './wild-scenery';
import { WildMonsterCamps } from './wild-monster-camps';
import { WildRuins, buildRuin } from './ruins';
import { WildMarks } from './marks';
import { mountCoastalGate } from './coastal-gate';
import { WildFish } from './fish';
import { Waterweed } from './waterweed';
import { LakeFlora } from './lake-flora';
import { RiverDrift } from './river-drift';
import { RiverSpray } from './river-spray';
import { GrassField } from './grass';
import { LeafLitter } from './leaf-litter';
import { footContact, snowAtFeet } from '@/systems/player/footfall';
import { groundUnder } from '@/systems/audio/footsteps';
import { WildDeer } from './deer';
import { WildAmbientLife } from './ambient-life';
import { habitatAnimals, type LifeSite } from '@/world/wilderness/ambient-life';
import { WildTravellers } from './travellers';
import { WildInkWells } from './ink-wells';
import { WindFlags } from '@/engine/render/wind-flags';
import { lookoutFlag } from './build-landmarks';
import { DistantTerrain } from './distant-terrain';
import { bakeFarmstead, buildFeedTrough, placeFarmstead } from './build-farmstead';
import { Residents, farmPopulation } from '@/systems/city/residents';
import { farmActivities } from '@/world/city/resident-sites';
import type { Homecomings } from '@/world/city/homecoming';
import { peacefulVillage } from '@/world/state';
import { mountFarmDoor } from './farm-door';
import { WildernessWorkerClient } from './wilderness-worker-client';
import type { PrebuiltChunk } from './wilderness-worker';

interface Loaded {
  readonly cx: number;
  readonly cz: number;
  readonly fauna: readonly LifeSite[];
  readonly outings?: readonly LifeSite[];
  readonly trails: readonly Trail[];
  readonly mesh: THREE.Mesh;
  readonly release: (() => void)[];
}

const W = TUNING.world;
/** The velocity texture covers four bands on each axis. */
const RIVER_BAND = 192;
/** Offsets (metres) round a grass tuft that must all be clear of paving, houses and water. */
const LAWN_CLEAR = [
  [0, 0],
  [0.6, 0],
  [-0.6, 0],
  [0, 0.6],
  [0, -0.6],
] as const;
/** Milliseconds a frame spent building the next chunk. */
const BUILD_MS = W.streaming.chunkMs;
/** Total per-frame streaming budget shared across chunk, grass and distant-terrain work. */
const STREAM_BUDGET_MS = 4;

export class WildScene implements GameScene {
  readonly ref = { kind: 'wild' } as const;
  readonly name = '野外';
  readonly root = new THREE.Group();
  readonly physics = new PhysicsWorld(8);
  private readonly material = makeInkMaterial();
  private readonly countryside = new CountrysideProps(this.root, this.material, this.physics);
  private readonly boats: RiverBoats;
  private readonly trees = new WildTrees(this.root);
  private readonly worker: WildernessWorkerClient;
  private readonly landscape: DistantTerrain;
  private readonly households = new Set<Residents>();
  get startupCharactersReady(): boolean {
    const p = this.ctx.player.position;
    const cx = Math.floor(p.x / W.chunkSize), cz = Math.floor(p.z / W.chunkSize);
    for (let dx = -W.loadRadius; dx <= W.loadRadius; dx++)
      for (let dz = -W.loadRadius; dz <= W.loadRadius; dz++)
        if (!this.loaded.has(chunkKey(cx + dx, cz + dz))) return false;
    return this.ambientLife.startupReady && [...this.households].every(household => household.startupReady);
  }
  private readonly loaded = new Map<string, Loaded>();
  private readonly stopCounters = [
    perfCounter('wild chunks loaded', () => this.loaded.size),
    perfCounter('wild chunk building', () => (this.building ? 1 : 0)),
  ];
  /** The chunk being built a little each frame, if any; see update(). */
  private building: {
    readonly key: string;
    readonly cx: number;
    readonly cz: number;
    readonly steps: Generator<void, void, void>;
  } | null = null;
  private lastX = NaN;
  private lastZ = NaN;
  private drainT = 0;
  private cityColours: { id: string; shown: number; target: number }[] = [];
  private readonly scenery: WildScenery;
  readonly monsters: WildMonsterCamps;
  private readonly ruins: WildRuins;
  private readonly marks: WildMarks;
  private readonly disposeCoastalGate: () => void;
  private readonly deer: WildDeer;
  private readonly ambientLife: WildAmbientLife;
  private readonly travellers: WildTravellers;
  private readonly wells: WildInkWells;

  nearbyInkWell() { return this.wells.nearby(); }
  private readonly grass: GrassField;
  private readonly litter: LeafLitter;
  private readonly flags: WindFlags;
  private readonly fish = new WildFish(this.root, (x, z) => this.ctx.renderer.ripple(x, z, false));
  private readonly weed = new Waterweed(this.root);
  private readonly lakeFlora: LakeFlora;
  private readonly riverDrift: RiverDrift;
  /** Towns near by that were laid out when the grass was last laid (see update). */
  private lawns = '';
  private readonly offStroke: () => void;
  private readonly offWaterLand: () => void;
  private readonly offWaterStep: () => void;
  private readonly riverSpray: RiverSpray;
  private readonly riverSurfaceAt: (x: number, z: number) => { x: number; z: number };
  private readonly riverCurrentAt: (x: number, z: number) => { x: number; z: number };
  private birthplace?: ReturnType<typeof choosePlayerSpawn>;

  constructor(
    private readonly ctx: GameContext,
    private readonly homecomings: Homecomings,
    private readonly spawnSeed: number,
  ) {
    this.root.name = 'wild';
    const currents = waterCurrentsOf(ctx.wilderness);
    this.riverSurfaceAt = (x, z) => currents.surfaceAt(x, z);
    this.riverCurrentAt = (x, z) => currents.at(x, z);
    this.riverDrift = new RiverDrift(ctx.wilderness, this.root, this.material);
    this.riverSpray = new RiverSpray(ctx);
    this.worker = new WildernessWorkerClient(ctx.wilderness);
    this.landscape = new DistantTerrain(ctx.wilderness, this.root, this.worker);
    this.physics.ground = spawnWalkSurface(ctx.wilderness);
    this.litter = new LeafLitter(ctx.wilderness, this.root);
    this.grass = new GrassField(
      ctx.wilderness,
      this.root,
      ctx.renderer.camera,
      (x, z) => this.lawnAt(x, z),
      (x, z) => this.countryside.cultivated(x, z),
    );
    this.boats = new RiverBoats(ctx, this.root, this.material, this.physics);
    this.scenery = new WildScenery(ctx, this.material, this.root, this.grass.windMap);
    this.lakeFlora = new LakeFlora(this.root, this.grass.windMap);
    this.flags = new WindFlags(this.root, ctx.wilderness.seed, this.grass.windMap);
    this.monsters = new WildMonsterCamps(ctx, this.physics, this.root, this.material);
    this.ruins = new WildRuins(ctx);
    this.marks = new WildMarks(ctx, this.material, this.root);
    this.disposeCoastalGate = mountCoastalGate(ctx, this.material, this.root, this.physics);
    this.deer = new WildDeer(ctx, this.root, this.material);
    this.ambientLife = new WildAmbientLife(ctx, this.root, this.physics);
    this.travellers = new WildTravellers(ctx, this.root, this.material, this.physics);
    this.wells = new WildInkWells(ctx, this.material, this.root);
    this.offStroke = ctx.events.on('player:stroke', ({ hands, power }) => {
      for (const h of hands) this.riverSpray.impact(h.x, h.z, 0.32 + 0.28 * power);
    });
    this.offWaterStep = ctx.events.on('player:step', ({ side }) => {
      if (ctx.scenes.active !== this) return;
      this.riverSpray.footstep(side);
      this.brushMeadow(side, 0);
    });
    this.offWaterLand = ctx.events.on('player:land', ({ impact, water, surfaceY }) => {
      if (ctx.scenes.active !== this) return;
      if (!water) {
        if (impact > 0.10) this.brushMeadow(0, impact);
        return;
      }
      const { x, z } = ctx.player.position;
      this.riverSpray.land(x, z, Math.min(1, 0.45 + impact), surfaceY);
    });
  }

  leafCoverAt(x: number, z: number): number {
    return this.litter.coverAt(x, z);
  }

  private brushMeadow(side: number, impact: number): void {
    const { player, renderer, wilderness } = this.ctx;
    if (player.waterMode !== 'dry' || player.flying || player.pilotBoat) return;
    const ground = groundUnder(this.ctx, impact ? undefined : side);
    if (ground.snow > 0.15 || (ground.footing !== 'grass' && ground.footing !== 'trail')) return;
    const p = player.position;
    const { x, z } = impact ? p : footContact(p, player.walkYaw, side);
    const y = wilderness.heightAt(x, z);
    if (Math.abs(p.y - y) > 0.28) return;
    const force = Math.min(1, 0.27 + 0.074 * player.speed + 1.42 * impact);
    const now = performance.now() / 1000;
    this.grass.motion.press(x, y, z, now, 0.56 + force * 0.58);
    const flower = this.grass.blossomAt(x, z, 0.47 + force * 0.37);
    if (flower || ground.leaves > 0)
      this.litter.disturb(x, z, player.walkYaw, force, now, renderer.atmosphere.weather, flower);
  }

  spawn(): { pos: THREE.Vector3; yaw: number } {
    if (!this.birthplace) {
      const w = this.ctx.wilderness;
      const p = TUNING.player;
      const body = makeBody(new THREE.Vector3(), p.halfWidth, p.height);
      this.birthplace = choosePlayerSpawn(w, this.spawnSeed, (x, feet, z) => {
        this.ensureAt(x, z);
        body.pos.set(x, feet, z);
        return (
          !this.physics.overlapsBody(body) &&
          !springsNear(w, x, z, 8).some((s) => Math.hypot(s.x - x, s.z - z) <= s.r + 1) &&
          !inkWellsNear(w, x, z, WELL_POOL_RADIUS + 1).length
        );
      }, (town) => peacefulVillage(this.ctx.state, town.cityId));
    }
    const { x, y, z, yaw } = this.birthplace;
    this.ensureAt(x, z);
    return { pos: new THREE.Vector3(x, this.physics.ground?.(x, z) ?? y, z), yaw };
  }

  /**
   * Whether grass grows at (x, z) in a town: on its green ground (the verges either side of
   * the paving, plain ground, grass-coloured yards), and raggedly a little way onto a bare yard
   * where it meets them, but a step clear of paving, houses and water. Only towns already laid
   * out count (nothing is worked out here but the paving map, once a town).
   */
  private lawnAt(x: number, z: number): boolean {
    const e = this.ctx.wilderness.townAt(x, z, 1);
    const l = e && this.ctx.cities.byId(e.cityId);
    if (!l) return false;
    const kind = (px: number, pz: number) => villageLawnKind(l, px, pz);
    let lawn = 0;
    for (const [dx, dz] of LAWN_CLEAR) {
      const k = kind(x + dx, z + dz);
      if (k < 0) return false;
      lawn += k;
    }
    if (kind(x, z) === 1) return true;
    // a bare yard: the green next door creeps over its edge, more where more of it is near
    const ragged = 0.5 + 0.5 * Math.sin(x * 2.3 + z * 1.7) * Math.sin(x * 0.9 - z * 2.9);
    return lawn >= 2 && ragged < (lawn - 1) / 4;
  }

  /** Synchronously build the chunk under a point (used before placing the player). */
  ensureAt(x: number, z: number): void {
    this.load(Math.floor(x / W.chunkSize), Math.floor(z / W.chunkSize));
  }

  /** A transfer can straddle a chunk boundary. Pin every chunk probed this step
   * until the next probe or cancellation; stream() owns all actual construction. */
  private arrival?: Map<string, { cx: number; cz: number }>;

  prepareArrival(x: number, z: number): boolean {
    const cx = Math.floor(x / W.chunkSize);
    const cz = Math.floor(z / W.chunkSize);
    const key = chunkKey(cx, cz);
    this.arrival ??= new Map();
    if (!this.arrival.has(key)) this.arrival.set(key, { cx, cz });
    return this.loaded.has(key);
  }

  clearArrival(): void {
    this.arrival?.clear();
  }

  /** Populate the detailed neighbourhood and the first visual terrain beyond it. */
  async prepareStartup(
    nextFrame: () => Promise<void>,
    progress: (stage: 'terrain' | 'landscape' | 'grass', done: number, total: number) => void,
  ): Promise<void> {
    const p = this.ctx.player.position;
    const cx = Math.floor(p.x / W.chunkSize);
    const cz = Math.floor(p.z / W.chunkSize);
    let done = 0;
    const startupBudget = 8;
    const landscape = () => {
      const { done, total } = this.landscape.startupProgress;
      progress('landscape', done, total);
    };
    progress('terrain', 0, 9);
    for (let dz = -1; dz <= 1; dz++)
      for (let dx = -1; dx <= 1; dx++) {
        const x = cx + dx,
          z = cz + dz;
        if (!this.loaded.has(chunkKey(x, z))) {
          const steps = this.loadSteps(x, z);
          let until = performance.now() + startupBudget;
          while (!steps.next().done) {
            if (performance.now() < until) continue;
            this.landscape.update(p, this.loaded);
            landscape();
            await nextFrame();
            until = performance.now() + startupBudget;
          }
        }
        progress('terrain', ++done, 9);
      }
    do {
      this.landscape.update(p, this.loaded, startupBudget);
      landscape();
      if (!this.landscape.startupReady) await nextFrame();
    } while (!this.landscape.startupReady);
    do {
      this.updateGrass(p, startupBudget);
      const { done, total } = this.grass.preparation;
      progress('grass', done, total);
      if (!this.grass.ready) await nextFrame();
    } while (!this.grass.ready);
    const wells = this.wells.prepare(p);
    let until = performance.now() + startupBudget;
    while (!wells.next().done) {
      if (performance.now() < until) continue;
      await nextFrame();
      until = performance.now() + startupBudget;
    }
  }

  private updateGrass(p: THREE.Vector3, budgetMs?: number): void {
    const phase = calendarAt(calendarClock(this.ctx.state, !!this.ctx.net)).yearPhase;
    const year = seasonBlend(phase);
    const flowers = SEASONS[year.from]!.flowers * (1 - year.t) + SEASONS[year.to]!.flowers * year.t;
    const planet = this.ctx.wilderness.planet;
    const evergreen = planet ? evergreenness(coastalWarmth(planet, p.x, p.z), planet.dryClimate(p.x, p.z)) : 0;
    this.grass.update(p, flowers, grassCoverAt(phase, evergreen), phase, budgetMs);
  }

  private firstStep = true;
  private simulationOnly = false;
  private landscapeFirst = false;

  setFrameMode(first: boolean, simulationOnly: boolean): void {
    this.firstStep = first;
    this.simulationOnly = simulationOnly;
  }

  update(dt: number): void {
    const p = this.ctx.player.position;
    const vx = p.x - this.lastX,
      vz = p.z - this.lastZ;
    const distance = Math.hypot(vx, vz);
    const moving = Number.isFinite(distance) && distance > 0.001;
    this.lastX = p.x;
    this.lastZ = p.z;
    // Catch-up steps still simulate every actor, but cannot restart the streaming budget.
    if (this.firstStep) this.stream(p, moving, distance, vx, vz, dt);
    const t = this.ctx.state.clock;
    if (!this.simulationOnly && this.firstStep) {
      this.trees.update(p);
      this.weed.update(p);
      this.lakeFlora.update(p);
      this.riverDrift.update(t, p);
      this.litter.update(p, this.ctx.renderer.atmosphere.year, snowAtFeet(this.ctx), performance.now() / 1000);
      this.riverSpray.update();
      this.updateRivers(p);
    }
    if (!this.simulationOnly) this.riverSpray.playerWake(dt, vx, vz);
    this.simulate(dt, p, t);
  }

  // Predict at most one more ring. Only the worker prepares these chunks; geometry,
  // colliders and actors still enter the scene at the normal load boundary.
  private prefetchFlight(p: THREE.Vector3, pcx: number, pcz: number, vx: number, vz: number, dt: number): void {
    if (this.worker.inFlightChunks || this.worker.inFlightLandscape || this.arrival?.size) return;
    const lead = (v: number) => THREE.MathUtils.clamp(1.5 * v / dt, -W.chunkSize, W.chunkSize);
    const x = p.x + lead(vx), z = p.z + lead(vz);
    const nextX = Math.floor(x / W.chunkSize), nextZ = Math.floor(z / W.chunkSize);
    if (nextX === pcx && nextZ === pcz) return;
    let best = Infinity, bx = 0, bz = 0;
    for (let cx = nextX - W.loadRadius; cx <= nextX + W.loadRadius; cx++)
      for (let cz = nextZ - W.loadRadius; cz <= nextZ + W.loadRadius; cz++) {
        const ring = Math.max(Math.abs(cx - pcx), Math.abs(cz - pcz));
        if (ring <= W.loadRadius || ring > W.unloadRadius) continue;
        const key = chunkKey(cx, cz);
        if (this.loaded.has(key) || this.building?.key === key || this.worker.hasChunk(key)) continue;
        const d = ((cx + 0.5) * W.chunkSize - x) ** 2 + ((cz + 0.5) * W.chunkSize - z) ** 2;
        if (d < best) { best = d; bx = cx; bz = cz; }
      }
    if (best < Infinity)
      this.worker.requestChunk(bx, bz, this.ctx.state.peacefulVillageChance, this.peacefulOverrides());
  }

  private stream(p: THREE.Vector3, moving: boolean, distance: number, vx: number, vz: number, dt: number): void {
    const pcx = Math.floor(p.x / W.chunkSize);
    const pcz = Math.floor(p.z / W.chunkSize);
    // A fast turn or teleport must not finish a chunk already outside the retained neighbourhood.
    if (
      this.building &&
      !this.arrival?.has(this.building.key) &&
      Math.max(Math.abs(this.building.cx - pcx), Math.abs(this.building.cz - pcz)) > W.unloadRadius
    ) {
      this.building.steps.return();
      this.building = null;
    }
    const streamUntil = performance.now() + STREAM_BUDGET_MS;
    // keep building the chunk under way, a couple of milliseconds a frame
    if (this.building) {
      const until = Math.min(streamUntil, performance.now() + BUILD_MS);
      while (performance.now() < until)
        if (this.building.steps.next().done) {
          this.building = null;
          break;
        }
    }
    if (this.worker.available) {
      this.worker.pruneChunks(
        (cx, cz) => Math.max(Math.abs(cx - pcx), Math.abs(cz - pcz)) <= W.unloadRadius ||
          !!this.arrival?.has(chunkKey(cx, cz)),
      );
      const missing: { cx: number; cz: number; key: string; d: number }[] = [];
      if (this.arrival?.size) for (const [key, { cx, cz }] of this.arrival) {
        if (!this.loaded.has(key) && this.building?.key !== key) missing.push({ cx, cz, key, d: -1 });
      }
      for (let dx = -W.loadRadius; dx <= W.loadRadius; dx++)
        for (let dz = -W.loadRadius; dz <= W.loadRadius; dz++) {
          const cx = pcx + dx;
          const cz = pcz + dz;
          const k = chunkKey(cx, cz);
          if (this.loaded.has(k) || this.building?.key === k || this.arrival?.has(k)) continue;
          const d = dx * dx + dz * dz - (moving ? (0.6 * (dx * vx + dz * vz)) / distance : 0);
          missing.push({ cx, cz, key: k, d });
        }
      if (missing.length) {
        missing.sort((a, b) => a.d - b.d);
        if (!this.building) {
          for (const m of missing) {
            const prebuilt = this.worker.takeChunk(m.key);
            if (prebuilt) {
              this.building = {
                key: m.key,
                cx: m.cx,
                cz: m.cz,
                steps: this.commitPrebuiltSteps(prebuilt),
              };
              const until = Math.min(streamUntil, performance.now() + BUILD_MS);
              while (performance.now() < until)
                if (this.building.steps.next().done) {
                  this.building = null;
                  break;
                }
              break;
            }
          }
        }
        const overrides = this.peacefulOverrides();
        for (const m of missing) {
          if (this.loaded.has(m.key) || this.building?.key === m.key) continue;
          if (!this.worker.requestChunk(m.cx, m.cz, this.ctx.state.peacefulVillageChance, overrides)) break;
        }
      } else if (!this.simulationOnly && this.ctx.player.flying && moving && dt > 0 &&
          distance <= dt * TUNING.player.flyCruiseSpeed * 3 + 0.01 && performance.now() < streamUntil) {
        this.prefetchFlight(p, pcx, pcz, vx, vz, dt);
      }
    } else {
      // then start on the nearest missing chunk
      let best: [number, number] | null = null;
      let bestD = Infinity;
      if (this.arrival?.size) for (const [key, { cx, cz }] of this.arrival) {
        if (this.loaded.has(key) || this.building?.key === key) continue;
        best = [cx, cz];
        bestD = -1;
        break;
      }
      for (let dx = -W.loadRadius; dx <= W.loadRadius; dx++)
        for (let dz = -W.loadRadius; dz <= W.loadRadius; dz++) {
          const cx = pcx + dx;
          const cz = pcz + dz;
          const k = chunkKey(cx, cz);
          if (this.loaded.has(k) || this.building?.key === k) continue;
          // Keep the nearest ring first; within it, put detail in the direction of travel first.
          const d = dx * dx + dz * dz - (moving ? (0.6 * (dx * vx + dz * vz)) / distance : 0);
          if (d < bestD) {
            bestD = d;
            best = [cx, cz];
          }
        }
      if (best && !this.building)
        this.building = {
          key: chunkKey(best[0], best[1]),
          cx: best[0],
          cz: best[1],
          steps: this.loadSteps(best[0], best[1]),
        };
    }
    let removed = 0;
    for (const [key, item] of this.loaded) {
      if (!this.arrival?.has(key) && Math.max(Math.abs(item.cx - pcx), Math.abs(item.cz - pcz)) > W.unloadRadius) {
        this.unload(key, item);
        if (++removed >= W.streaming.unloads) break;
      }
    }
    if (this.simulationOnly) return;
    // Alternate first choice so one expensive build cannot always starve the other.
    const landscapeFirst = this.landscapeFirst;
    for (let i = 0; i < 2; i++) {
      const left = streamUntil - performance.now();
      if (left <= 0) break;
      if ((i === 0) === landscapeFirst) this.landscape.update(p, this.loaded, Math.min(1.5, left));
      else this.updateGrass(p, Math.min(W.grassStreaming.buildMs, left));
      if (i === 0) this.landscapeFirst = !this.landscapeFirst;
    }
  }

  private simulate(dt: number, p: THREE.Vector3, t: number): void {
    this.scenery.update(dt);
    this.countryside.update(this.ctx.state.clock, p);
    this.boats.update(dt);
    this.fish.update(t, p, dt, this.boats.movingHulls);
    if (!this.simulationOnly) {
      const camera = this.ctx.renderer.camera;
      this.flags.update(dt, camera.position, camera.zoom);
    }
    this.monsters.update(dt);
    if (this.firstStep && !this.simulationOnly) this.ctx.dungeons?.updateOverworld();
    this.ruins.update(dt);
    this.deer.update(dt);
    this.ambientLife.update(dt, this.loaded);
    this.travellers.update(dt, this.loaded);
    if (dt > 0 && this.firstStep && !this.simulationOnly) {
      // Both surveys share one allowance, even on frames with extra simulation steps.
      const until = performance.now() + 1;
      this.travellers.prepare(until);
      this.ambientLife.prepare(until);
    }
    this.homecomings.update();
    for (const household of this.households) household.update(dt);
    this.wells.update(dt);
    this.drainT -= dt;
    if (this.drainT <= 0) {
      this.drainT = 0.5;
      this.updateDrain();
      // a town near by newly laid out: its lawns can grow grass now
      const known = this.ctx.wilderness
        .entrancesNear(p.x, p.z, 1)
        .filter((e) => this.ctx.cities.byId(e.cityId))
        .map((e) => e.cityId)
        .join();
      if (known !== this.lawns) {
        this.lawns = known;
        this.grass.invalidate();
      }
    }
    const blend = -Math.expm1(-dt / 1.3);
    this.cityColours.forEach((city, i) => {
      city.shown += (city.target - city.shown) * blend;
      shared.uCities.value[i]!.z = city.shown;
    });
  }

  /** The renderer's table of where the rivers run (for the water's current), redone when the
   * player crosses into another river's lane or another stretch of a few hundred metres. */
  private updateRivers(p: THREE.Vector3): void {
    const x0 = Math.floor(p.x / RIVER_BAND) * RIVER_BAND - RIVER_BAND * 2;
    const z0 = Math.floor(p.z / RIVER_BAND) * RIVER_BAND - RIVER_BAND * 2;
    this.ctx.renderer.setRivers(x0, z0, this.riverSurfaceAt, this.riverCurrentAt);
  }

  /** Push nearby cities' progress into the shader so the wilderness greys around them. */
  updateDrain(): void {
    const p = this.ctx.player.position;
    const near = this.ctx.wilderness
      .entrancesNear(p.x, p.z, 1)
      .sort((a, b) => Math.hypot(a.x - p.x, a.z - p.z) - Math.hypot(b.x - p.x, b.z - p.z))
      .slice(0, TUNING.influence.maxCities);
    this.cityColours = near.map((e, i) => {
      const target = this.ctx.cities.progress(e.cityId);
      const shown = this.cityColours.find(city => city.id === e.cityId)?.shown ?? target;
      shared.uCities.value[i]!.set(e.x, e.z, shown, e.size / 2);
      return { id: e.cityId, target, shown };
    });
    shared.uCityCount.value = near.length;
    shared.uDomainMix.value = 1;
  }

  private peacefulOverrides(): (readonly [string, boolean])[] {
    const out: (readonly [string, boolean])[] = [];
    for (const [id, saved] of this.ctx.state.cities) {
      if (saved.peaceful !== undefined) out.push([id, saved.peaceful]);
    }
    return out;
  }

  /** Load a chunk now, all of it (the player is about to stand there). */
  private load(cx: number, cz: number): void {
    const key = chunkKey(cx, cz);
    if (this.loaded.has(key)) return;
    // already under way: finish that one rather than build the chunk twice
    const prebuilt = this.building?.key === key ? undefined : this.worker.takeChunk(key);
    const steps =
      this.building?.key === key
        ? this.building.steps
        : prebuilt
          ? this.commitPrebuiltSteps(prebuilt)
          : this.loadSteps(cx, cz);
    if (this.building?.key === key) this.building = null;
    while (!steps.next().done);
  }

  /** Commit a chunk whose data, terrain mesh, fauna and countryside sites were built in the worker. */
  private *commitPrebuiltSteps(prebuilt: PrebuiltChunk): Generator<void, void, void> {
    yield* this.commitChunkSteps(
      prebuilt.cx,
      prebuilt.cz,
      prebuilt.chunk,
      prebuilt.fauna,
      prebuilt.sites,
      fromGeometryData(prebuilt.terrain),
      new GeometryBuilder(),
      prebuilt.outings,
      prebuilt.farmPlacements,
    );
  }

  /** Loading a chunk as a sequence of steps, each a millisecond or two. */
  private *loadSteps(cx: number, cz: number): Generator<void, void, void> {
    const chunk = yield* generateWildChunkSteps(this.ctx.wilderness, cx, cz, (id) =>
      peacefulVillage(this.ctx.state, id),
    );
    yield;
    const g = new GeometryBuilder();
    yield* buildTerrainSteps(chunk, this.ctx.wilderness, g);
    const fauna = habitatAnimals(this.ctx.wilderness, chunk);
    const sites = countrysideSites(this.ctx.wilderness, chunk);
    yield* this.commitChunkSteps(cx, cz, chunk, fauna, sites, null, g);
  }

  private *commitChunkSteps(
    cx: number,
    cz: number,
    chunk: PrebuiltChunk['chunk'],
    fauna: PrebuiltChunk['fauna'],
    sites: PrebuiltChunk['sites'],
    prebuiltTerrain: THREE.BufferGeometry | null,
    g: GeometryBuilder,
    outings?: readonly LifeSite[],
    farmPlacements?: PrebuiltChunk['farmPlacements'],
  ): Generator<void, void, void> {
    const key = chunkKey(cx, cz);
    if (this.loaded.has(key)) {
      prebuiltTerrain?.dispose();
      return;
    }
    const group = `chunk:${key}`;
    const release: (() => void)[] = [];
    let mesh: THREE.Mesh | undefined;
    let extrasMesh: THREE.Mesh | undefined;
    let committed = false;
    try {
      addChunkColliders(chunk, this.ctx.wilderness, this.physics, group);
      const bareGround = (x: number, z: number, hw: number, hd: number) => {
        release.push(this.countryside.clearFootprint(x, z, hw, hd));
        this.grass.refreshFootprint(x, z, hw, hd);
      };
      for (const animal of fauna) {
        if (!animal.feeder) continue;
        const { x, z } = animal.feeder;
        buildFeedTrough(g, this.ctx.wilderness, x, z, (min, max) => this.physics.addBox(group, min, max));
        bareGround(x, z, 0.85, 1.45);
      }
      if (chunk.farmstead) {
        yield;
        for (const site of sites) {
          if (site.counter) bareGround(site.x, site.z, 1.65, 1.55);
        }
        for (const b of chunk.farmstead.buildings) bareGround(b.x, b.z, b.hw + 0.65, b.hd + 0.65);
        yield;
        const household = new Residents(
          this.ctx,
          farmPopulation(this.ctx, chunk.farmstead, this.homecomings),
          this.root,
          () => farmActivities(this.ctx.wilderness, chunk, chunk.farmstead!, sites, fauna),
          this.physics,
        );
        this.households.add(household);
        release.push(() => {
          this.households.delete(household);
          household.dispose();
        });
        let index = 0;
        placeFarmstead(
          farmPlacements ?? bakeFarmstead(g, this.ctx.wilderness, chunk.farmstead),
          (min, max, data) => this.physics.addBox(group, min, max, data),
          (door) =>
            release.push(
              mountFarmDoor(
                this.ctx,
                this.root,
                this.material,
                this.physics,
                `${group}:door:${index++}`,
                door,
              ),
            ),
          bareGround,
        );
        yield;
      }
      release.push(this.trees.add(chunk, this.ctx.player.position));
      release.push(this.litter.add(chunk));
      yield;
      for (const l of chunk.lookouts) release.push(this.flags.add(lookoutFlag(l, this.ctx.wilderness)));
      for (const r of chunk.ruins) buildRuin(r, g, this.physics, group);
      release.push(this.boats.addChunk(chunk, sites.filter(site => site.model.startsWith('sea_'))));
      yield;
      release.push(
        this.countryside.add(
          sites,
          group,
          g,
          this.ctx.wilderness.heightAt,
        ),
      );
      yield;
      release.push(this.ruins.add(chunk.ruins));
      const realms = this.ctx.dungeons;
      if (realms) {
        const site = yield* realms.trail.atlas.chunk(cx, cz);
        if (site) {
          const pos = landingFor(site, chunk, this.physics, inkWellInChunk(this.ctx.wilderness, cx, cz));
          if (pos) {
            bareGround(pos.x, pos.z, 2.55, 1.55);
            release.push(realms.mount(this.root, this.ref, site.seed, pos, site));
          } else realms.trail.unavailable(site);
        }
      }
      release.push(this.scenery.add(chunk.sources));
      release.push(this.monsters.add(chunk));
      release.push(this.wells.add(chunk));
      yield;
      release.push(this.fish.add(chunk, this.ctx.wilderness));
      yield;
      release.push(this.weed.add(chunk, this.ctx.wilderness));
      release.push(this.lakeFlora.add(chunk, this.ctx.wilderness));
      yield;
      const origin = { x: chunk.x0, z: chunk.z0 };
      const farm = chunk.farmstead;
      const farmHearthsLit = farm
        ? () => {
            if (farm.refugeFor) {
              const c = this.ctx.state.cities.get(farm.refugeFor);
              if (c && !c.peaceful && !c.completed) return false;
            }
            for (const o of this.ctx.state.wildOccupations.values()) {
              if (Math.hypot(farm.x - o.x, farm.z - o.z) < o.radius + 18) return false;
            }
            return true;
          }
        : undefined;
      mesh = new THREE.Mesh(prebuiltTerrain ?? g.build(origin), this.material);
      setBatchOrigin(mesh, chunk.x0, chunk.z0);
      release.push(this.ctx.renderer.lamps.add(mesh.geometry, farmHearthsLit, origin));
      mesh.name = group;
      this.root.add(mesh);
      if (prebuiltTerrain && g.vertexCount > 0) {
        extrasMesh = new THREE.Mesh(g.build(origin), this.material);
        setBatchOrigin(extrasMesh, chunk.x0, chunk.z0);
        release.push(this.ctx.renderer.lamps.add(extrasMesh.geometry, farmHearthsLit, origin));
        extrasMesh.name = `${group}:props`;
        this.root.add(extrasMesh);
        const owned = extrasMesh;
        release.push(() => {
          owned.geometry.dispose();
          owned.removeFromParent();
        });
      }
      this.loaded.set(key, {
        cx,
        cz,
        mesh,
        release,
        trails: chunk.trails,
        fauna,
        outings,
      });
      if (chunk.trails.length) this.travellers.invalidateRoads();
      committed = true;
    } finally {
      if (!committed) {
        this.physics.removeGroup(group);
        for (const dispose of release) dispose();
        if (mesh) {
          mesh.geometry.dispose();
          mesh.removeFromParent();
        } else {
          prebuiltTerrain?.dispose();
        }
        if (extrasMesh) {
          extrasMesh.geometry.dispose();
          extrasMesh.removeFromParent();
        }
      }
    }
  }

  private unload(key: string, item: Loaded): void {
    this.physics.removeGroup(`chunk:${key}`);
    for (const r of item.release) r();
    item.mesh.geometry.dispose();
    item.mesh.removeFromParent();
    this.loaded.delete(key);
    if (item.trails.length) this.travellers.invalidateRoads();
  }

  get chunkCount(): number {
    return this.loaded.size;
  }

  activate(): void {
    this.grass.motion.clear();
    this.litter.clear();
    this.ctx.renderer.setWildWater(true);
    this.updateDrain();
  }

  dispose(): void {
    for (const stop of this.stopCounters) stop();
    // Closing the generator rolls back anything it registered before its last yield.
    this.building?.steps.return();
    this.building = null;
    this.worker.dispose();
    this.offStroke();
    this.offWaterLand();
    this.offWaterStep();
    for (const [key, item] of [...this.loaded]) this.unload(key, item);
    this.scenery.dispose();
    this.boats.dispose();
    this.monsters.dispose();
    this.marks.dispose();
    this.disposeCoastalGate();
    this.deer.dispose();
    this.ambientLife.dispose();
    this.travellers.dispose();
    this.wells.dispose();
    this.grass.dispose();
    this.litter.dispose();
    this.flags.dispose();
    this.fish.dispose();
    this.weed.dispose();
    this.lakeFlora.dispose();
    this.riverDrift.dispose();
    this.riverSpray.dispose();
    this.trees.dispose();
    this.landscape.dispose();
    this.material.dispose();
    disposeTree(this.root);
  }
}
