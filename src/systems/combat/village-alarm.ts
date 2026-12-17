import { Vector3 } from 'three';
import type { PathJob } from '@/world/nav/path-queue';
import { TUNING } from '@/content/tuning';
import type { GameContext } from '@/game/types';
import type { PhysicsWorld, Vec3Like } from '@/engine/physics/world';
import type { Neighbourhood } from '@/world/city/resident-routine';
import { findPathSteps, type Waypoint } from '@/world/nav/path';
import { npcDetourSteps, walkNpc } from '@/systems/figures/npc-walking';
import type { NpcBattles, NpcEnemy, NpcFighter } from './npc-combat';
import { calendarAt, calendarClock } from '@/world/climate/calendar';
import { dayHours } from '@/engine/render/daylight';

/** Residents not called to fight keep clear of a reported enemy this close, metres. */
const BYSTANDER_RANGE = 30;

export interface AlarmVillage {
  readonly id: string;
  readonly physics: PhysicsWorld;
  readonly altar: Waypoint | null;
  area(): Neighbourhood;
  contains?(p: Waypoint): boolean;
  outsideDistance?(p: Waypoint): number;
  wakeDelay?(person: NpcFighter): number;
  /** Includes residents without a currently allocated model. */
  gather(at: Waypoint, radius: number, limit?: number): NpcFighter[];
  /** More listeners will be available once their routine positions are calculated. */
  gatherPending?(): boolean;
}

interface Incident {
  village: AlarmVillage;
  centre: Vector3;
  threats: Set<NpcEnemy>;
  sightings: Map<NpcEnemy, { position: Vector3; time: number }>;
  quotas: Map<NpcEnemy, number>;
  caller: NpcFighter;
  callsLeft: number;
  nextCall: number;
  relayed: boolean;
  waitingForResidents?: boolean;
  nextRecruit?: number;
  runners?: number;
}

export interface Movement {
  path?: Waypoint[];
  repath: number;
  blocked: number;
}
interface Response extends Movement {
  incident: Incident;
  threat: NpcEnemy;
  role: 'report' | 'help';
  goal?: Waypoint;
  readyAt: number;
}

/** An untrained helper is called up as if this many metres further away. */
const CIVILIAN_PENALTY = 30;

/** Local NPC simulation, like ordinary NPC fights. Hearing is independent of audio mute. */
export class VillageAlarms {
  private readonly villages = new Map<NpcFighter, AlarmVillage>();
  private readonly incidents = new Map<AlarmVillage, Incident>();
  private readonly orders = new Map<NpcFighter, Response>();
  private readonly paths = new WeakMap<Movement, { job: PathJob; origin: Vector3; goal: Waypoint; timing: { repath: number } }>();
  private readonly returning = new WeakMap<NpcFighter, Movement>();
  private readonly quietUntil = new Map<AlarmVillage, number>();
  private checkedAt = -Infinity;
  private readonly fieldCalls = new WeakMap<NpcEnemy, { time: number; at: Vector3 }>();
  private readonly heardInField = new WeakMap<NpcFighter, { enemy: NpcEnemy; time: number; position: Vector3 }>();

  constructor(
    private readonly battles: NpcBattles,
    private readonly ctx?: GameContext,
  ) {}

  enrol(person: NpcFighter, village: AlarmVillage, returning = false): void {
    this.villages.set(person, village);
    if (returning) this.returning.set(person, { repath: 0, blocked: 0 });
  }

  active(village: AlarmVillage): boolean { return this.incidents.has(village); }

  remove(person: NpcFighter): void {
    this.villages.delete(person);
    this.orders.delete(person);
  }

  unregister(village: AlarmVillage): void {
    this.end(village);
    this.quietUntil.delete(village);
    for (const [person, home] of this.villages) if (home === village) this.remove(person);
  }

  role(person: NpcFighter): 'report' | 'help' | undefined {
    return this.orders.get(person)?.role;
  }

