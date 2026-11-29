import { Vector3 } from 'three';
import { inInfectionArea } from '@/world/infection';
import type { GameContext } from '@/game/types';
import type { PhysicsWorld, Vec3Like } from '@/engine/physics/world';
import { walkNpc } from '@/systems/figures/npc-walking';
import { VillageAlarms } from './village-alarm';
import { NPC_JOBS, type NpcJob, type NpcJobKey } from '@/content/npc-jobs';
import { NpcProjectiles } from './npc-projectiles';
import { TUNING } from '@/content/tuning';

export interface NpcEnemy {
  readonly position: Vector3;
  readonly radius: number;
  readonly height?: number;
  readonly physics: PhysicsWorld;
  alive(): boolean;
  damage(amount: number, from: Vector3): void;
}

const worlds = new WeakMap<GameContext, NpcBattles>();
export function npcBattles(ctx: GameContext): NpcBattles {
  let battles = worlds.get(ctx);
  if (!battles) worlds.set(ctx, (battles = new NpcBattles(ctx)));
  return battles;
}

/** Scene-local combatants; unloaded actors must unregister to avoid invisible attacks. */
export class NpcBattles {
  readonly id = 'npc-battles';
  readonly alarms: VillageAlarms;
  readonly projectiles = new NpcProjectiles(this);
  private steppedAt = -Infinity;
  constructor(readonly ctx?: GameContext) { this.alarms = new VillageAlarms(this, ctx); }
  readonly people = new Set<NpcFighter>();
  /** Census includes residents whose model is still loading or outside the draw budget. */
  readonly census = new Set<(physics: PhysicsWorld, x: number, z: number) => boolean>();
  readonly enemies = new Set<NpcEnemy>();
  private readonly origin = new Vector3();
  private readonly direction = new Vector3();

  update(dt: number): void {
    const now = this.ctx?.state.clock;
    if (now !== undefined && now === this.steppedAt) return;
    this.steppedAt = now ?? this.steppedAt + dt;
    this.alarms.update();
    this.projectiles.update(dt);
  }

  strike(owner: NpcFighter, target: NpcEnemy, damage: number, at: Vector3, splash?: number): void {
    target.damage(damage, owner.position);
    if (!splash) return;
    let extra = 0;
    for (const enemy of this.enemies) {
      if (enemy === target || enemy.physics !== owner.physics || !enemy.alive() ||
          enemy.position.distanceTo(at) > splash || !this.visible(owner.physics, at, enemy.position)) continue;
      enemy.damage(damage * 0.5, owner.position);
      if (++extra >= 3) break;
    }
  }

  dispose(): void { this.projectiles.shots.clear(); }

  visible(physics: PhysicsWorld, from: Vector3, to: Vector3): boolean {
    this.origin.copy(from).y += 1;
    this.direction.copy(to).sub(from);
    const distance = this.direction.length();
    return distance < 0.01 || !physics.raycast(this.origin, this.direction.divideScalar(distance), distance);
  }

  victim(physics: PhysicsWorld, from: Vector3, range: number): NpcFighter | undefined {
    let result: NpcFighter | undefined,
      best = range * range;
    for (const person of this.people) {
      const d = person.position.distanceToSquared(from);
      if (
        person.physics === physics &&
        person.alive &&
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

export function inkFighter(ctx: GameContext, physics: PhysicsWorld, position: Vector3, person: string, job: NpcJobKey = 'villager'): NpcFighter {
  return new NpcFighter(npcBattles(ctx), physics, position, () => {
    if (ctx.arena?.inside) return;
    const {x,y,z} = position;
    ctx.apply({kind:'infectNpc', person, site:{scene:ctx.scenes.active.ref,x,y,z}});
  }, job);
}

export function populationSurvey(ctx:GameContext, physics:PhysicsWorld,
  hasHealthy:(healthy:(id:string,p:{x:number;z:number})=>boolean)=>boolean):()=>void {
  const surveys = npcBattles(ctx).census;
  const check = (area:PhysicsWorld, x:number, z:number) => area === physics && hasHealthy(
    (id,p) => !ctx.state.infectedPeople.has(id) && inInfectionArea({x,z},p));
  surveys.add(check);
  return () => { surveys.delete(check); };
}

/** A defender can close the gap, but stays within sight of the spot where the fight started. */
export class NpcFighter {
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
  approachHeading?: number;
  voiceSeed: number;
  constructor(
    readonly battles: NpcBattles,
    readonly physics: PhysicsWorld,
    readonly position: Vector3,
    private readonly onDefeated?: () => void,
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
  get busy(): boolean {
    return this.down > 0 || !!this.target || !!this.alarmRole || !!this.patient || this.healing > 0;
  }
  get alarmRole(): 'report' | 'help' | undefined { return this.battles.alarms.role(this); }
  get running(): boolean { return !!this.alarmRole && this.approachHeading !== undefined; }
  get attackDamage(): number { return this.job.damage * (1 + (this.encouraged > 0 ? this.encouragement : 0)); }
  damage(amount: number, attacker?: NpcEnemy): void {
    if (!this.alive || amount <= 0) return;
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
      this.onDefeated?.();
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
    const response = this.alarmRole;
    if (response === 'report' && this.alive) {
      this.target = undefined;
      this.swing = -1;
      this.patient = undefined;
      this.battles.alarms.report(this, dt, ground ?? (() => this.position.y), visitors);
      return;
    }
    if (this.target && !this.target.alive()) {
      this.target = undefined;
      this.swing = -1;
    }
    if (response === 'help' && this.alive) this.target = this.battles.alarms.enemy(this);
    else if (this.searchIn <= 0) {
      this.searchIn = 0.25;
      if (!this.target) this.guardSpot.copy(this.position);
      let best = this.job.notice ** 2;
      this.target = undefined;
      for (const enemy of this.battles.enemies) {
        const d = enemy.position.distanceToSquared(this.position);
        if (
          enemy.physics === this.physics &&
          enemy.alive() &&
          d < best &&
          enemy.position.distanceToSquared(this.guardSpot) <= this.job.notice ** 2 &&
          Math.abs(enemy.position.y - this.position.y) < (this.job.projectile ? 8 : 1.8) &&
          this.battles.visible(this.physics, this.position, enemy.position)
        ) {
          this.target = enemy;
          best = d;
        }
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
      if (!this.landed && this.swing >= 0.35) {
        this.landed = true;
        if (
          distance < range && visible
        ) {
          if (this.job.projectile) this.battles.projectiles.fire(this, target);
          else this.battles.strike(this, target, this.attackDamage, this.position, this.job.splash);
        }
      }
      if (this.swing >= 0.75) this.swing = -1;
    } else if (
      this.cooldown <= 0 &&
      distance < range && visible
    ) {
      this.swing = 0;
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
    this.battles.projectiles.remove(this);
    this.battles.alarms.remove(this);
    this.disposed = true;
    this.battles.people.delete(this);
  }
}
