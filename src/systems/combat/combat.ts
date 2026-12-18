import { heroCombatKey, type HeroSelection } from '@/content/player-model-roster';
import { humanAttack } from '@/content/role-combat';
import { STARTING_INK_MODEL } from '@/content/wild-models';
// Player health, death and respawn, plus the registry of things that can be shot. Weapons call
// shoot(); monster groups register a TargetSource; nothing else needs to know about either.
import * as THREE from 'three';
import { ARENA } from '@/content/arena';
import { TUNING } from '@/content/tuning';
import type { CombatApi, GameContext, HitOptions, ShotResult, System, TargetHit, TargetSource } from '@/game/types';
import { worldRef } from '@/game/types';
import { afterArmor, levelOf, stats } from '@/world/progression';
import { inInkTurf } from '@/world/faction-combat';
import { inkLevel, inkStrength } from '@/world/infection';
import { ATTRIBUTES } from '@/content/progression';
import { inkStats } from '@/content/ink-player';
import { npcBattles } from './npc-combat';

const C = TUNING.combat;
const F = C.feel;
const DEATH_PAUSE = 1.2;

export class CombatSystem implements System, CombatApi {
  readonly id = 'combat';
  hp: number = C.playerHp;
  alive = true;
  private readonly sources = new Set<TargetSource>();
  private sinceHurt = Infinity;
  private grace = 0;
  private wasObserving: boolean;
  private deadFor = 0;
  private readonly fellAt = new THREE.Vector3();
  shieldLeft = 0;
  private shieldT = 0;
  /** In the arena: health is the server's (see serverHealth). */
  private byServer = false;
  private appliedInkHealth = 0;
  private lastRole: string | undefined;
  private wasInfected = false;

  constructor(private readonly ctx: GameContext, private readonly inkModel: () => string = () => STARTING_INK_MODEL,
    private readonly character: () => string | HeroSelection | undefined = () => ctx.player?.currentLook) {
    this.wasObserving = ctx.state.observing;
    this.appliedInkHealth = this.inkHealth;
    this.wasInfected = this.infected;
    this.lastRole = this.roleKey();
    this.hp = this.maxHp;
  }

  private roleKey(): string | undefined {
    if (this.infected) return this.inkModel();
    const look = this.character();
    return look && typeof look !== 'string' ? heroCombatKey(look) : look;
  }

  get infected(): boolean {
    return !!this.ctx.state.infectedAt && !this.byServer && !this.ctx.arena?.inside;
  }

  /** Grows with level and the health attribute; in the arena everyone has the same. */
  get maxHp(): number {
    if (this.byServer) return ARENA.hp;
    return this.infected ? inkStats(this.ctx.state.infectedAt!, this.inkModel()).maxHp : stats(this.ctx.state.growth).maxHp + (humanAttack(this.character())?.hp ?? C.playerHp) - C.playerHp;
  }

  private get inkHealth(): number {
    return this.byServer ? 0 : this.maxHp - stats(this.ctx.state.growth).maxHp;
  }

  private syncInkHealth(): void {
    const bonus = this.inkHealth;
    const role = this.roleKey();
    const switchedModel = this.wasInfected === this.infected && this.lastRole !== role;
    this.lastRole = role;
    if (this.wasInfected !== this.infected) {
      this.wasInfected = this.infected;
      this.shieldLeft = this.shieldT = 0;
    }
    if (bonus === this.appliedInkHealth) return;
    if (this.alive) {
      const change = bonus - this.appliedInkHealth;
      this.hp = switchedModel
        ? Math.min(this.maxHp, this.hp * this.maxHp / (this.maxHp - change))
        : Math.min(this.maxHp, Math.max(1, this.hp + change));
    }
    this.appliedInkHealth = bonus;
  }

  serverHealth(on: boolean): void {
    if (on === this.byServer) return;
    this.byServer = on;
    this.appliedInkHealth = this.inkHealth;
    // in or out, full health and on their feet
    this.hp = this.maxHp;
    this.alive = true;
    this.shieldLeft = 0;
    this.sinceHurt = Infinity;
  }