  waking(person: NpcFighter): boolean {
    const order = this.orders.get(person);
    return !!order && order.readyAt > (this.ctx?.state.clock ?? 0);
  }

  standsDown(person: NpcFighter, enemy: NpcEnemy): boolean {
    const village = this.villages.get(person);
    // Anyone the enemy goes for fights back, called up or not.
    return !person.fleeing && enemy.attacking !== person && !!village &&
      !!this.incidents.get(village)?.threats.has(enemy) && !this.orders.has(person);
  }

  withinPursuit(person: NpcFighter, p: Waypoint, start: Waypoint): boolean {
    const village = this.villages.get(person);
    if (village?.outsideDistance && village.contains?.(start) !== false) return village.outsideDistance(p) <= TUNING.villageAlarm.pursuitBeyondVillage;
    const centre = this.orders.get(person)?.incident.centre ?? start;
    if (village?.contains?.(p)) return true;
    return Math.hypot(p.x - centre.x, p.z - centre.z) <= TUNING.villageAlarm.pursuitBeyondVillage;
  }

  lastReport(person: NpcFighter, enemy: NpcEnemy) {
    const field = this.heardInField.get(person);
    return this.orders.get(person)?.incident.sightings.get(enemy) ??
      (field?.enemy === enemy && (this.ctx?.state.clock ?? 0) - field.time < TUNING.villageAlarm.searchSeconds ? field : undefined);
  }

  fieldThreat(person: NpcFighter): NpcEnemy | undefined {
    const report = this.heardInField.get(person);
    if (!report) return;
    if ((this.ctx?.state.clock ?? 0) - report.time >= TUNING.villageAlarm.searchSeconds ||
        !report.enemy.alive() || !this.battles.enemies.has(report.enemy) ||
        (person.defends && !person.defends(report.enemy.position))) {
      this.heardInField.delete(person);
      return;
    }
    return report.enemy;
  }

  observed(person: NpcFighter, enemy: NpcEnemy): void {
    const report = this.lastReport(person, enemy);
    if (report) {
      report.position.copy(enemy.position);
      report.time = this.ctx?.state.clock ?? 0;
    }
  }

  stopPursuit(person: NpcFighter): void {
    this.orders.delete(person);
    if (this.villages.has(person)) this.returning.set(person, { repath: 0, blocked: 0 });
  }

  /** The nearest reported enemy of an alarm this resident was not called to. */
  danger(person: NpcFighter): { enemy: NpcEnemy; position: Vector3 } | undefined {
    const village = this.villages.get(person);
    const incident = village && this.incidents.get(village);
    if (!incident || this.orders.has(person) || person.fleeing) return;
    let found: { enemy: NpcEnemy; position: Vector3 } | undefined;
    let best = BYSTANDER_RANGE ** 2;
    for (const enemy of incident.threats) {
      const seen = incident.sightings.get(enemy);
      if (!seen || !enemy.alive()) continue;
      const d = person.position.distanceToSquared(seen.position);
      if (d < best) { best = d; found = { enemy, position: seen.position }; }
    }
    return found;
  }

  private sightAt = NaN;
  private sight: number = TUNING.villageAlarm.sight.day;
  /** How far residents can see: less at night and in heavy rain or snow. */
  private lookout(): number {
    const ctx = this.ctx;
    if (!ctx || ctx.state.clock === this.sightAt) return this.sight;
    this.sightAt = ctx.state.clock;
    const range = TUNING.villageAlarm.sight;
    const cal = calendarAt(calendarClock(ctx.state, !!ctx.net));
    const weather = ctx.renderer?.atmosphere?.weather;
    this.sight = Math.abs(cal.hour - 12) > dayHours(cal.declination) / 2 ? range.night
      : weather && (weather.rain > 0.25 || weather.snowfall > 0.35) ? range.storm : range.day;
    return this.sight;
  }

