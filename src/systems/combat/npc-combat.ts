import { Vector3 } from 'three';
import { PathQueue } from '@/world/nav/path-queue';
import { npcInfected, inInfectionArea } from '@/world/infection';
import { ROLE_BODY_HEIGHT, bodyRayDistance } from '@/world/role-sight';
import type { GameContext } from '@/game/types';
import { worldRef } from '@/game/types';
import type { PhysicsWorld, Vec3Like } from '@/engine/physics/world';
import { walkNpc } from '@/systems/figures/npc-walking';
import { VillageAlarms } from './village-alarm';
import type { ExpeditionOrder } from './village-expedition';
import { NPC_JOBS, NPC_SWINGS, combatJobForModel, type NpcJob, type NpcJobKey } from '@/content/npc-jobs';
import { ROLE_ATTACKS, type ModelKey } from '@/content/role-combat';
import { NpcProjectiles, npcTargetPoint } from './npc-projectiles';
import { TUNING } from '@/content/tuning';

export interface NpcEnemy {
  readonly elite?: boolean;
  readonly attacking?: NpcFighter;
  readonly localPlayer?: true;
  readonly thrown?: true;
  readonly position: Vector3;
  readonly radius: number;
  readonly height?: number;
  readonly physics: PhysicsWorld;
  alive(): boolean;
  damage(amount: number, from: Vector3): void;
}

/** Reassess at combat cadence. Distant allies are rally points until they are close enough to fight. */
export class Regroup {
  goal?: Vector3;
  counterattack = false;
  private playerHitUntil = -Infinity;
  hitByPlayer(now: number): void { this.playerHitUntil = now + 3; }
  private checkIn = 0;
  update(dt: number, battles: NpcBattles, self: NpcEnemy | NpcFighter, target?: { readonly position: Vector3 }): void {
    this.counterattack = false;
    if (!target) {
      this.goal = undefined;
      this.checkIn = 0;
      return;
    }
    this.checkIn -= dt;
    if (this.checkIn > 0) return;
    this.checkIn = 0.35;
    const human = self instanceof NpcFighter;
    const pos = self.position;
    const near = (p: Vector3, radius: number) => pos.distanceToSquared(p) <= radius * radius &&
      battles.visible(self.physics, pos, p);
    let opponents = 0, allies = 1;
    const away = new Vector3();
    const threat = (p: Vector3) => {
      if (!near(p, this.goal ? 18 : 10)) return;
      opponents++;
      away.x += pos.x - p.x;
      away.z += pos.z - p.z;
    };
    for (const enemy of human ? battles.enemies : battles.people) {
      if (enemy.physics !== self.physics) continue;
      if (enemy instanceof NpcFighter) {
        if (enemy.alive && (enemy === target || enemy.attacking === self)) threat(enemy.position);
      } else if (enemy.alive() && (enemy === target || enemy.attacking === self ||
          (enemy.localPlayer && battles.ctx && battles.ctx.state.clock < this.playerHitUntil))) threat(enemy.position);
    }
    const ctx = battles.ctx;
    const playerHere = ctx && !ctx.state.observing && ctx.scenes.active.physics === self.physics && ctx.combat.alive && !ctx.combat.infected;
    if (!human && playerHere && (target === ctx.player || ctx.state.clock < this.playerHitUntil)) threat(ctx.player.position);
    if (opponents < 2) {
      this.goal = undefined;
      return;
    }
    let rally: Vector3 | undefined;
    let best = Infinity;
    const friend = (p: Vector3) => {
      if (!near(p, 18)) return;
      const d = pos.distanceToSquared(p);
      if (d <= 7 ** 2) allies++;
      if (d > 7 ** 2 && d < best && (p.x - pos.x) * away.x + (p.z - pos.z) * away.z >= 0) {
        rally = p;
        best = d;
      }
    };
    for (const ally of human ? battles.people : battles.enemies) {
      if (ally === self || ally.physics !== self.physics) continue;
      if (ally instanceof NpcFighter ? ally.alive && ally.alarmRole !== 'report' && !battles.alarms.waking(ally) : ally.alive())
        friend(ally.position);
    }
    if (human && playerHere) friend(ctx.player.position);
    if (allies > opponents || (allies === opponents && !this.goal)) {
      this.counterattack = !!this.goal;
      this.goal = undefined;
      return;
    }
    if (away.lengthSq() < 0.01) away.copy(pos).sub(target.position).setY(0);
    if (away.lengthSq() < 0.01) away.set(1, 0, 0);
    this.goal = rally?.clone() ?? away.normalize().multiplyScalar(6).add(pos);
  }
}