  hit(amount: number, hp: number, from: THREE.Vector3 | null): void {
    if (!this.byServer) return;
    const before = this.hp;
    this.hp = hp;
    this.sinceHurt = 0;
    // the feel of being hit: the server's numbers, this game's flinch
    this.ctx.events.emit('player:hurt', {
      amount: Math.max(0, before - hp),
      absorbed: Math.max(0, amount - (before - hp)),
      from: from ? { x: from.x, y: from.y, z: from.z } : null,
      melee: false,
    });
  }

  fall(): void {
    if (!this.byServer || !this.alive) return;
    this.alive = false;
    this.hp = 0;
    // nothing is lost in the arena
    this.ctx.events.emit('player:died', { lostInk: 0 });
  }

  rise(pos: THREE.Vector3, yaw: number): void {
    if (!this.byServer) return;
    this.ctx.player.teleport(pos, yaw);
    this.hp = this.maxHp;
    this.alive = true;
    this.grace = ARENA.grace;
    this.sinceHurt = Infinity;
  }

  addTargets(source: TargetSource): () => void {
    this.sources.add(source);
    return () => this.sources.delete(source);
  }

  private traceShot(origin: THREE.Vector3, dir: THREE.Vector3, range: number, includeTargets: boolean) {
    const wall = this.ctx.scenes.active.physics.raycast(origin, dir, range);
    const wallDist = wall?.dist ?? range;
    let best: ReturnType<TargetSource['raycast']> = null;
    if (includeTargets) {
      for (const s of this.sources) {
        const hit = s.raycast(origin, dir, wallDist);
        if (hit && (!best || hit.dist < best.dist)) best = hit;
      }
    }
    return { wall, wallDist, best };
  }

  aimDistance(origin: THREE.Vector3, dir: THREE.Vector3, range: number, includePeers = true): number {
    const { wallDist, best } = this.traceShot(origin, dir, range, !this.infected);
    const localHit = this.infected ? npcBattles(this.ctx).personOnRay(this.ctx.scenes.active.physics, origin, dir, wallDist) : best;
    const limit = localHit?.dist ?? wallDist;
    return includePeers ? this.ctx.net?.peerAimDistance?.(limit) ?? limit : limit;
  }

  shoot(origin: THREE.Vector3, dir: THREE.Vector3, range: number, damage: number, feel?: HitOptions): ShotResult {
    if (this.ctx.state.observing) return { point: origin.clone().addScaledVector(dir, range), hitTarget: false, hitWorld: false, killed: false };
    const { wall, wallDist, best } = this.traceShot(origin, dir, range, true);
    const point = origin.clone().addScaledVector(dir, best?.dist ?? wallDist);
    const hitWorld = !best && wall !== null;
    const field = feel?.field;
    if (!best && (!wall || !field)) return { point, hitTarget: false, hitWorld, killed: false };

    // Resolve before damage callbacks can remove a group or spawn new monsters.
    const nearby = field && this.fieldTargets(point, best?.targetId, best ? undefined : wall?.normal, field);
    const heavy = feel?.heavy ?? (damage >= 80);
    const opts = { ...feel, knock: heavy ? 5.5 : 2.2, heavy };
    let killed = best?.damage(damage, origin, opts) ?? false;
    if (nearby) {
      for (const { hit, factor } of nearby) {
        if (hit.damage(damage * factor, point, opts)) killed = true;
      }
    }
    if (best || nearby?.length) this.ctx.events.emit('shot:hit', { killed, heavy });
    return { point, hitTarget: !!best, hitWorld, killed };
  }

  private fieldTargets(
    point: THREE.Vector3,
    primaryId: number | undefined,
    normal: THREE.Vector3 | undefined,
    field: NonNullable<HitOptions['field']>,
  ) {
    const targets: { hit: TargetHit; factor: number }[] = [];
    if (!(field.radius > 0) || !field.factors.length) return targets;
    const nearby: TargetHit[] = [];
    for (const source of this.sources) nearby.push(...source.inSphere(point, field.radius));
    nearby.sort((a, b) => a.dist - b.dist);

    // Starting on the surface can miss the wall or hit the ground at t=0.
    const start = normal ? point.clone().addScaledVector(normal, 0.02) : point;
    const toward = new THREE.Vector3();
    const seen = new Set<number>();
    if (primaryId !== undefined) seen.add(primaryId);
    for (const hit of nearby) {
      const { targetId, fieldPoint } = hit;
      if (targetId === undefined || !fieldPoint || seen.has(targetId)) continue;
      toward.copy(fieldPoint).sub(start);
      const distance = toward.length();
      if (distance && this.ctx.scenes.active.physics.raycast(start, toward.normalize(), distance)) continue;
      seen.add(targetId);
      targets.push({ hit, factor: field.factors[targets.length]! });
      if (targets.length === field.factors.length) break;
    }
    return targets;
  }