  /** A wounded defender leaves the fight; reopening the quota calls up a replacement. */
  withdraw(person: NpcFighter): void {
    const order = this.orders.get(person);
    if (!order) return;
    order.incident.quotas.delete(order.threat);
    this.stopPursuit(person);
  }

  /** Recovered: count the defenders again, so this person can be called back. */
  rejoin(person: NpcFighter): void {
    const village = this.villages.get(person);
    if (village) this.incidents.get(village)?.quotas.clear();
  }

  searchStep(person: NpcFighter, from: Vector3, direction: Vector3): Vector3 {
    const options: Vector3[] = [];
    for (const road of this.villages.get(person)?.area().roadsNear?.(from) ?? []) {
      let nearest = -1, best = 3.5;
      for (let i = 0; i < road.length; i++) {
        const d = Math.hypot(road[i]!.x - from.x, road[i]!.z - from.z);
        if (d < best) { best = d; nearest = i; }
      }
      if (nearest < 0) continue;
      for (const step of [-1, 1]) {
        for (let i = nearest + step; i >= 0 && i < road.length; i += step) {
          const next = new Vector3(road[i]!.x, from.y, road[i]!.z);
          const delta = next.clone().sub(from);
          if (delta.length() < 4) continue;
          const heading = delta.normalize();
          if (heading.dot(direction) > -0.35 && !options.some(p => p.clone().sub(from).normalize().dot(heading) > 0.85))
            options.push(next);
          break;
        }
      }
    }
    return options[Math.floor(Math.random() * options.length)] ?? from.clone().addScaledVector(direction, 5);
  }

  canNotice(person: NpcFighter, enemy: NpcEnemy, tracking = false, backingOff?: number): boolean {
    const village = this.villages.get(person);
    if (village) {
      if (!tracking && enemy.localPlayer && village.contains?.(enemy.position) === false &&
          (this.returning.has(person) || village.contains(person.position))) return false;
      const dx = enemy.position.x - person.position.x, dz = enemy.position.z - person.position.z;
      const forward = dx * Math.sin(person.facing) + dz * Math.cos(person.facing);
      // Fighters keep a professional lookout: an archer must see as far as they can shoot.
      // Anyone backing off keeps track of the enemy over their shoulder.
      const sight = this.lookout();
      const range = backingOff ?? (person.job.civilian ? sight
        : Math.max(sight, person.job.notice * sight / TUNING.villageAlarm.sight.day));
      if (person.position.distanceToSquared(enemy.position) > range ** 2 ||
          (backingOff === undefined && forward < Math.hypot(dx, dz) * Math.cos(TUNING.villageAlarm.sightHalfAngle))) return false;
    }
    return this.battles.visible(person.physics, person.position, enemy.position);
  }

  sighted(person: NpcFighter, enemy: NpcEnemy): boolean {
    const village = this.villages.get(person);
    if (village && village.contains?.(person.position) !== false && (this.ctx?.state.clock ?? 0) < (this.quietUntil.get(village) ?? 0)) return false;
    return this.attacked(person, enemy);
  }