const worlds = new WeakMap<GameContext, NpcBattles>();
export function npcBattles(ctx: GameContext): NpcBattles {
  let battles = worlds.get(ctx);
  if (!battles) worlds.set(ctx, (battles = new NpcBattles(ctx)));
  return battles;
}

/** Scene-local combatants; unloaded actors must unregister to avoid invisible attacks. */
export class NpcBattles {
  readonly shelters = new Set<{ physics: PhysicsWorld; entrance: Vector3; inside: Vector3 }>();

  addShelter(physics: PhysicsWorld, entrance: Vector3, inside: Vector3): () => void {
    const house = { physics, entrance, inside };
    this.shelters.add(house);
    return () => { this.shelters.delete(house); };
  }
  readonly id = 'npc-battles';
  readonly alarms: VillageAlarms;
  readonly projectiles = new NpcProjectiles(this);
  readonly paths = new PathQueue();
  private pathsAt = -Infinity;
  private steppedAt = -Infinity;

  /** Walking civilians also call this, even when no fighter is in combat. */
  updatePaths(): void {
    const now = this.ctx?.state.clock;
    if (now !== undefined && now === this.pathsAt) return;
    this.pathsAt = now ?? this.pathsAt + 1;
    this.paths.update();
  }
  constructor(readonly ctx?: GameContext) { this.alarms = new VillageAlarms(this, ctx); }
  readonly people = new Set<NpcFighter>();
  /** First body crossed by the sight ray before a wall. */
  personOnRay(physics: PhysicsWorld, eye: Vector3, direction: Vector3, limit: number) {
    let closest: { person: NpcFighter; dist: number } | undefined;
    for (const person of this.people) {
      if (!person.alive || person.physics !== physics) continue;
      const x = person.position.x - eye.x, y = person.position.y + ROLE_BODY_HEIGHT - eye.y, z = person.position.z - eye.z;
      const along = x * direction.x + y * direction.y + z * direction.z;
      const dist = bodyRayDistance(x*x + y*y + z*z, along, closest?.dist ?? limit);
      if (dist !== null) closest = { person, dist };
    }
    return closest;
  }
  /** Census includes residents whose model is still loading or outside the draw budget. */
  readonly census = new Set<(physics: PhysicsWorld, x: number, z: number) => boolean>();
  readonly enemies = new Set<NpcEnemy>();
  private readonly origin = new Vector3();
  private readonly direction = new Vector3();

  update(dt: number): void {
    const now = this.ctx?.state.clock;
    if (now !== undefined && now === this.steppedAt) return;
    this.steppedAt = now ?? this.steppedAt + dt;
    this.updatePaths();
    this.alarms.update();
    this.projectiles.update(dt);
  }

  strikeCue(owner: NpcFighter, target: NpcEnemy, stage: 'ready' | 'release' | 'impact', contact?: Vector3): void {
    if (!this.ctx || owner.physics !== this.ctx.scenes.active.physics) return;
    const origin = owner.position.clone();
    origin.y += 1.20;
    const end = contact ?? npcTargetPoint(target, new Vector3());
    this.ctx.events.emit('npc:strike', { job: owner.jobKey, model: owner.attackModel, stage, origin, target: end });
  }

