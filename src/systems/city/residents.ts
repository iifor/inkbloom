import { NEWCOMER_SETTLE_SECONDS, npcInfected } from '@/world/infection';
import { perfCounter } from '@/game/perf-counters';
import { startsPeaceful } from '@/world/city/origin';
import { partySize } from '@/world/counterattack';
import { humanMelt, npcInk, recoveryMelt } from '@/systems/figures/ink-transition';
import { combatJobForModel } from '@/content/npc-jobs';
import type { PhysicsWorld } from '@/engine/physics/world';
import { type NpcFighter, inkFighter, populationSurvey } from '@/systems/combat/npc-combat';
import * as THREE from 'three';
import type { AlarmVillage } from '@/systems/combat/village-alarm';
import { npcBattles } from '@/systems/combat/npc-combat';
import { VillageExpedition } from '@/systems/combat/village-expedition';
import { RESIDENT_NAMES } from '@/content/names';
import type { GameContext } from '@/game/types';
import {
  familyKey,
  returnedCount,
  returnTime,
  type Homecomings,
  type ReturningFamily,
} from '@/world/city/homecoming';
import type { Entrance } from '@/world/wilderness/generator';
import { doorFront } from '@/world/city/features';
import { type CityLayout, groundAt } from '@/world/city/layout';
import { hashInts, hashString } from '@/world/math/hash';
import { calendarAt, calendarClock } from '@/world/climate/calendar';
import { coastalWarmth, meanTemperature } from '@/world/climate/temperature';
import { dayHours } from '@/engine/render/daylight';
import type { Farmstead } from '@/world/wilderness/farmsteads';
import { ResidentFigure } from '@/systems/figures/kaykit-villager';
import { NpcVisitors } from '@/systems/figures/npc-visitors';
import { npcSpawnPosition } from '@/systems/figures/npc-walking';
import { NpcAttention, attentionYaw } from '@/world/npc-attention';
import { modelResources } from '@/engine/render/resource-stream';
import {
  loadResident,
  modelForResident,
  successorSeed,
  residentInfo,
  residentMotions,
} from '@/systems/figures/resident-models';

import {
  MAX_ROAM,
  residentReach,
  residentSchedule,
  planOutingSteps,
  residentPose,
  type Neighbourhood,
  type Outing,
  type OutingRequest,
} from '@/world/city/resident-routine';

interface ResidentSpot {
  id?: string;
  since?: number;
  x: number;
  y: number;
  z: number;
  angle: number;
  name: string;
  seed: number;
}

function residentId(spot: ResidentSpot): string {
  return spot.id ?? 'resident:' + spot.seed;
}

function atTownHouse(layout: CityLayout, b: CityLayout['buildings'][number], slot: number) {
  const at = doorFront(b, 1.9 + Math.floor(slot / 2) * 1.4);
  const offset = slot % 2 ? -1.25 : 0.95;
  at.x += Math.cos(b.angle) * offset;
  at.z -= Math.sin(b.angle) * offset;
  return { ...at, y: groundAt(layout, at.x, at.z), angle: b.angle };
}

export function townResidents(layout: CityLayout): ResidentSpot[] {
  const household = new Map<number, number>();
  return layout.residents.map((resident, i) => {
    const slot = household.get(resident.building) ?? 0;
    household.set(resident.building, slot + 1);
    return {
      ...atTownHouse(layout, layout.buildings[resident.building]!, slot),
      name: resident.name,
      seed: (layout.seed >>> 0) + i,
    };
  });
}

function familyMember(farmSeed: number, building: number, slot: number) {
  const seed = hashInts(farmSeed, building, slot);
  return { seed, name: RESIDENT_NAMES[seed % RESIDENT_NAMES.length]! };
}

function resettledFamilies(
  layout: CityLayout,
  families: readonly ReturningFamily[],
  restoredAt: number,
): ResidentSpot[][] {
  // Keep returning families at the same addresses as in existing worlds.
  const reserved = new Set(layout.centralPlots);
  const homes = layout.buildings.filter((b) => !reserved.has(b.id));
  if (!homes.length) homes.push(...layout.buildings);
  homes.sort(
    (a, b) =>
      Math.hypot(a.x - layout.spawn.x, a.z - layout.spawn.z) -
      Math.hypot(b.x - layout.spawn.x, b.z - layout.spawn.z),
  );
  const occupancy = new Map<number, number>();
  return families.map((family, i) => {
    const home = homes[i % homes.length];
    const used = home ? (occupancy.get(home.id) ?? 0) : 0;
    if (home) occupancy.set(home.id, used + family.members);
    return Array.from({ length: family.members }, (_, slot) => {
      const x = layout.square.x + 2 * (slot - 1),
        z = layout.square.z + i * 1.5;
      const pos = home
        ? atTownHouse(layout, home, used + slot)
        : { x, z, y: groundAt(layout, x, z), angle: 0 };
      return {
        ...pos,
        since: returnTime(restoredAt, i),
        ...familyMember(family.farmSeed, family.building, slot),
      };
    });
  });
}