  attacked(person: NpcFighter, enemy?: NpcEnemy): boolean {
    const village = this.villages.get(person);
    if (
      !this.ctx ||
      !enemy?.alive() ||
      enemy.physics !== person.physics ||
      this.ctx.arena?.inside || !person.alive || person.sheltered || this.waking(person) ||
      !this.canNotice(person, enemy)
    )
      return false;
    const now = this.ctx.state.clock;
    const radiusSq = TUNING.villageAlarm.shoutRadius ** 2;
    const playerHears = !this.ctx.state.observing && !this.ctx.combat.infected && this.ctx.combat.alive &&
      this.ctx.scenes.active.physics === person.physics && this.ctx.player.position.distanceToSquared(person.position) <= radiusSq;
    if (!village || village.contains?.(person.position) === false || village.contains?.(enemy.position) === false) {
      if (this.orders.has(person)) return false;
      const previous = this.fieldCalls.get(enemy);
      if (previous && now - previous.time < TUNING.villageAlarm.cooldownSeconds &&
          previous.at.distanceToSquared(person.position) <= radiusSq) return true;
      const heard = [...this.battles.people].filter(p => p !== person && p.alive && p.physics === person.physics &&
        (!person.expedition || p.expedition?.village === person.expedition.village) &&
        p.position.distanceToSquared(person.position) <= radiusSq);
      if (!heard.length && !playerHears) return person.seekShelter(enemy.position);
      this.fieldCalls.set(enemy, { time: now, at: person.position.clone() });
      this.shout(person, 'attack');
      const responders = heard.filter(p => (!p.target || p.target === enemy) && !p.alarmRole && !p.fleeing && !p.hiding &&
        (!p.defends || p.defends(enemy.position))).sort((a, b) =>
          Number(!!person.expedition && b.expedition?.village === person.expedition.village) -
          Number(!!person.expedition && a.expedition?.village === person.expedition.village) ||
          a.position.distanceToSquared(person.position) - b.position.distanceToSquared(person.position));
      for (const p of responders.slice(0, 4)) {
        this.heardInField.set(p, { enemy, time: now, position: enemy.position.clone() });
      }
      return true;
    }
    let incident = this.incidents.get(village);
    if (incident) {
      incident.threats.add(enemy);
      const report = incident.sightings.get(enemy);
      if (report) { report.position.copy(enemy.position); report.time = now; }
      else incident.sightings.set(enemy, { position: enemy.position.clone(), time: now });
      return true;
    }
    if (this.battles.shelters.size && !playerHears &&
        ![...this.battles.people].some(p => p !== person && p.alive && p.physics === person.physics &&
          p.position.distanceToSquared(person.position) <= radiusSq) &&
        !village.gather(person.position, TUNING.villageAlarm.shoutRadius, 2).some(p => p !== person && p.alive) &&
        !village.gatherPending?.() &&
        person.seekShelter(enemy.position)) return true;
    incident = {
      village,
      centre: person.position.clone(),
      threats: new Set([enemy]),
      sightings: new Map([[enemy, { position: enemy.position.clone(), time: now }]]),
      quotas: new Map(),
      caller: person,
      callsLeft: Math.floor(Math.random() * 5),
      nextCall: now + 3,
      relayed: false,
    };
    this.incidents.set(village, incident);
    this.shout(person, 'attack');
    this.recruit(incident);
    return true;
  }

  private recruitRunners(incident: Incident): void {
    const { village, caller, relayed } = incident;
    const altar = village.altar;
    if (!altar || relayed) return;
    const [lo, hi] = TUNING.villageAlarm.runners;
    incident.runners ??= lo + Math.floor(Math.random() * (hi - lo + 1));
    const sent = [...this.orders.values()].filter(o => o.incident === incident && o.role === 'report').length;
    if (sent >= incident.runners) return;
    const distanceToAltar = (p: NpcFighter) => Math.hypot(p.position.x - altar.x, p.position.z - altar.z);
    const candidates = [...this.orders]
      .filter(([p, o]) => o.incident === incident && o.role === 'help' && this.villages.get(p) === village && p !== caller && !p.target)
      .map(([p]) => p)
      .sort((a, b) => distanceToAltar(a) - distanceToAltar(b));
    // Keep a defender at the scene when there are enough listeners for both jobs.
    const count = Math.min(
      incident.runners - sent,
      Math.max(1, candidates.length - 1),
    );
    for (const p of candidates.slice(0, count)) {
      this.assign(p, incident, this.orders.get(p)!.threat, 'report');
    }
  }