  strike(owner: NpcFighter, target: NpcEnemy, damage: number, at: Vector3, splash?: number): void {
    target.damage(damage, owner.position);
    this.strikeCue(owner, target, 'impact', owner.job.projectile ? at : undefined);
    if (!splash) return;
    let extra = 0;
    for (const enemy of this.enemies) {
      if (enemy === target || enemy.physics !== owner.physics || !enemy.alive() ||
          enemy.position.distanceTo(at) > splash || !this.visible(owner.physics, at, enemy.position)) continue;
      enemy.damage(damage * 0.5, owner.position);
      this.strikeCue(owner, enemy, 'impact');
      if (++extra >= 3) break;
    }
  }

  dispose(): void { this.paths.clear(); this.projectiles.shots.clear(); }

  visible(physics: PhysicsWorld, from: Vector3, to: Vector3): boolean {
    this.origin.copy(from).y += 1;
    this.direction.copy(to).sub(from);
    const distance = this.direction.length();
    return distance < 0.01 || !physics.raycast(this.origin, this.direction.divideScalar(distance), distance);
  }

  victim(physics: PhysicsWorld, from: Vector3, range: number, elite = false): NpcFighter | undefined {
    let result: NpcFighter | undefined,
      best = range * range;
    for (const person of this.people) {
      const d = person.position.distanceToSquared(from);
      if (
        person.physics === physics &&
        person.alive &&
        (!person.sheltered || elite) &&
        d < best &&
        Math.abs(person.position.y - from.y) < 1.8 &&
        this.visible(physics, from, person.position)
      ) {
        result = person;
        best = d;
      }
    }
    return result;
  }
}

export function inkFighter(ctx: GameContext, physics: PhysicsWorld, position: Vector3, person: string, job?: NpcJobKey, model?: string): NpcFighter {
  const home = { scene: worldRef(ctx.scenes.active.ref), x: position.x, y: position.y, z: position.z };
  const fighter = new NpcFighter(npcBattles(ctx), physics, position, (attacker) => {
    if (ctx.arena?.inside) return;
    const {x,y,z} = position;
    ctx.apply({kind:'defeatNpc', person, home, site:{scene:worldRef(ctx.scenes.active.ref),x,y,z},
      ...(attacker?.localPlayer ? { byPlayer: true, thrown: attacker.thrown } : {})});
  }, job ?? combatJobForModel(model ?? ''));
  if (model && Object.hasOwn(ROLE_ATTACKS, model)) fighter.attackModel = model as ModelKey;
  fighter.person = person;
  return fighter;
}

export function populationSurvey(ctx:GameContext, physics:PhysicsWorld,
  hasHealthy:(healthy:(id:string,p:{x:number;z:number})=>boolean)=>boolean):()=>void {
  const surveys = npcBattles(ctx).census;
  const check = (area:PhysicsWorld, x:number, z:number) => area === physics && hasHealthy(
    (id,p) => !npcInfected(ctx.state.infectedPeople, id) && inInfectionArea({x,z},p));
  surveys.add(check);
  return () => { surveys.delete(check); };
}

/** A defender can close the gap, but stays within sight of the spot where the fight started. */
export class NpcFighter {
  person?: string;
  attackModel?: ModelKey;
  private refuge?: { physics: PhysicsWorld; entrance: Vector3; inside: Vector3 };
  private insideRefuge = false;
  private refugeQuiet = 0;
  private refugeTravel = 0;
  private retryRefuge = 0;
  get sheltered(): boolean { return this.insideRefuge; }