const empty: ResidentSpot[] = [];

function originalPopulation(ctx: GameContext, layout: CityLayout, town: Entrance, moves: Homecomings) {
  let locals: ResidentSpot[] | undefined;
  let returning: ResidentSpot[][] = [];
  let restoredAt: number | null = null;
  let count = -1;
  let present = empty;
  return () => {
    const saved = ctx.state.cities.get(layout.id);
    if (saved?.peaceful || startsPeaceful(ctx.state.seed, layout.id, ctx.state.peacefulVillageChance))
      return (locals ??= townResidents(layout));
    if (!saved || saved.restoredAt === null) return empty;
    const plan = moves.plan(town);
    if (!plan) return empty;
    if (restoredAt !== saved.restoredAt) {
      restoredAt = saved.restoredAt;
      returning = resettledFamilies(layout, plan.families, restoredAt);
      count = -1;
    }
    const arrived = returnedCount(ctx.state.clock, saved.restoredAt, returning.length);
    if (arrived !== count) {
      count = arrived;
      present = returning.slice(0, count).flat();
    }
    return present;
  };
}

export function villagePopulation(ctx: GameContext, layout: CityLayout, town: Entrance, moves: Homecomings) {
  const original = originalPopulation(ctx, layout, town, moves);
  const rescued = new Map<string, ResidentSpot>();
  let size = -1;
  let base: ResidentSpot[] | undefined;
  let combined: ResidentSpot[] = [];
  let localSurvivors: ResidentSpot[] = [];
  const natives = townResidents(layout);
  return () => {
    const ordinary = original();
    const changed = size !== ctx.state.rescueHomes.size;
    if (changed) {
      size = ctx.state.rescueHomes.size;
      for (const id of rescued.keys()) if (!ctx.state.rescueHomes.has(id)) rescued.delete(id);
      for (const [id, home] of ctx.state.rescueHomes) {
        if (home.city !== layout.id || rescued.has(id)) continue;
        const seed = hashInts(layout.seed, hashString(id));
        const building = layout.buildings[seed % layout.buildings.length];
        const pos = building ? atTownHouse(layout, building, seed % 4) :
          { ...layout.spawn, angle: layout.spawn.yaw, y: groundAt(layout, layout.spawn.x, layout.spawn.z) };
        rescued.set(id, { ...pos, seed, id: 'resident:rescued:' + id, since: home.since,
          name: RESIDENT_NAMES[seed % RESIDENT_NAMES.length]! });
      }
    }
    // A native rescued while their town is occupied still returns to their own door.
    const survivors = !ctx.state.cities.get(layout.id)?.peaceful && ctx.state.infectedPeople.size
      ? natives.filter(s => {
        const record = ctx.state.infectedPeople.get(residentId(s));
        return record?.defeated && !record.lost && !ordinary.some(p => residentId(p) === residentId(s));
      }) : empty;
    if (changed || ordinary !== base || survivors.length !== localSurvivors.length ||
        survivors.some((s, i) => localSurvivors[i] !== s)) {
      base = ordinary;
      localSurvivors = survivors;
      combined = [...ordinary, ...survivors, ...rescued.values()];
    }
    return combined;
  };
}

export function farmPopulation(ctx: GameContext, farm: Farmstead, moves: Homecomings) {
  const groups = farm.buildings.map((b, i) =>
    Array.from({ length: b.residents }, (_, slot) => {
      const x = b.x + (slot % 2 ? -1.8 : 1.8);
      const z = b.z + farm.front * (b.hd + 1.3 + Math.floor(slot / 2) * 1.4);
      return {
        x,
        y: ctx.wilderness.heightAt(x, z),
        z,
        angle: farm.front === 1 ? 0 : Math.PI,
        ...familyMember(farm.seed, i, slot),
      };
    }),
  );
  const everyone = groups.flat();
  const town = farm.refugeFor && ctx.cities.entranceOf(farm.refugeFor);
  let present = everyone;
  let count = -1;
  return () => {
    if (!town) return everyone;
    const saved = ctx.state.cities.get(town.cityId);
    if (!saved || saved.restoredAt === null || saved.peaceful) return everyone;
    const plan = moves.plan(town);
    if (!plan) return returnedCount(ctx.state.clock, saved.restoredAt, 1) ? empty : everyone;
    const arrived = returnedCount(ctx.state.clock, saved.restoredAt, plan.families.length);
    if (arrived !== count) {
      count = arrived;
      present = groups.flatMap((group, i) =>
        (plan.order.get(familyKey(farm.buildings[i]!)) ?? Infinity) < arrived ? [] : group,
      );
    }
    return present;
  };
}

function occupation(spot: ResidentSpot) {
  return residentInfo(modelForResident(spot.seed)).profession ?? 'villager';
}

const _viewFrustum = new THREE.Frustum();
const _viewProj = new THREE.Matrix4();
const _actorSphere = new THREE.Sphere();
const RESIDENT_SHADOW_DIST_SQ = 35 * 35;