  private needsRecruits(incident: Incident): boolean {
    for (const threat of incident.threats) {
      const quota = incident.quotas.get(threat);
      if (quota === undefined) return true;
      let assigned = 0;
      for (const order of this.orders.values())
        if (order.incident === incident && order.threat === threat) assigned++;
      if (assigned < quota) return true;
    }
    if (incident.village.altar && !incident.relayed) {
      const want = incident.runners ?? TUNING.villageAlarm.runners[0];
      let sent = 0;
      for (const order of this.orders.values())
        if (order.incident === incident && order.role === 'report') sent++;
      if (sent < want) return true;
    }
    return false;
  }

  private recruit(incident: Incident): void {
    const { village, centre, relayed } = incident;
    const at = relayed && village.altar ? village.altar : centre;
    const radius = relayed ? TUNING.villageAlarm.altarRadius : TUNING.villageAlarm.shoutRadius;
    const limit = Math.max(16, incident.threats.size * 8 + 4);
    const heard = village.gather(at, radius, limit);
    for (const p of this.battles.people) {
      if (this.villages.get(p) !== village && p.physics === village.physics && !p.busy &&
          Math.hypot(p.position.x - at.x, p.position.z - at.z) <= radius) heard.push(p);
    }
    const free = new Set([incident.caller, ...heard].filter(p => p.alive && !p.fleeing && !p.hiding && !this.orders.has(p)));
    for (const threat of incident.threats) {
      const assigned = [...this.orders.values()].filter(o => o.incident === incident && o.threat === threat).length;
      let quota = incident.quotas.get(threat);
      if (quota === undefined) {
        const nearby = heard.filter(p => p.alive && p.position.distanceToSquared(threat.position) <= 18 ** 2).length;
        quota = 3 + Math.floor(Math.random() * 3) + Number(nearby >= 10) + (threat.elite ? 2 : 0);
        incident.quotas.set(threat, quota);
      }
      // Trained fighters go first, unless an untrained neighbour is much closer.
      const cost = (p: NpcFighter) => p.position.distanceTo(threat.position) + (p.job.civilian ? CIVILIAN_PENALTY : 0);
      const nearest = [...free].filter(p => !p.defends || p.defends(threat.position)).sort((a, b) => Number(b === incident.caller) - Number(a === incident.caller) ||
        cost(a) - cost(b));
      for (const p of nearest.slice(0, Math.max(0, quota - assigned))) {
        this.assign(p, incident, threat, 'help', p === incident.caller);
        free.delete(p);
      }
    }
    this.recruitRunners(incident);
    incident.waitingForResidents = this.needsRecruits(incident) && !!village.gatherPending?.();
    incident.nextRecruit = (this.ctx?.state.clock ?? 0) + 0.35;
  }

  private assign(person: NpcFighter, incident: Incident, threat: NpcEnemy, role: Response['role'], immediate = false): void {
    if (!person.alive) return;
    const readyAt = this.orders.get(person)?.readyAt ?? ((this.ctx?.state.clock ?? 0) +
      (immediate ? 0 : this.villages.get(person)?.wakeDelay?.(person) ?? 0));
    const order: Response = { incident, threat, role, repath: 0, blocked: 0, readyAt };
    if (role === 'report') {
      const altar = incident.village.altar!;
      const angle = Math.atan2(person.position.z - altar.z, person.position.x - altar.x);
      // Report beside the platform; its solid plinth is not a walkable destination.
      order.goal = { x: altar.x + Math.cos(angle) * 3.8, z: altar.z + Math.sin(angle) * 3.8 };
      person.target = undefined;
      person.swing = -1;
    }
    this.orders.set(person, order);
    this.returning.delete(person);
  }

  private shout(person: NpcFighter, stage: 'attack' | 'repeat' | 'altar'): void {
    this.ctx?.events.emit('npc:alarm', {
      at: { x: person.position.x, y: person.position.y + 1.4, z: person.position.z },
      voice: person.voiceSeed,
      radius: stage === 'altar' ? TUNING.villageAlarm.altarRadius : TUNING.villageAlarm.shoutRadius,
      stage,
    });
  }