  seekShelter(): boolean {
    if (this.refuge) return true;
    if (this.retryRefuge > 0) return false;
    this.retryRefuge = 3;
    let best = 90 ** 2;
    for (const house of this.battles.shelters) {
      if (house.physics !== this.physics) continue;
      const d = this.position.distanceToSquared(house.entrance);
      if (d < best) { this.refuge = house; best = d; }
    }
    if (!this.refuge) return false;
    this.refugeTravel = 0;
    this.refugeQuiet = 0;
    this.swing = -1;
    this.target = undefined;
    this.patient = undefined;
    return true;
  }
  expedition?: ExpeditionOrder;
  /** Posted sentries only pursue enemies inside their perimeter. */
  defends?: (position: Vector3) => boolean;
  private readonly regroup = new Regroup();
  readonly eye = new Vector3();
  private static nextBar = 1;
  readonly barId = NpcFighter.nextBar++;
  readonly job: NpcJob;
  get maxHp(): number { return this.job.hp; }
  hp: number;
  target?: NpcEnemy;
  swing = -1;
  hurt = 0;
  down = 0;
  blocking = 0;
  healing = 0;
  patient?: NpcFighter;
  private supportIn = 0;
  private encouraged = 0;
  private protected = 0;
  private encouragement = 0;
  private protection = 0;
  private cooldown = 0;
  private searchIn = 0;
  private quiet = 0;
  private disposed = false;
  private landed = false;
  private readonly guardSpot = new Vector3();
  private trail?: { enemy: NpcEnemy; last: Vector3; direction: Vector3; goal: Vector3; unseen: number; witnessed: boolean };
  get searching(): boolean { return (this.trail?.unseen ?? 0) > 0 && !!this.target; }
  approachHeading?: number;
  facing = 0;
  voiceSeed: number;
  constructor(
    readonly battles: NpcBattles,
    readonly physics: PhysicsWorld,
    readonly position: Vector3,
    private readonly onDefeated?: (attacker?: NpcEnemy) => void,
    readonly jobKey: NpcJobKey = 'villager',
  ) {
    this.job = NPC_JOBS[jobKey];
    this.hp = this.maxHp;
    this.eye.copy(position).y += 1.35;
    this.voiceSeed = Math.abs(Math.round(position.x * 7 + position.z * 11));
    battles.people.add(this);
  }
  get alive(): boolean {
    return !this.disposed && this.hp > 0;
  }
  get attacking(): NpcEnemy | undefined { return this.regroup.goal || this.searching ? undefined : this.target; }
  get busy(): boolean {
    return !!this.refuge || !!this.expedition || this.down > 0 || !!this.target || !!this.alarmRole || !!this.patient || this.healing > 0;
  }
  get alarmRole(): 'report' | 'help' | undefined { return this.battles.alarms.role(this); }
  get running(): boolean { return (!!this.refuge || !!this.alarmRole || !!this.regroup.goal) && this.approachHeading !== undefined; }
  get attackDamage(): number { return this.job.damage * (1 + (this.encouraged > 0 ? this.encouragement : 0)); }
  damage(amount: number, attacker?: NpcEnemy): void {
    if (!this.alive || amount <= 0 || (this.sheltered && !attacker?.elite)) return;
    if (attacker?.localPlayer && this.battles.ctx) this.regroup.hitByPlayer(this.battles.ctx.state.clock);
    this.battles.alarms.attacked(this, attacker);
    const reduction = Math.max(attacker ? this.job.shield ?? 0 : 0, this.protected > 0 ? this.protection : 0);
    const taken = amount * (1 - reduction);
    if (reduction > 0) {
      this.blocking = 0.4;
      this.battles.ctx?.events.emit('npc:skill', { at: this.eye.clone(), kind: 'block' });
    }
    const before = this.hp;
    this.hp = Math.max(0, this.hp - taken);
    this.battles.ctx?.events.emit('villager:hit', { id: this.barId, anchor: this.position, amount: before - this.hp, hp: this.hp / this.maxHp });
    this.hurt = 0.3;
    this.quiet = 0;
    if (this.hp === 0) {
      this.battles.paths.remove(this);
      this.onDefeated?.(attacker);
      this.down = 18;
      this.target = undefined;
      this.patient = undefined;
      this.healing = 0;
      this.encouraged = this.protected = 0;
      this.swing = -1;
    }
  }
  update(dt: number, ground = this.physics.ground, visitors: readonly Vec3Like[] = []): void {
    if (this.disposed) return;
    this.approachHeading = undefined;
    this.eye.copy(this.position).y += 1.35;
    this.cooldown -= dt;
    this.hurt = Math.max(0, this.hurt - dt);
    this.searchIn -= dt;
    this.blocking = Math.max(0, this.blocking - dt);
    this.healing = Math.max(0, this.healing - dt);
    this.encouraged = Math.max(0, this.encouraged - dt);
    this.protected = Math.max(0, this.protected - dt);
    this.battles.update(dt);
    this.retryRefuge -= dt;
    const house = this.refuge;
    if (house) {
      if (this.alive && this.battles.shelters.has(house)) {
        if (this.insideRefuge) {
          this.refugeQuiet += dt;
          if (this.refugeQuiet >= 3) {
            if ([...this.battles.enemies].some(e => e.physics === this.physics && e.alive() &&
                e.position.distanceToSquared(house.entrance) < 22 ** 2)) this.refugeQuiet = 0;
          }
          if (this.refugeQuiet < 3) return;
        } else if ((this.refugeTravel += dt) < 40) {
          this.approachHeading = walkNpc(this, house.entrance, ground ?? (() => this.position.y), visitors, dt, 4.4);
          if (this.position.distanceToSquared(house.entrance) < 0.75 ** 2) {
            this.position.copy(house.inside);
            this.insideRefuge = true;
          }
          return;
        }
      }
      if (this.insideRefuge) this.position.copy(house.entrance);
      this.refuge = undefined;
      this.insideRefuge = false;
      this.retryRefuge = 4;
    }
    const response = this.alarmRole;
    if (response && this.battles.alarms.waking(this)) return;
    if (response === 'report' && this.alive) {
      this.target = undefined;
      this.swing = -1;
      this.patient = undefined;
      this.battles.alarms.report(this, dt, ground ?? (() => this.position.y), visitors);
      return;
    }
    if (this.target && (!this.target.alive() || (this.defends && !this.defends(this.target.position)) || this.battles.alarms.standsDown(this, this.target))) {
      this.target = undefined;
      this.swing = -1;
    }
    const checkSight = this.searchIn <= 0;
    if (checkSight) this.searchIn = 0.25;
    if (response === 'help' && this.alive) this.target = this.battles.alarms.enemy(this);
    else if (!this.target && checkSight) {
      if (!this.target) this.guardSpot.copy(this.position);
      let best = this.job.notice ** 2;
      this.target = undefined;
      for (const enemy of this.battles.enemies) {
        const d = enemy.position.distanceToSquared(this.position);
        if (
          (!this.defends || this.defends(enemy.position)) &&
          enemy.physics === this.physics &&
          enemy.alive() &&
          d < best &&
          !this.battles.alarms.standsDown(this, enemy) &&
          this.battles.alarms.withinPursuit(this, enemy.position, this.guardSpot) &&
          Math.abs(enemy.position.y - this.position.y) < (this.job.projectile ? 8 : 1.8) &&
          this.battles.alarms.canNotice(this, enemy)
        ) {
          this.target = enemy;
          best = d;
        }
      }
      this.target ??= this.battles.alarms.fieldThreat(this);
    }
    if (this.alive && this.target) {
      const enemy = this.target;
      const alarms = this.battles.alarms;
      const seen = this.position.distanceToSquared(enemy.position) <= this.job.notice ** 2 &&
        alarms.canNotice(this, enemy, true);
      if (this.trail?.enemy !== enemy) {
        this.guardSpot.copy(this.position);
        const last = seen ? enemy.position : alarms.lastReport(this, enemy)?.position ?? this.position;
        const direction = last.clone().sub(this.position).setY(0).normalize();
        if (!direction.lengthSq()) direction.set(Math.sin(this.facing), 0, Math.cos(this.facing));
        this.trail = { enemy, last: last.clone(), direction, goal: last.clone(), unseen: 0, witnessed: seen };
      }
      const trail = this.trail;
      if (seen) {
        if (checkSight && !response) alarms.sighted(this, enemy);
        trail.witnessed = true;
        if (Math.hypot(enemy.position.x - trail.last.x, enemy.position.z - trail.last.z) > 0.001)
          trail.direction.copy(enemy.position).sub(trail.last).setY(0).normalize();
        trail.last.copy(enemy.position);
        trail.goal.copy(trail.last);
        trail.unseen = 0;
        alarms.observed(this, enemy);
      } else {
        trail.unseen += dt;
        const report = !trail.witnessed && alarms.lastReport(this, enemy);
        if (report && this.battles.ctx && this.battles.ctx.state.clock - report.time < 1 &&
            this.position.distanceToSquared(report.position) > 4) {
          trail.goal.copy(report.position);
          trail.unseen = Math.max(dt, this.battles.ctx.state.clock - report.time);
        }
      }
      if (trail.unseen >= TUNING.villageAlarm.searchSeconds ||
          (trail.witnessed && !alarms.withinPursuit(this, seen ? enemy.position : this.position, this.guardSpot))) {
        alarms.stopPursuit(this);
        this.target = undefined;
        this.trail = undefined;
        this.swing = -1;
      } else if (!seen) {
        this.swing = -1;
        this.regroup.update(dt, this.battles, this);
        if (Math.hypot(this.position.x - trail.goal.x, this.position.z - trail.goal.z) < 1) {
          const next = alarms.searchStep(this, trail.goal, trail.direction);
          trail.direction.copy(next).sub(trail.goal).setY(0).normalize();
          trail.goal.copy(next);
        }
        this.move(trail.goal, dt, ground, visitors);
        if (this.approachHeading !== undefined) this.facing = this.approachHeading;
        return;
      }
    } else this.trail = undefined;
    this.regroup.update(dt, this.battles, this, this.alive ? this.target : undefined);
    if (this.regroup.goal) {
      this.swing = -1;
      this.patient = undefined;
      this.approachHeading = walkNpc(this, this.regroup.goal, ground ?? (() => this.position.y), visitors, dt, this.job.speed * 1.35);
      return;
    }
    if (this.regroup.counterattack && this.target && this.battles.enemies.has(this.target)) {
      this.guardSpot.copy(this.position);
      this.searchIn = 0.75;
      for (const ally of this.battles.people) {
        if (ally === this || ally.physics !== this.physics || !ally.alive || ally.target || ally.alarmRole ||
            (this.expedition && ally.expedition?.village !== this.expedition.village) ||
            ally.position.distanceToSquared(this.position) > 7 ** 2 ||
            this.battles.alarms.standsDown(ally, this.target) || !this.battles.alarms.canNotice(ally, this.target)) continue;
        ally.target = this.target;
        ally.guardSpot.copy(ally.position);
        ally.searchIn = 0.75;
      }
    }
    if (this.alive) this.support(dt);
    if (this.down > 0) {
      // Stay down while danger remains; no immortal instant resurrection mid-fight.
      this.down = Math.max(0.01, this.down - dt);
      if (this.down <= 0.01 && !this.target) {
        this.down = 0;
        this.hp = this.maxHp / 2;
      }
      this.swing = -1;
      return;
    }
    if (this.patient && this.position.distanceTo(this.patient.position) > (this.job.supportRadius ?? 0) * 0.75) {
      this.swing = -1;
      this.move(this.patient.position, dt, ground, visitors);
      return;
    }
    if (!this.target) {
      this.swing = -1;
      const order = this.expedition;
      if (order && Math.hypot(this.position.x - order.goal.x, this.position.z - order.goal.z) > 1.1) {
        this.battles.alarms.followPath(this, order.goal, dt, ground ?? (() => this.position.y), visitors, 3.3, order, order.village);
        if (this.approachHeading !== undefined) this.facing = this.approachHeading;
      }
      this.quiet += dt;
      if (this.quiet > 8) this.hp = Math.min(this.maxHp, this.hp + dt * 6);
      return;
    }
    this.quiet = 0;
    const target = this.target;
    const distance = this.position.distanceTo(target.position);
    const range = this.job.reach + (this.job.projectile ? 0 : target.radius);
    const visible = this.battles.visible(this.physics, this.position, target.position);
    if (this.job.standOff && distance < this.job.standOff * 0.55 && this.swing < 0) {
      const retreat = this.position.clone().sub(target.position).setY(0).normalize().multiplyScalar(3).add(this.position);
      this.approachHeading = walkNpc(this, retreat, ground ?? (() => this.position.y), visitors, dt, this.job.speed);
      if (this.approachHeading !== undefined) return;
    }
    if (this.swing >= 0) {
      this.swing += dt;
      if (!this.landed && this.swing >= NPC_SWINGS[this.job.weapon].contact) {
        this.landed = true;
        if (!this.job.projectile) this.battles.strikeCue(this, target, 'release');
        if (
          distance < range && visible
        ) {
          if (this.job.projectile) this.battles.projectiles.fire(this, target);
          else this.battles.strike(this, target, this.attackDamage, this.position, this.job.splash);
        }
      }
      if (this.swing >= NPC_SWINGS[this.job.weapon].end) this.swing = -1;
    } else if (
      this.cooldown <= 0 &&
      distance < range && visible
    ) {
      this.swing = 0;
      this.battles.strikeCue(this, target, 'ready');
      this.landed = false;
      this.cooldown = this.job.cooldown;
    } else if (!visible || distance >= (this.job.projectile ? range * 0.9 : this.job.standOff ?? range)) {
      this.move(target.position, dt, ground, visitors);
    }
  }