/** Keep the population deterministic, and only allocate animated models in the player's neighbourhood. */
export class Residents {
  private readonly expedition?: VillageExpedition;
  private readonly alarmVillage?: AlarmVillage;
  private readonly stopSurvey: () => void;
  private readonly fighters = new Map<ResidentSpot, NpcFighter>();
  private actors = new Map<ResidentSpot, ResidentFigure>();
  private wanted = new Set<ResidentSpot>();
  private loading = new Set<ResidentSpot>();
  private failed = new Set<ResidentSpot>();
  private routes = new WeakMap<ResidentSpot, { shift: number; outing: Outing }>();
  private toPlan: ResidentSpot[] = [];
  private inFlight?: Set<ResidentSpot>;
  private localOnly = false;
  private readonly urgentPlans = new Set<ResidentSpot>();
  private planning?: { spot: ResidentSpot; shift: number; urgent: boolean; steps: Generator<void, Outing> };
  private readonly planner = {
    urgent: false,
    advance: (until: number) => {
      this.planPending(until);
      this.planner.urgent = this.urgentPlans.size > 0 || !!this.planning?.urgent;
      return this.hasPlanningWork();
    },
  };
  private area?: Neighbourhood;
  private buildingArea?: Generator<void, Neighbourhood>;
  private refreshIn = 0;
  private calendar = calendarAt(0);
  private daylight = dayHours(this.calendar.declination);
  private patrol = new Set<ResidentSpot>();
  private watchNight?: number;
  private quietNight = false;
  private sheltering = false;
  private spots: ResidentSpot[] = empty;
  private readonly attention = new WeakMap<ResidentSpot, NpcAttention>();
  private readonly visitors: NpcVisitors;
  private readonly stopCounters = [
    perfCounter('town residents', () => this.actors.size),
    perfCounter('resident models loading', () => this.loading.size),
    perfCounter('resident routes to plan', () => this.toPlan.length + (this.planning ? 1 : 0)),
  ];
  constructor(
    private readonly ctx: GameContext,
    private readonly population: () => ResidentSpot[],
    private readonly root: THREE.Object3D,
    private readonly neighbourhood: () => Neighbourhood | Generator<void, Neighbourhood>,
    private readonly physics: PhysicsWorld,
    village?: Pick<AlarmVillage, 'id' | 'altar' | 'contains' | 'outsideDistance'>,
    private readonly visibleGround?: (x: number, z: number) => number,
  ) {
    this.visitors = new NpcVisitors(ctx);
    if (village) this.alarmVillage = {
      ...village, physics,
      wakeDelay: person => this.sleepingSeeds.has(person.voiceSeed) ? 4 + person.voiceSeed % 7 : 0,
      area: () => this.requireArea(),
      gatherPending: () => this.urgentPlans.size > 0 || !!this.planning?.urgent,
      gather: (at, radius, limit) => {
        const ready: { spot: ResidentSpot; fighter?: NpcFighter; d: number }[] = [];
        const missing: { spot: ResidentSpot; d: number }[] = [];
        const rSq = radius * radius;
        const maxSq = (radius + MAX_ROAM + 5) ** 2;
        for (const spot of this.population()) {
          if (npcInfected(ctx.state.infectedPeople, residentId(spot))) continue;
          const fighter = this.fighters.get(spot);
          if (!fighter) {
            const dx = spot.x - at.x,
              dz = spot.z - at.z;
            if (dx * dx + dz * dz > maxSq) continue;
          }
          const time = this.schedule(spot);
          if (!fighter && time.activity !== 'sleep' && this.routes.get(spot)?.shift !== time.shift) {
            const dx = spot.x - at.x,
              dz = spot.z - at.z;
            const d = dx * dx + dz * dz;
            const job = time.activity === 'patrol' ? 'guard' : occupation(spot);
            if (d <= (radius + residentReach(spot.seed, job, time)) ** 2) missing.push({ spot, d });
            continue;
          }
          const pos = fighter?.position ?? this.poseFor(spot, time);
          if (time.activity === 'sleep' && !fighter?.busy && Math.hypot(pos.x - spot.x, pos.z - spot.z) < 1.8)
            this.sleepingSeeds.add(spot.seed);
          const dx = pos.x - at.x,
            dz = pos.z - at.z;
          const d = dx * dx + dz * dz;
          if (d <= rSq) ready.push({ spot, fighter, d });
        }
        // Only urgently plan nearby unplanned residents when ready listeners are short of the limit.
        if (missing.length && (limit === undefined || ready.length < limit)) {
          missing.sort((a, b) => a.d - b.d);
          const cap =
            limit === undefined ? missing.length : Math.min(missing.length, Math.max(8, (limit - ready.length) * 2));
          for (let i = 0; i < cap; i++) {
            const spot = missing[i]!.spot;
            if (this.planning?.spot === spot) this.planning.urgent = true;
            else this.urgentPlans.add(spot);
          }
          this.planner.urgent = true;
          npcBattles(ctx).paths.requestOutings(this.planner);
        }
        if (limit !== undefined && ready.length > limit) {
          ready.sort((a, b) => a.d - b.d);
          ready.length = limit;
        }
        return ready.map((entry) => entry.fighter ?? this.fighterFor(entry.spot));
      },
    };
    if (this.alarmVillage) this.expedition = new VillageExpedition(this.alarmVillage, npcBattles(ctx));
    this.stopSurvey = populationSurvey(ctx,physics,healthy => this.population().some(spot => {
      const p=this.fighters.get(spot)?.position ?? this.poseFor(spot);
      return healthy(residentId(spot),p);
    }));
  }