  update(): void {
    const now = this.ctx?.state.clock ?? 0;
    if (now === this.checkedAt) return;
    this.checkedAt = now;
    for (const [village, incident] of this.incidents) {
      const nearby = (p: Waypoint) =>
        Math.hypot(p.x - incident.centre.x, p.z - incident.centre.z) <= TUNING.villageAlarm.defenceRadius ||
        (!!village.altar && Math.hypot(p.x - village.altar.x, p.z - village.altar.z) <= TUNING.villageAlarm.defenceRadius);
      for (const enemy of incident.threats)
        if (
          !enemy.alive() ||
          !this.withinPursuit(incident.caller, enemy.position, incident.centre) ||
          now - incident.sightings.get(enemy)!.time >= TUNING.villageAlarm.searchSeconds
        )
          incident.threats.delete(enemy);
      let changed = false;
      for (const enemy of incident.quotas.keys()) if (!incident.threats.has(enemy)) {
        incident.quotas.delete(enemy);
        incident.sightings.delete(enemy);
        changed = true;
      }
      for (const [p, order] of this.orders) {
        if (order.incident !== incident || (p.alive && incident.threats.has(order.threat))) continue;
        p.target = undefined;
        p.swing = -1;
        this.orders.delete(p);
        if (p.alive) this.returning.set(p, { repath: 0, blocked: 0 });
        changed = true;
      }
      const pendingFinished = incident.waitingForResidents && !village.gatherPending?.();
      const retryDeferred = incident.waitingForResidents && now >= (incident.nextRecruit ?? 0);
      if (
        incident.threats.size &&
        (changed ||
          incident.threats.size !== incident.quotas.size ||
          ((pendingFinished || retryDeferred) && this.needsRecruits(incident)))
      ) {
        this.recruit(incident);
      } else if (incident.waitingForResidents && !this.needsRecruits(incident)) {
        incident.waitingForResidents = false;
      }
      if (!incident.threats.size) {
        this.end(village);
        this.quietUntil.set(village, now + TUNING.villageAlarm.cooldownSeconds);
        const ctx = this.ctx!;
        if (!ctx.state.observing && ctx.combat.alive && !ctx.combat.infected && !ctx.arena?.inside && nearby(ctx.player.position))
          ctx.events.emit('player:cheer', { village: village.id });
      } else if (incident.callsLeft && now >= incident.nextCall) {
        const caller = incident.caller.alive ? incident.caller :
          [...this.orders].find(([p, order]) => p.alive && order.incident === incident)?.[0];
        if (caller) this.shout(caller, 'repeat');
        incident.callsLeft--;
        incident.nextCall = now + 3;
      }
    }
    for (const [person] of this.orders) if (!person.alive) this.orders.delete(person);
  }

  enemy(person: NpcFighter): NpcEnemy | undefined {
    const order = this.orders.get(person);
    if (!order || order.role !== 'help') return;
    return order.threat.alive() ? order.threat : undefined;
  }

  report(
    person: NpcFighter,
    dt: number,
    ground: (x: number, z: number) => number,
    visitors: readonly Vec3Like[],
  ): void {
    const order = this.orders.get(person);
    if (!order || order.role !== 'report' || !order.goal) return;
    const { incident, goal } = order;
    if (Math.hypot(person.position.x - goal.x, person.position.z - goal.z) <= 1.4) {
      if (!incident.relayed) {
        incident.relayed = true;
        this.shout(person, 'altar');
        this.recruit(incident);
      }
      this.assign(person, incident, order.threat, 'help');
      return;
    }
    this.move(person, goal, dt, ground, visitors, TUNING.villageAlarm.runSpeed);
  }

  move(
    person: NpcFighter,
    goal: Waypoint,
    dt: number,
    ground: (x: number, z: number) => number,
    visitors: readonly Vec3Like[],
    speed: number = TUNING.villageAlarm.helpSpeed,
  ): void {
    const order = this.orders.get(person);
    if (!order) return;
    this.followPath(person, goal, dt, ground, visitors, speed, order, order.incident.village);
  }