  strike(
    origin: THREE.Vector3,
    dir: THREE.Vector3,
    range: number,
    halfAngle: number,
    damage: number,
    feel?: HitOptions,
  ): number {
    if (this.ctx.state.observing) return 0;
    let n = 0;
    let killed = false;
    for (const s of this.sources)
      for (const hit of s.inArc(origin, dir, range, halfAngle)) {
        n++;
        if (hit.damage(damage, origin, { knock: F.knockMelee, heavy: true, ...feel })) killed = true;
      }
    if (n) this.ctx.events.emit('shot:hit', { killed, heavy: feel?.heavy ?? true });
    return n;
  }

  blast(point: THREE.Vector3, radius: number, damage: number, knock = 0): number {
    if (this.ctx.state.observing) return 0;
    let n = 0;
    let killed = false;
    let direct = false;
    for (const s of this.sources)
      for (const hit of s.inSphere(point, radius)) {
        n++;
        const near = 1 - Math.min(1, hit.dist / radius);
        // a shell bursting on (or right by) a target is a direct hit
        const heavy = knock > 0 && hit.dist < 1;
        direct ||= heavy;
        if (hit.damage(damage * (0.4 + 0.6 * near), point, { knock: knock * near, heavy })) killed = true;
      }
    if (n) this.ctx.events.emit('shot:hit', { killed, heavy: direct });
    return n;
  }

  probe(point: THREE.Vector3, radius: number): boolean {
    for (const s of this.sources) if (s.inSphere(point, radius).length) return true;
    return false;
  }

  shield(amount: number, seconds: number): void {
    this.shieldLeft = Math.max(this.shieldLeft, amount);
    this.shieldT = seconds;
  }

  // Online choices arrive as a player slice. A hit can arrive before the next update.
  private syncTraveller(): void {
    const { state, events } = this.ctx;
    if (state.observing === this.wasObserving) return;
    this.wasObserving = state.observing;
    if (state.observing || this.byServer || this.ctx.arena?.inside) return;
    this.grace = Math.max(this.grace, C.respawnGrace);
    events.emit('player:joinedFaction', { faction: state.infectedAt ? 'ink' : 'villager' });
    events.emit('toast', { text: `入潮保护 · ${C.respawnGrace} 秒内免受伤害`, seconds: C.respawnGrace });
  }

  damagePlayer(
    amount: number,
    from?: THREE.Vector3,
    opts: { readonly melee?: boolean; readonly fall?: boolean; readonly inkMonster?: boolean; readonly inkBlow?: number; readonly duelMaxHp?: number } = {},
  ): number {
    this.syncTraveller();
    // in the arena only the server hurts the player
    if (this.ctx.state.observing || !this.alive || this.grace > 0 || this.byServer || (opts.inkMonster && this.infected)) return 0;
    const melee = opts.melee === true;
    if (melee && from) {
      // a blow shoves the player away from it and checks their stride for a moment
      const p = this.ctx.player.position;
      const away = new THREE.Vector3(p.x - from.x, 0, p.z - from.z);
      if (away.lengthSq() < 1e-6) away.copy(this.ctx.player.forward).negate().setY(0);
      this.ctx.player.knock(away.normalize(), F.knockPlayer);
      this.ctx.player.slow(F.slowFactor, F.slowSeconds);
    }
    this.syncInkHealth();
    // Keep one health bar in mixed fights. A player hit removes the same fraction
    // of it regardless of the victim's PvE health, armour or weapon shield.
    const incoming = opts.duelMaxHp !== undefined ? (amount / opts.duelMaxHp) * this.maxHp :
      this.infected ? amount * inkStats(this.ctx.state.infectedAt!, this.inkModel()).damageFactor :
        afterArmor(amount, stats(this.ctx.state.growth));
    const absorbed = opts.duelMaxHp === undefined ? Math.min(this.shieldLeft, incoming) : 0;
    this.shieldLeft -= absorbed;
    const hpBefore = this.hp;
    this.hp = Math.max(0, this.hp - (incoming - absorbed));
    if (opts.duelMaxHp !== undefined && this.hp < 1e-8) this.hp = 0;
    const lost = hpBefore - this.hp;
    this.sinceHurt = 0;
    this.ctx.events.emit('player:hurt', {
      amount: lost,
      absorbed,
      from: from ? { x: from.x, y: from.y, z: from.z } : null,
      melee,
      fall: opts.fall,
    });
    if (this.hp <= 0) this.die(opts.fall, opts.inkMonster, opts.inkBlow);
    return lost;
  }