  private readonly sleepingSeeds = new Set<number>();
  private coldOutdoors = false;

  private schedule(spot: ResidentSpot) {
    return residentSchedule(
      spot.seed,
      this.calendar.day,
      this.calendar.hour,
      this.daylight,
      this.patrol.has(spot),
      this.sheltering,
      this.coldOutdoors,
    );
  }

  private prepareArea(): Neighbourhood | undefined {
    if (this.area) return this.area;
    const source = this.buildingArea ?? this.neighbourhood();
    if (!('next' in source)) return this.area = source;
    const result = source.next();
    this.buildingArea = result.done ? undefined : source;
    if (result.done) this.area = result.value;
    return this.area;
  }

  /** A live responder may need ground or roads before the first routine outing. */
  private requireArea(): Neighbourhood {
    while (!this.area) this.prepareArea();
    return this.area;
  }

  private hasPlanningWork(): boolean {
    return !!this.planning || this.urgentPlans.size > 0 || (!this.inFlight && this.toPlan.length > 0);
  }

  /** Send at most one small batch at a time. Urgent listeners can still be
   * planned locally while the worker is busy, even if they are in the batch. */
  private sendOutings(): boolean {
    const city = this.alarmVillage?.id;
    const cities = this.ctx.cities;
    if (!city || this.localOnly || !cities?.planOutings) return false;
    const spots = this.toPlan.slice(0, 8);
    const requests = spots.map((spot): OutingRequest => {
      const { x, z, seed, angle } = spot;
      const { shift, duration, activity } = this.schedule(spot);
      return { home: { x, z, seed, angle }, job: activity === 'patrol' ? 'guard' : occupation(spot),
        shift, duration, activity, ...(this.coldOutdoors ? { coldOutdoors: true } : {}) };
    });
    const reply = cities.planOutings(city, requests);
    if (!reply) return false;
    const pending = new Set(spots);
    this.inFlight = pending;
    this.toPlan.splice(0, spots.length);
    const finish = (outings: Outing[]) => {
      if (this.inFlight !== pending) return;
      this.inFlight = undefined;
      if (outings.length !== spots.length) {
        this.localOnly = true;
        this.toPlan.unshift(...spots);
        return;
      }
      for (const [i, spot] of spots.entries()) {
        const { shift } = requests[i]!;
        if (!this.spots.includes(spot) || this.schedule(spot).shift !== shift ||
            this.routes.get(spot)?.shift === shift || npcInfected(this.ctx.state.infectedPeople, residentId(spot))) continue;
        this.routes.set(spot, { shift, outing: outings[i]! });
      }
    };
    reply.then(finish, () => finish([]));
    return true;
  }

  /** Long or unreachable trips must not hold a whole frame at the change of a shift. */
  private planPending(until = performance.now() + 1.5): void {
    if (!this.spots.length) {
      this.planning = undefined;
      this.urgentPlans.clear();
      this.toPlan.length = 0;
      return;
    }
    if (this.planning && (!this.spots.includes(this.planning.spot) ||
        npcInfected(this.ctx.state.infectedPeople, residentId(this.planning.spot)) ||
        this.schedule(this.planning.spot).shift !== this.planning.shift ||
        this.routes.get(this.planning.spot)?.shift === this.planning.shift)) this.planning = undefined;
    if (this.planning && !this.planning.urgent && this.urgentPlans.size) {
      // An alarm should not wait behind a long, unrelated outing.
      this.toPlan.unshift(this.planning.spot);
      this.planning = undefined;
    }
    let triedWorker = false;
    do {
      if (!this.planning && (this.urgentPlans.size || this.toPlan.length)) {
        const area = this.prepareArea();
        if (!area) continue;
        const urgent = this.urgentPlans.size > 0;
        if (!urgent) {
          if (this.inFlight || (!triedWorker && this.sendOutings())) return;
          triedWorker = true;
        }
        const spot = urgent ? this.urgentPlans.values().next().value! : this.toPlan.shift()!;
        this.urgentPlans.delete(spot);
        if (!this.spots.includes(spot) || npcInfected(this.ctx.state.infectedPeople, residentId(spot))) continue;
        const time = this.schedule(spot);
        if (this.routes.get(spot)?.shift === time.shift) continue;
        const job = time.activity === 'patrol' ? 'guard' : occupation(spot);
        this.planning = { spot, shift: time.shift, urgent,
          steps: planOutingSteps(area, spot, job, time.shift, time.duration, time.activity, this.coldOutdoors) };
      }
      const pending = this.planning;
      if (!pending) return;
      const result = pending.steps.next();
      if (result.done) {
        this.routes.set(pending.spot, { shift: pending.shift, outing: result.value });
        this.planning = undefined;
      }
    } while (performance.now() < until);
  }