  resumeRoutine(person: NpcFighter, goal: Waypoint, dt: number, ground: (x: number, z: number) => number,
    visitors: readonly Vec3Like[]): number | undefined {
    const route = this.returning.get(person);
    const village = this.villages.get(person);
    if (route && village && Math.hypot(goal.x - person.position.x, goal.z - person.position.z) > 1.5) {
      this.followPath(person, goal, dt, ground, visitors, 2.8, route, village);
      return person.approachHeading;
    }
    this.returning.delete(person);
    return walkNpc(person, goal, ground, visitors, dt);
  }

  followPath(person: NpcFighter, goal: Waypoint, dt: number, ground: (x: number, z: number) => number,
    visitors: readonly Vec3Like[], speed: number, order: Movement, village: AlarmVillage): void {
    this.battles.updatePaths();
    order.repath -= dt;
    let pending = this.paths.get(order);
    if (pending && (pending.job.cancelled || pending.origin.distanceToSquared(person.position) > 3 ** 2 ||
        Math.hypot(pending.goal.x - goal.x, pending.goal.z - goal.z) > 2)) {
      this.battles.paths.cancel(pending.job);
      this.paths.delete(order);
      pending = undefined;
      order.repath = 0;
    }
    if (pending?.job.done) {
      order.path = pending.job.result ?? [];
      order.repath = pending.timing.repath;
      order.blocked = 0;
      this.paths.delete(order);
      pending = undefined;
    }
    if (!pending && (!order.path || order.repath <= 0 || order.blocked > 1.5)) {
      const origin = person.position.clone(), target = { x: goal.x, z: goal.z };
      const repair = order.blocked > 1.5 ? order.path?.slice() : undefined;
      const outside = village.contains?.(origin) === false || village.contains?.(target) === false;
      const allowDetour = this.returning.has(person) || outside;
      const timing = { repath: 2 };
      const steps = (function* (): Generator<void, Waypoint[]> {
        if (repair?.length) {
          const detour = yield* npcDetourSteps(person, repair[0]!, ground);
          if (detour.length) {
            timing.repath = 8;
            return [...detour, ...repair.slice(1)];
          }
        }
        const grid = village.area().grid;
        let path = yield* findPathSteps(grid, origin, target, 6000, 16);
        const distance = Math.hypot(target.x - origin.x, target.z - origin.z);
        // Long village crossings can exhaust A*. Make bounded progress, then plan again.
        if (!path && distance > 40)
          path = yield* findPathSteps(grid, origin, {
            x: origin.x + ((target.x - origin.x) * 40) / distance,
            z: origin.z + ((target.z - origin.z) * 40) / distance,
          }, 2500, 16);
        return path?.length ? path : allowDetour ? yield* npcDetourSteps(person, target, ground) : [];
      })();
      this.paths.set(order, { job: this.battles.paths.add(person, steps), origin, goal: target, timing });
    }
    order.path ??= [];
    while (
      order.path.length &&
      Math.hypot(person.position.x - order.path[0]!.x, person.position.z - order.path[0]!.z) < 0.7
    )
      order.path.shift();
    const waypoint = order.path[0];
    if (!waypoint) {
      person.approachHeading = village.contains?.(person.position) === false || village.contains?.(goal) === false
        ? walkNpc(person, goal, ground, visitors, dt, speed) : undefined;
      return;
    }
    const x = person.position.x,
      z = person.position.z;
    person.approachHeading = walkNpc(person, waypoint, ground, visitors, dt, speed);
    if (Math.hypot(person.position.x - x, person.position.z - z) < dt * 0.2) order.blocked += dt;
    else order.blocked = 0;
  }

  private end(village: AlarmVillage): void {
    this.incidents.delete(village);
    for (const [person, order] of this.orders)
      if (order.incident.village === village) {
        person.target = undefined;
        person.swing = -1;
        this.orders.delete(person);
      }
  }
}