  private die(fall = false, inkMonster = false, inkBlow?: number): void {
    this.alive = false;
    this.deadFor = 0;
    const p = this.ctx.player.position;
    this.fellAt.copy(p);
    const before = this.ctx.state.inventory.ink;
    const { growth, infectedAt } = this.ctx.state;
    const oldLevel = infectedAt ? inkLevel(infectedAt.kills) : levelOf(growth.xp);
    const oldAttrs = { ...growth.attrs };
    const oldPoints = growth.points;
    const oldXp = growth.xp;
    this.ctx.apply({ kind: 'death', ...(inkBlow ? { inkBlow } : {}), ...(inkMonster ? {inkMonster: true as const} : {}), scene: worldRef(this.ctx.scenes.active.ref), x: p.x, y: p.y, z: p.z });
    const lost = before - this.ctx.state.inventory.ink;
    this.ctx.events.emit('player:died', { lostInk: lost });
    const cause = fall ? '摔倒了' : '你被击败了';
    const losses = [];
    const currentLevel = infectedAt ? inkLevel(this.ctx.state.infectedAt?.kills) : levelOf(growth.xp);
    if (currentLevel < oldLevel) losses.push(`等级 ${oldLevel} → ${currentLevel}`);
    else if (!infectedAt && growth.xp < oldXp) losses.push(`经验 −${oldXp - growth.xp}`);
    const lostStacks = infectedAt ? inkStrength(infectedAt) - inkStrength(this.ctx.state.infectedAt) : 0;
    if (lostStacks > 0) losses.push(`同化加成 −${lostStacks} 层`);
    const attr = ATTRIBUTES.find(a => growth.attrs[a.key] < oldAttrs[a.key]);
    if (attr) losses.push(`${attr.name}加点 −1`);
    if (growth.points < oldPoints) losses.push('可用属性点 −1');
    if (lost > 0) losses.push(`掉了 ${lost} 墨`);
    this.ctx.events.emit('toast', {
      // the objective then points back to the dropped ink
      text: [cause, ...losses].join('，'),
      seconds: 5,
    });
  }

  private respawn(): void {
    this.ctx.player.teleport(this.fellAt, this.ctx.player.yaw);
    this.hp = this.maxHp;
    this.alive = true;
    this.grace = C.respawnGrace;
    this.sinceHurt = Infinity;
  }

  update(dt: number): void {
    this.syncInkHealth();
    this.grace = Math.max(0, this.grace - dt);
    this.syncTraveller();
    this.shieldT -= dt;
    if (this.shieldT <= 0) this.shieldLeft = 0;
    if (!this.alive) {
      // in the arena the server says when to get up (rise)
      this.deadFor += dt;
      if (this.deadFor >= DEATH_PAUSE && !this.byServer) this.respawn();
      return;
    }
    this.sinceHurt += dt;
    if (this.byServer) return;
    const regenDelay =
      this.infected && inInkTurf(this.ctx.state, this.ctx.wilderness, worldRef(this.ctx.scenes.active.ref), this.ctx.player.position)
        ? C.inkTurfRegenDelay
        : C.regenDelay;
    if (this.sinceHurt >= regenDelay && this.hp < this.maxHp)
      this.hp = Math.min(this.maxHp, this.hp + C.regenPerSecond * dt);
  }
}