  private poseFor(spot: ResidentSpot, time = this.schedule(spot)) {
    const route = this.routes.get(spot);
    const returnedAt = this.ctx.state.infectedPeople.get(residentId(spot))?.returnedAt;
    const phase = Math.min(time.phase, Math.max(0, this.ctx.state.clock - Math.max(spot.since ?? -Infinity, returnedAt ?? -Infinity)));
    return route?.shift === time.shift ? residentPose(spot, time.activity === 'patrol' ? 'guard' : occupation(spot),
      route.outing, phase, time.duration) : { ...spot, motion: 'idle' as const, task: undefined };
  }

  private recovery(spot: ResidentSpot) {
    const id = residentId(spot);
    const record = this.ctx.state.infectedPeople.get(id);
    // Nobody watched the newcomer's walk in: by now they have long since arrived.
    if (record?.movedIn && record.returnFrom && this.ctx.state.clock - record.returnedAt! > NEWCOMER_SETTLE_SECONDS &&
        !this.fighters.get(spot)?.busy && !this.actors.has(spot) &&
        this.ctx.apply({ kind: 'residentArrived', person: id, returnedAt: record.returnedAt! }).ok)
      return this.ctx.state.infectedPeople.get(id)?.returnFrom;
    return record?.returnFrom;
  }

  private walkHome(spot: ResidentSpot, fighter: NpcFighter, dt: number) {
    const records = this.ctx.state.infectedPeople;
    const id = residentId(spot);
    const record = records.get(id)!;
    const ground = this.visibleGround ?? this.requireArea().ground;
    const heading = fighter.battles.alarms.resumeRoutine(fighter, spot, dt, ground, this.visitors.people);
    const { x, y, z } = fighter.position;
    const origin = record.returnFrom!;
    if (Math.hypot(x - spot.x, z - spot.z) < 1.5) {
      this.ctx.apply({ kind: 'residentArrived', person: id, returnedAt: record.returnedAt! });
    } else if (Math.hypot(x - origin.x, z - origin.z) >= 0.5) {
      records.set(id, { ...record, returnFrom: { scene: origin.scene, x, y, z } });
    }
    return heading;
  }

  /** The seed of whoever lives at `spot` now: a newcomer after a death looks and sounds new. */
  private face(spot: ResidentSpot): number {
    return successorSeed(spot.seed, this.ctx.state.infectedPeople.get(residentId(spot))?.generation);
  }

  private nameOf(spot: ResidentSpot): string {
    const face = this.face(spot);
    return face === spot.seed ? spot.name : RESIDENT_NAMES[hashInts(face, 7) % RESIDENT_NAMES.length]!;
  }

  private modelFor(spot: ResidentSpot) {
    return modelForResident(this.face(spot), this.ctx.wilderness?.planet?.region(spot.x, spot.z)?.name);
  }

  private fighterFor(spot: ResidentSpot): NpcFighter {
    let fighter = this.fighters.get(spot);
    if (fighter) return fighter;
    const pose = this.poseFor(spot);
    const ground = this.requireArea().ground;
    const position = npcSpawnPosition(this.physics, this.recovery(spot) ?? pose, ground);
    fighter = inkFighter(this.ctx, this.physics, position, residentId(spot), undefined, this.modelFor(spot));
    fighter.voiceSeed = this.face(spot);
    fighter.facing = pose.angle;
    this.fighters.set(spot, fighter);
    if (this.alarmVillage) npcBattles(this.ctx).alarms.enrol(fighter, this.alarmVillage, !!this.recovery(spot));
    return fighter;
  }

  get startupReady(): boolean {
    return !this.inFlight && !this.planning && !this.toPlan.length && !this.loading.size &&
      [...this.wanted].every(spot => this.actors.has(spot));
  }