  private move(goal: { x: number; z: number }, dt: number, ground: ((x: number, z: number) => number) | null | undefined, visitors: readonly Vec3Like[]): void {
    if (this.alarmRole === 'help') this.battles.alarms.move(this, goal, dt, ground ?? (() => this.position.y), visitors, Math.max(this.job.speed, TUNING.villageAlarm.helpSpeed));
    else this.approachHeading = walkNpc(this, goal, ground ?? (() => this.position.y), visitors, dt, this.job.speed);
  }

  private support(dt: number): void {
    if (this.patient && (!this.patient.alive || this.patient.hp >= this.patient.maxHp ||
        this.patient.physics !== this.physics || this.patient.position.distanceTo(this.position) > 18)) this.patient = undefined;
    if (!this.job.support) return;
    this.supportIn -= dt;
    if (this.supportIn > 0) return;
    this.supportIn += 0.5;
    this.patient = undefined;
    let need = Infinity;
    for (const friend of this.battles.people) {
      if (!friend.alive || friend.physics !== this.physics) continue;
      const distance = this.position.distanceTo(friend.position);
      if (distance > 18 || !this.battles.visible(this.physics, this.position, friend.position)) continue;
      if (this.job.support === 'heal') {
        if (friend.hp >= friend.maxHp) continue;
        if (friend !== this && distance < need) { this.patient = friend; need = distance; }
        if (distance > this.job.supportRadius!) continue;
        const healed = Math.min(this.job.supportPower! * 0.5, friend.maxHp - friend.hp);
        friend.hp += healed;
        this.battles.ctx?.events.emit('villager:healed', { id: friend.barId, anchor: friend.position, hp: friend.hp / friend.maxHp });
        this.healing = 0.6;
        this.battles.ctx?.events.emit('npc:skill', { at: friend.eye.clone(), kind: 'heal' });
      } else if (distance <= this.job.supportRadius! && (friend.target || friend.alarmRole || this.alarmRole)) {
        if (this.job.support === 'encourage') {
          if (friend.encouraged <= 0) this.battles.ctx?.events.emit('npc:skill', { at: friend.eye.clone(), kind: 'food' });
          friend.encouraged = 1.2; friend.encouragement = this.job.supportPower!;
        } else {
          if (friend.protected <= 0) this.battles.ctx?.events.emit('npc:skill', { at: friend.eye.clone(), kind: 'armour' });
          friend.protected = 1.2; friend.protection = this.job.supportPower!;
        }
      }
    }
  }
  dispose(): void {
    this.battles.paths.remove(this);
    this.battles.projectiles.remove(this);
    this.battles.alarms.remove(this);
    this.disposed = true;
    this.battles.people.delete(this);
  }
}