  update(dt: number): void {
    if (typeof window === 'undefined') return;
    const player = this.ctx.player.position;
    this.refreshIn = dt === 0 ? 0 : this.refreshIn - dt;
    const spots = this.population();
    const clock = this.ctx.state.clock;
    this.calendar = calendarAt(calendarClock(this.ctx.state, !!this.ctx.net));
    this.daylight = dayHours(this.calendar.declination);
    const beforeDawn = this.calendar.hour < 12 - this.daylight / 2;
    const night = this.calendar.day - Number(beforeDawn);
    const quietNight = !!this.alarmVillage && (beforeDawn || this.calendar.hour >= 22);
    const weather = this.ctx.renderer?.atmosphere?.weather;
    const storm =
      !!weather &&
      (this.sheltering
        ? weather.rain > 0.14 || weather.snowfall > 0.18 || weather.flash > 0.05
        : weather.rain > 0.28 || weather.snowfall > 0.35 || weather.flash > 0.15);
    const shelterChanged = storm !== this.sheltering;
    this.sheltering = storm;
    const anchor = this.alarmVillage?.altar ?? spots[0];
    const anchorY = anchor ? (spots[0]?.y ?? this.ctx.wilderness?.heightAt(anchor.x, anchor.z) ?? 0) : 0;
    const warmth = anchor ? coastalWarmth(this.ctx.wilderness?.planet, anchor.x, anchor.z) : 0;
    const cold =
      (!!weather && weather.freshSnow >= 0.45) ||
      (!!anchor && meanTemperature(this.calendar.yearPhase, anchorY, warmth) <= 1);
    const coldChanged = cold !== this.coldOutdoors;
    this.coldOutdoors = cold;
    this.visitors.update();
    if (spots !== this.spots || this.refreshIn <= 0 || quietNight !== this.quietNight || shelterChanged || coldChanged) {
      if (spots !== this.spots || this.watchNight !== night) {
        if (this.alarmVillage) {
          const seed = hashInts(this.ctx.state.seed, hashString(this.alarmVillage.id), night);
          const limit = Math.min(10, Math.max(3, Math.ceil(spots.length / 8)));
          const count = 3 + seed % (limit - 2);
          const ranked = spots.map(spot => ({ spot, guard: occupation(spot) === 'guard', rank: hashInts(seed, spot.seed) }))
            .sort((a, b) => Number(b.guard) - Number(a.guard) || a.rank - b.rank)
            .slice(0, count).map(entry => entry.spot);
          this.patrol = new Set(ranked);
        } else {
          const guards = spots.filter(spot => occupation(spot) === 'guard');
          this.patrol = new Set((guards.length ? guards : spots).slice(0, Math.max(1, Math.min(3, Math.ceil(spots.length / 30)))));
        }
        this.watchNight = night;
        this.spots = spots;
      }
      this.quietNight = quietNight;
      this.sleepingSeeds.clear();
      this.refreshIn = 0.35;
      const centre = this.alarmVillage?.altar ?? spots[0];
      if (centre && this.expedition) {
        const active =
          !this.sheltering &&
          this.calendar.hour >= 12 - this.daylight / 2 &&
          this.calendar.hour < 12 + this.daylight / 2;
        const living = spots.reduce((n, s) => npcInfected(this.ctx.state.infectedPeople, residentId(s)) ? n : n + 1, 0);
        this.expedition.update(clock, active && !this.ctx.arena?.inside, centre, partySize(living), (at, count) => {
          const eligible = spots.filter(s => {
            const fighter = this.fighters.get(s);
            return this.schedule(s).activity === 'day' && !npcInfected(this.ctx.state.infectedPeople, residentId(s)) &&
              (!fighter || (fighter.alive && !fighter.busy && fighter.hp >= fighter.maxHp * 0.6));
          }).map(spot => {
            const pos = this.fighters.get(spot)?.position ?? this.poseFor(spot);
            return { spot, pos, distance: Math.hypot(pos.x - at.x, pos.z - at.z) };
          }).sort((a, b) => a.distance - b.distance);
          // Keep at least two available villagers at home; never create replacements for the party.
          const take = Math.min(count, eligible.length - 2);
          if (take < 1) return;
          const leader = eligible[0]!;
          const neighbours = eligible.slice(1).sort((a, b) =>
            Math.hypot(a.pos.x - leader.pos.x, a.pos.z - leader.pos.z) -
            Math.hypot(b.pos.x - leader.pos.x, b.pos.z - leader.pos.z));
          return { party: [leader, ...neighbours.slice(0, take - 1)].map(({ spot }) => this.fighterFor(spot)),
            rally: leader.spot };
        });
      }
      if (this.alarmVillage?.altar) {
        const centre = this.alarmVillage.altar;
        const battles = npcBattles(this.ctx);
        for (const enemy of battles.enemies) {
          if (enemy.physics !== this.physics || !enemy.alive() ||
              Math.hypot(enemy.position.x - centre.x, enemy.position.z - centre.z) > 90) continue;
          for (const [spot, fighter] of this.fighters) {
            const actor = this.actors.get(spot);
            if (!actor || !fighter.alive) continue;
            fighter.facing = actor.root.rotation.y;
            if (battles.alarms.sighted(fighter, enemy)) break;
          }
        }
      }
      const maxCandidateSq = (MAX_ROAM + 105) ** 2;
      const candidates: { spot: ResidentSpot; d: number }[] = [];
      for (const spot of spots) {
        const p = this.fighters.get(spot)?.position ?? this.recovery(spot) ?? spot;
        const d = (p.x - player.x) ** 2 + (p.z - player.z) ** 2;
        if (d <= maxCandidateSq) candidates.push({ spot, d });
      }
      candidates.sort((a, b) => a.d - b.d);
      this.toPlan = [];
      const near: { spot: ResidentSpot; d: number }[] = [];
      for (const { spot, d: homeDistanceSq } of candidates) {
        if (this.recovery(spot)) {
          const at = this.fighterFor(spot).position;
          const d = (at.x - player.x) ** 2 + (at.z - player.z) ** 2;
          if (d < 100 ** 2) near.push({ spot, d });
          continue;
        }
        const time = this.schedule(spot);
        if (time.activity === 'sleep') {
          const fighter = this.fighters.get(spot);
          if (quietNight && !fighter?.busy && !npcInfected(this.ctx.state.infectedPeople, residentId(spot))) continue;
          if (!fighter || Math.hypot(fighter.position.x - spot.x, fighter.position.z - spot.z) < 1.8) {
            this.sleepingSeeds.add(spot.seed);
            if ((!fighter?.busy || npcBattles(this.ctx).alarms.waking(fighter)) &&
                !npcInfected(this.ctx.state.infectedPeople, residentId(spot))) continue;
          }
        }
        const route = this.routes.get(spot);
        if (!route || route.shift !== time.shift) {
          // Look ahead of the 75 m model radius. Never defer a live actor,
          // a responder or someone who may already be walking back home.
          if (!this.actors.has(spot) && !this.fighters.has(spot)) {
            const job = time.activity === 'patrol' ? 'guard' : occupation(spot);
            if (homeDistanceSq > (100 + residentReach(spot.seed, job, time, 12)) ** 2) continue;
          }
          if (this.planning?.spot !== spot && !this.inFlight?.has(spot)) this.toPlan.push(spot);
          if (!this.actors.has(spot)) continue;
        }
        const pose = this.poseFor(spot, time);
        const at = this.fighters.get(spot)?.position ?? pose;
        const d = (at.x - player.x) ** 2 + (at.z - player.z) ** 2;
        if (d < 75 ** 2) near.push({ spot, d });
      }
      near.sort((a, b) => Number(!!this.fighters.get(b.spot)?.alarmRole) -
        Number(!!this.fighters.get(a.spot)?.alarmRole) ||
        Number(!!this.fighters.get(b.spot)?.expedition) - Number(!!this.fighters.get(a.spot)?.expedition) || a.d - b.d);
      near.length = Math.min(near.length, 24);
      this.wanted = new Set(near.map((s) => s.spot));
      if (dt > 0) for (const { spot } of near) {
        const key = this.modelFor(spot);
        const pack = key.includes('/') ? 'quaternius' : 'kaykit';
        modelResources.prefetch(`${import.meta.env.BASE_URL}models/${pack}/${key}.glb`, 1100);
        if (key.startsWith('animated/'))
          modelResources.prefetch(`${import.meta.env.BASE_URL}models/quaternius/animated/BaseCharacter.glb`, 1200);
      }
      for (const [spot, actor] of this.actors) {
        if (!this.wanted.has(spot)) {
          if (!this.fighters.get(spot)?.busy && !this.recovery(spot)) {
            this.attention.get(spot)?.release(clock);
            this.fighters.get(spot)?.dispose();
            this.fighters.delete(spot);
          }
          actor.dispose();
          this.actors.delete(spot);
        }
      }
    }
    if (this.hasPlanningWork()) {
      this.planner.urgent = this.urgentPlans.size > 0 || !!this.planning?.urgent;
      npcBattles(this.ctx).paths.requestOutings(this.planner);
    }
    // Spread skeleton creation across frames when entering a dense settlement.
    for (const spot of this.wanted) {
      if (this.loading.size) break;
      if (this.actors.has(spot) || this.failed.has(spot)) continue;
      const variant = this.modelFor(spot);
      this.loading.add(spot);
      void loadResident(variant)
        .then((source) => {
          if (!this.wanted.has(spot)) return;
          const face = this.face(spot);
          const actor = new ResidentFigure(
            source,
            (face % 100) * 0.37,
            residentMotions(variant),
            face,
            this.visibleGround ?? ((x, z) => this.physics.ground?.(x, z) ?? -Infinity),
          );
          actor.root.position.copy(this.fighterFor(spot).position);
          actor.root.rotation.y = spot.angle;
          Object.assign(actor.root.userData, {
            resident: this.nameOf(spot),
            variant,
            profession: residentInfo(variant).profession,
            combatJob: combatJobForModel(variant),
          });
          this.root.add(actor.root);
          this.actors.set(spot, actor);
        })
        .catch((error) => {
          this.failed.add(spot);
          console.warn('村民模型加载失败', error);
        })
        .finally(() => this.loading.delete(spot));
      break;
    }
    // Reinforcements keep travelling outside the model budget; they become visible when near.
    for (const [spot, fighter] of this.fighters) {
      if (this.actors.has(spot)) continue;
      if (this.recovery(spot) && spots.includes(spot) && !fighter.busy) {
        this.walkHome(spot, fighter, dt);
        continue;
      }
      if (!spots.includes(spot) || npcInfected(this.ctx.state.infectedPeople, residentId(spot)) || !fighter.busy) {
        this.attention.get(spot)?.release(clock);
        fighter.dispose(); this.fighters.delete(spot); continue;
      }
      let attention = this.attention.get(spot);
      if (!attention) this.attention.set(spot, (attention = new NpcAttention()));
      attention.hold(clock);
      fighter.update(dt, this.requireArea().ground, this.visitors.people);
    }
    const camera = this.ctx.renderer?.camera;
    if (camera) _viewFrustum.setFromProjectionMatrix(_viewProj.multiplyMatrices(camera.projectionMatrix, camera.matrixWorldInverse));
    for (const [spot, actor] of this.actors) {
      const id = residentId(spot);
      if (npcInfected(this.ctx.state.infectedPeople, id)) {
        actor.workPose(undefined, clock);
        actor.showInfection(humanMelt(npcInk(this.ctx, id)));
        this.fighters.get(spot)?.dispose(); this.fighters.delete(spot);
        continue;
      }
      // A newcomer is simply a person walking in: no ink to melt off.
      actor.showInfection(this.ctx.state.infectedPeople.get(id)?.movedIn ? 0 : recoveryMelt(this.ctx, id, spot.id ? spot.since : undefined));
      let attention = this.attention.get(spot);
      if (!attention) this.attention.set(spot, (attention = new NpcAttention()));
      const time = this.schedule(spot);
      const pose = this.poseFor(spot, time);
      const ground = this.requireArea().ground;
      const fighter = this.fighterFor(spot);
      fighter.update(dt, this.visibleGround ?? ground, this.visitors.people);
      actor.root.position.copy(fighter.position);
      const distSq = fighter.position.distanceToSquared(player);
      actor.setShadow(distSq <= RESIDENT_SHADOW_DIST_SQ);
      const inView =
        !camera ||
        distSq <= 15 * 15 ||
        _viewFrustum.intersectsSphere(_actorSphere.set(fighter.position, 4));
      const animDistSq = inView ? distSq : Math.max(distSq, 60 * 60);
      if (fighter.busy) {
        actor.workPose(undefined, clock);
        attention.hold(clock);
        const facing = fighter.searching ? undefined : fighter.target ?? fighter.patient ?? fighter.alert;
        if ((facing || fighter.approachHeading !== undefined) && !fighter.down)
          actor.root.rotation.y = attentionYaw(
            actor.root.rotation.y,
            fighter.approachHeading ?? Math.atan2(
              facing!.position.x - fighter.position.x,
              facing!.position.z - fighter.position.z,
            ),
            dt,
          );
        fighter.facing = actor.root.rotation.y;
        actor.combatPose(dt, fighter, animDistSq);
        continue;
      }
      if (this.recovery(spot)) {
        attention.release(clock);
        const heading = this.walkHome(spot, fighter, dt);
        actor.root.position.copy(fighter.position);
        if (heading !== undefined) actor.root.rotation.y = attentionYaw(actor.root.rotation.y, heading, dt);
        fighter.facing = actor.root.rotation.y;
        actor.workPose(undefined, clock);
        actor.update(dt, false, heading === undefined ? 'idle' : 'walk', undefined, animDistSq);
        continue;
      }
      const heading = attention.target ? undefined : fighter.battles.alarms.resumeRoutine(fighter, pose, dt, ground, this.visitors.people);
      actor.root.position.copy(fighter.position);
      if (distSq <= 25 * 25 || attention.target) {
        attention.update(
          clock,
          dt,
          actor.root.position,
          this.visitors.people,
          (visitor) => this.visitors.canSee(actor.root.position, visitor),
          actor.root.rotation.y,
        );
      }
      const target = attention.target;
      const desired = target
        ? Math.atan2(target.x - fighter.position.x, target.z - fighter.position.z)
        : (heading ?? pose.angle);
      actor.root.rotation.y = attentionYaw(actor.root.rotation.y, desired, dt);
      fighter.facing = actor.root.rotation.y;
      actor.update(
        dt,
        !!target,
        heading !== undefined ? 'walk' : pose.motion === 'walk' ? 'idle' : pose.motion,
        inView && target ? { x: target.x, y: target.eyeY, z: target.z } : undefined,
        animDistSq,
      );
      const atWork = inView && !target && heading === undefined && Math.hypot(pose.x - fighter.position.x, pose.z - fighter.position.z) < 0.8;
      actor.workPose(atWork ? pose.task : undefined, time.phase);
    }
  }

  dispose(): void {
    for (const stop of this.stopCounters) stop();
    npcBattles(this.ctx).paths.removeOutings(this.planner);
    this.inFlight = undefined;
    this.buildingArea = undefined;
    this.planning = undefined;
    this.toPlan.length = 0;
    this.urgentPlans.clear();
    this.expedition?.dispose();
    if (this.alarmVillage) npcBattles(this.ctx).alarms.unregister(this.alarmVillage);
    this.stopSurvey();
    for (const fighter of this.fighters.values()) fighter.dispose();
    this.fighters.clear();
    this.wanted.clear();
    for (const actor of this.actors.values()) actor.dispose();
    this.actors.clear();
  }
}
