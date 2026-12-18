// A group of ink monsters living in one scene. Spawned from ENEMIES data, moved with the same
// AABB physics as the player, registered with ctx.combat so weapons can hit them.
//
// AI: notice the player within `aggro` metres with line of sight. With the player in sight,
// blots run straight at them and bite, spitters keep their distance and spit, weasels close in,
// crouch and spring straight through where the player stood. Out of sight,
// a monster follows an A* path over the scene's NavGrid (re-planned every ~1 s, with long
// searches shared over several frames). A monster dragged too far from its post gives up and paths home.
// With no target it strolls between nearby spots, pausing independently between walks.
// Local collider routes handle walls missed by the scene grid. A monster that runs into a ledge
// no higher than `combat.monsterJump`, with room on top, jumps up onto it.
//
// Hits: a big enough hit during the wind-up breaks the attack (破招) and leaves it reeling;
// blades and shells shove it back; a heavy hit freezes its drawn pose for a moment.
// design: docs/game-design.md section 8
import { perfCounter } from '@/game/perf-counters';
import { monsterSize, npcInk } from '@/systems/figures/ink-transition';
import * as THREE from 'three';
import { localDetourSteps } from '@/world/nav/local-detour';
import { ENEMIES, type EnemyDef } from '@/content/enemies';
import { inkCombatModel } from '@/content/player-model-roster';
import { CONTACT_PHASE } from '@/content/attack-motion';
import { color } from '@/content/palette';
import { TUNING } from '@/content/tuning';
import { type Body, type PhysicsWorld, makeBody } from '@/engine/physics/world';
import { avoidPerson, entersPerson } from '@/engine/physics/character-contact';
import { ALWAYS_COLOR, GeometryBuilder } from '@/engine/render/geometry-builder';
import type { Point3 } from '@/game/events';
import type { GameContext, HitOptions, TargetHit, TargetSource } from '@/game/types';
import { findPathSteps, type NavGrid, type Waypoint } from '@/world/nav/path';
import { WATER_LEVEL } from '@/world/wilderness/water-level';
import { calendarAt, calendarClock } from '@/world/climate/calendar';
import { dayHours } from '@/engine/render/daylight';
import { npcBattles, Regroup, type NpcFighter, type NpcEnemy } from './npc-combat';
import { MonsterFigures, type Pose } from './monster-figure';
import { MonsterContacts } from './monster-contacts';

const FEEL = TUNING.combat.feel;
/** A hit's flinch lasts 0.12 s; the colour flash shows while more than this is left. */
const FLASH_AFTER = 0.05;

const GRAVITY = 22;
const ACCEL = 18;
const SPIT_GRAVITY = 6;
const SPIT_LIFE = 3;
/** New path searches and local detours allowed per frame across the whole group. */
const PLANS_PER_FRAME = 3;
/** A long or unreachable route must yield before it holds up movement and drawing. */
const PATH_MS = 1.5;
// Cold terrain yields much smaller pieces than A* expansions. The time budget still
// governs expensive work; cheap preparation should not take seconds just to resume.
const PATH_STEPS_PER_FRAME = 128;
/** Line-of-sight checks are refreshed this often (seconds). */
const SIGHT_INTERVAL = 0.25;

/** Seconds of a melee swing; the blow lands at `MELEE_LANDS` of it. */
const MELEE_TIME = 0.5;
const MELEE_LANDS = 0.55;
/** Seconds of a spit; the ink leaves at `SPIT_LEAVES` of it. */
const SPIT_TIME = 0.6;
const SPIT_LEAVES = 0.45;
/** Seconds of a lunge: a crouch until `LUNGE_GOES` of it, then the dash. It keeps turning to
 * follow the player until `LUNGE_AIMED`; stepping aside after that, before the dash, dodges it. */
const LUNGE_TIME = 0.95;
const LUNGE_AIMED = 0.22;
const LUNGE_GOES = 0.42;
/** A dash hits the player when it passes this close to them (metres, from the body's middle). */
const LUNGE_REACH = 1.1;
/** Seconds a defeated monster takes to melt into a puddle. */
const MELT_TIME = 0.6;
/** Monsters farther than this from the camera are not drawn (a few pixels tall by then, and
 * every one of their parts costs a draw in the view and again in the sun's shadow pass). */
const DRAW_RANGE = 130;
/** Drawn a little outside the view too, so a shadow cast in from just off screen still falls. */
const VIEW_MARGIN = 6;
/** Extra height cleared on a jump, so the body's feet pass over the lip. */
const JUMP_MARGIN = 0.35;
/** How far ahead of its body a monster looks for a ledge. */
const LEDGE_PROBE = 0.35;
const DROWN_TIME = 1.3;
const KNOCK_TIME = 0.3;
const ROAM_RADIUS = 6;
/** Seconds after a hit that a monster keeps after its attacker, however far away. */
const PROVOKED_TIME = 12;
/** A grudge fades with this time constant, seconds. */
const GRUDGE_FADE = 6;
/** Its current target counts as this many metres closer, so it does not switch on every blow. */
const STICK = 3;
/** Furthest an attacker can draw it from its post, metres. */
const PROVOKED_LEASH = 150;
/** Out of a fight this long, it recovers this share of its health a second. */
const RECOVER_AFTER = 8;
const RECOVER_RATE = 0.1;

const grudgeHeat = (g: { heat: number; at: number }, now: number) => g.heat * Math.exp(-(now - g.at) / GRUDGE_FADE);

/** Ids are unique across every group, so overlays can track one monster. */
let nextId = 1;
// City, infection and wilderness groups share the same physical space.
const contacts = new WeakMap<PhysicsWorld, MonsterContacts<Monster>>();

interface Monster {
  readonly regroup: Regroup;
  victim?: NpcFighter;
  foe?: NpcEnemy;
  /** Damage taken from each attacker lately, and when it last came. */
  readonly grudges: Map<NpcFighter | 'player', { heat: number; at: number }>;
  /** Seconds since it was last hit. */
  calmT: number;
  readonly id: number;
  readonly def: EnemyDef;
  readonly hitCenterHeight: number;
  readonly body: Body;
  /** Distant guards can stay at their spawn until their first active physics update. */
  fresh: boolean;
  readonly home: THREE.Vector3;
  /** Natural markings on the ink body, as palette indices. */
  readonly accents: readonly number[];
  yaw: number;
  /** Walk cycle phase. */
  walk: number;
  /** An attack under way: its kind, progress 0..1, and whether it has landed / fired. */
  act: { kind: 'melee' | 'spit' | 'lunge'; t: number; done: boolean; sprang?: boolean; dx?: number; dz?: number } | null;
  /** -1 while alive; 0..1 while melting after defeat. */
  melt: number;
  readonly tag: string;
  readonly key: string | undefined;
  readonly onDefeat: ((byNpc: boolean, position: Point3) => void) | undefined;
  hp: number;
  aggro: boolean;
  attackT: number;
  detour: { goal: Waypoint; path: Waypoint[]; pursuing: boolean } | null;
  detourRetry: number;
  travelSpeed: number;
  strafe: number;
  hurtT: number;
  knockT: number;
  waterT: number;
  /** Seconds left reeling from a broken attack: it neither moves nor attacks. */
  stunT: number;
  /** Seconds its drawn pose holds still after a heavy hit, and the pose held. */
  freezeT: number;
  pose: Pose | null;
  aimTarget?: THREE.Vector3;
  dead: boolean;
  canSee: boolean;
  seeT: number;
  path: Waypoint[] | null;
  repathT: number;
  jumpT: number;
  readonly roamRadius: number;
  roamGoal: Waypoint | null;
  roamWait: number;
  roamTime: number;
  roamBlocked: number;
  returning: boolean;
  /** Accumulated dt for mid-distance idle simulation throttling. */
  simDt: number;
}

interface Spit {
  readonly tint: number;
  readonly model?: string;
  readonly attacker?: NpcEnemy;
  readonly victim?: NpcFighter;
  readonly pos: THREE.Vector3;
  readonly vel: THREE.Vector3;
  readonly damage: number;
  readonly mesh: THREE.Mesh;
  life: number;
}

interface DetourPlan {
  origin: THREE.Vector3;
  goal: Waypoint;
  pursuing: boolean;
  steps: Generator<void, Waypoint[]>;
  frame: number;
}

interface PathPlan {
  readonly nav: NavGrid;
  readonly goal: Waypoint;
  readonly steps: Generator<void, Waypoint[] | null>;
  frame: number;
}

let spitGeometry: THREE.BufferGeometry | null = null;
function spitGeo(): THREE.BufferGeometry {
  if (!spitGeometry) {
    const b = new GeometryBuilder();
    b.mesh(new THREE.IcosahedronGeometry(0.22, 0), new THREE.Matrix4(), ENEMIES[0]!.body, ALWAYS_COLOR);
    spitGeometry = b.build();
  }
  return spitGeometry;
}

const _to = new THREE.Vector3();
const _localOrigin = new THREE.Vector3();
const _localDir = new THREE.Vector3();
const _up = new THREE.Vector3(0, 1, 0);
const _view = new THREE.Frustum();
const _viewMatrix = new THREE.Matrix4();
const _sphere = new THREE.Sphere();
const _dir = new THREE.Vector3();
const _eye = new THREE.Vector3();
const _sight = new THREE.Vector3();

export interface SpawnOptions {
  readonly roamRadius?: number;
  readonly destination?: Waypoint;
  /** Group label for removing a garrison or an unloaded camp together. */
  readonly tag: string;
  readonly onDefeat?: (byNpc: boolean, position: Point3) => void;
  /** Optional habitat accents for the markings on the body. */
  readonly accents?: readonly number[];
  /** Its saved identity (a stronghold slot, a wild monster id), so a defeat elsewhere (another
   * player's, in a server world) can take it away here too. */
  readonly key?: string;
}

export class MonsterGroup implements TargetSource {
  private readonly monsters: Monster[] = [];
  private readonly spits: Spit[] = [];
  private readonly freeSpits: THREE.Mesh[] = [];
  private readonly release: () => void;
  private plans = 0;
  private pathFrame = 0;
  private readonly pathPlans = new Map<Monster, PathPlan>();
  private readonly detourPlans = new Map<Monster, DetourPlan>();
  private nextDetour = false;
  private readonly figures: MonsterFigures;
  private readonly contacts: MonsterContacts<Monster>;
  private readonly nearby: Monster[] = [];
  private readonly stopCounters = [
    perfCounter('monsters', () => this.monsters.length),
    perfCounter('monster path plans', () => this.pathPlans.size + this.detourPlans.size),
  ];
  /** Walkability of the scene, optional for local routes. */
  nav: NavGrid | null = null;

  constructor(
    private readonly ctx: GameContext,
    private readonly physics: PhysicsWorld,
    private readonly root: THREE.Object3D,
    private readonly material: THREE.Material,
  ) {
    this.release = ctx.combat.addTargets(this);
    this.figures = new MonsterFigures(root, material);
    let bodies = contacts.get(physics);
    if (!bodies) contacts.set(physics, (bodies = new MonsterContacts()));
    this.contacts = bodies;
  }

  spawn(type: number, pos: THREE.Vector3, opts: SpawnOptions): void {
    const def: EnemyDef = ENEMIES[type]!;
    const m: Monster = {
      id: nextId++,
      def,
      body: makeBody(pos, def.halfWidth, def.height, 0.55),
      fresh: true,
      hitCenterHeight: ((def.hitBottom ?? 0) + def.height) / 2,
      home: opts.destination ? new THREE.Vector3(opts.destination.x, pos.y, opts.destination.z) : pos.clone(),
      roamRadius: opts.roamRadius ?? ROAM_RADIUS,
      accents: opts.accents?.length ? opts.accents : [color('red')],
      yaw: Math.random() * Math.PI * 2,
      walk: Math.random() * Math.PI * 2,
      act: null,
      melt: -1,
      tag: opts.tag,
      key: opts.key,
      onDefeat: opts.onDefeat,
      hp: def.hp,
      aggro: false,
      regroup: new Regroup(),
      attackT: Math.random() * def.attack.cooldown,
      detour: null,
      detourRetry: 0,
      travelSpeed: 0,
      jumpT: 0,
      strafe: Math.random() < 0.5 ? 1 : -1,
      hurtT: 0,
      knockT: 0,
      waterT: 0,
      calmT: 0,
      grudges: new Map(),
      stunT: 0,
      freezeT: 0,
      pose: null,
      dead: false,
      canSee: false,
      seeT: Math.random() * SIGHT_INTERVAL,
      path: null,
      repathT: 0,
      roamGoal: null,
      roamWait: 1.2 + Math.random() * 2.5,
      roamTime: 0,
      roamBlocked: 0,
      returning: false,
      simDt: 0,
    };
    this.monsters.push(m);
    this.contacts.add(m);
    m.foe = {
      elite: def.elite,
      get attacking() { return m.aggro && !m.regroup.goal ? m.victim : undefined; },
      position: m.body.pos,
      radius: def.halfWidth,
      height: def.height,
      physics: this.physics,
      alive: () => !m.dead,
      damage: (amount, from, by) => {
        if (by) this.hurtBy(m, by, amount);
        this.hitOn(m, 0).damage(amount, from, { byNpc: true });
      },
    };
    npcBattles(this.ctx).enemies.add(m.foe);
  }
  /** Living monsters, for objectives and the HUD. */
  living(tag?: string): THREE.Vector3[] {
    return this.monsters.filter((m) => !m.dead && (!tag || m.tag === tag)).map((m) => m.body.pos);
  }

  positionOf(key: string): THREE.Vector3 | undefined {
    return this.monsters.find(m => !m.dead && m.key === key)?.body.pos;
  }

  /** Stable identities and actual positions, used to observe wilderness occupation. */
  occupants(): { id: string; x: number; z: number }[] {
    return this.monsters.filter(m => !m.dead && m.key !== undefined)
      .map(m => ({ id: m.key!, x: m.body.pos.x, z: m.body.pos.z }));
  }

  /** Remove every monster with this tag without issuing rewards. */
  clear(tag: string): void {
    for (const m of this.monsters) if (m.tag === tag && !m.dead) this.remove(m);
  }

  /** Whether the monster with this key is out and alive. */
  has(key: string): boolean {
    return this.monsters.some((m) => m.key === key && !m.dead);
  }

  /** Take away the monster with this key, without rewards: someone else defeated it. */
  dismiss(key: string): void {
    for (const m of this.monsters) if (m.key === key && !m.dead) this.remove(m);
  }

  raycast(o: THREE.Vector3, d: THREE.Vector3, max: number): TargetHit | null {
    let best: Monster | null = null;
    let bestT = max;
    for (const m of this.monsters) {
      if (m.dead) continue;
      const p = m.body.pos;
      const w = m.def.halfWidth;
      _localOrigin.copy(o).sub(p);
      _localDir.copy(d);
      const length = m.def.halfLength ?? w;
      if (m.def.halfLength) {
        _localOrigin.applyAxisAngle(_up, -m.yaw);
        _localDir.applyAxisAngle(_up, -m.yaw);
      }
      const t = slab(_localOrigin, _localDir, -w, m.def.hitBottom ?? 0, -length, w, m.def.height, length);
      if (t !== null && t < bestT) {
        bestT = t;
        best = m;
      }
    }
    return best ? this.hitOn(best, bestT) : null;
  }

  /** A hit on one monster that damages it through the same path as a shot. */
  private hitOn(m: Monster, dist: number, fieldPoint?: Point3): TargetHit {
    return {
      dist,
      targetId: m.id,
      fieldPoint,
      damage: (amount, from, opts: HitOptions = {}) => {
        if (m.dead) return false;
        if (!opts.byNpc && amount > 0) {
          m.regroup.hitByPlayer(this.ctx.state.clock);
          this.hurtBy(m, 'player', amount);
        }
        m.calmT = 0;
        // caught winding up (the blow has not landed, the ink not left): the attack breaks
        const broke = m.act !== null && !m.act.done && amount >= (m.def.poise ?? FEEL.interruptMin);
        if (broke) {
          m.act = null;
          m.stunT = FEEL.interruptStun;
          amount *= FEEL.interruptBonus;
        }
        const dealt = Math.min(amount, m.hp);
        m.hp -= amount;
        m.aggro = true;
        m.hurtT = opts.heavy ? 0.22 : 0.16;
        if (opts.heavy) m.freezeT = FEEL.hitstop;
        if (opts.knock) {
          const b = m.body;
          _to.set(b.pos.x - from.x, 0, b.pos.z - from.z);
          if (_to.lengthSq() > 1e-6) {
            _to.normalize();
            b.vel.x += _to.x * opts.knock;
            b.vel.z += _to.z * opts.knock;
            b.vel.y = Math.max(b.vel.y, 2);
            m.knockT = KNOCK_TIME;
            if (m.act?.kind === 'lunge') m.act = null;
          }
        }
        const at = { x: m.body.pos.x, y: m.body.pos.y + m.hitCenterHeight, z: m.body.pos.z };
        if (dealt > 0) opts.onContact?.(at);
        if (broke && m.hp > 0) this.ctx.events.emit('monster:interrupted', { at, id: m.id });
        if (m.hp > 0) {
          this.ctx.events.emit('monster:hit', {
            at,
            id: m.id,
            amount: dealt,
            hp: m.hp / m.def.hp,
            anchor: m.body.pos,
            height: m.def.height,
          });
          return false;
        }
        this.defeat(m, at, dealt, opts.byNpc);
        return true;
      },
    };
  }

  private hurtBy(m: Monster, by: NpcFighter | 'player', amount: number): void {
    const now = this.ctx.state.clock;
    const held = m.grudges.get(by);
    m.grudges.set(by, { heat: (held ? grudgeHeat(held, now) : 0) + amount, at: now });
    m.seeT = 0;
  }

  inArc(o: THREE.Vector3, d: THREE.Vector3, range: number, halfAngle: number): TargetHit[] {
    const out: TargetHit[] = [];
    const cos = Math.cos(halfAngle);
    for (const m of this.monsters) {
      if (m.dead) continue;
      toMonsterAxis(m, o, _to);
      const dist = Math.max(0, _to.length() - m.def.halfWidth);
      if (dist > range) continue;
      if (_to.normalize().dot(d) < cos && dist > 0.6) continue;
      out.push(this.hitOn(m, dist));
    }
    return out;
  }

  inSphere(p: THREE.Vector3, radius: number): TargetHit[] {
    const out: TargetHit[] = [];
    for (const m of this.monsters) {
      if (m.dead) continue;
      toMonsterAxis(m, p, _to);
      const dist = Math.max(0, _to.length() - m.def.halfWidth);
      if (dist <= radius) out.push(this.hitOn(m, dist, { x: p.x + _to.x, y: p.y + _to.y, z: p.z + _to.z }));
    }
    return out.sort((a, b) => a.dist - b.dist);
  }

  private cancelPlan<T extends PathPlan | DetourPlan>(plans: Map<Monster, T>, m: Monster): void {
    const plan = plans.get(m);
    if (!plan) return;
    plans.delete(m);
    // Close delegated terrain work so its finally blocks release shared preparation.
    plan.steps.return([]);
  }

  private remove(m: Monster): void {
    this.cancelPlan(this.pathPlans, m);
    this.cancelPlan(this.detourPlans, m);
    m.dead = true;
    this.contacts.delete(m);
    if (m.foe) npcBattles(this.ctx).enemies.delete(m.foe);
    // it stays drawn while it melts away
    m.melt = 0;
    m.act = null;
  }

  private defeat(m: Monster, at: Point3, amount: number, byNpc = false): void {
    m.hp = 0;
    this.remove(m);
    if (!byNpc) this.ctx.events.emit('monster:died', { at, id: m.id, amount });
    const p = m.body.pos;
    const y = this.physics.groundBelow(p.x, p.y + 0.5, p.z, 100) ?? p.y;
    m.onDefeat?.(byNpc, new THREE.Vector3(p.x, y, p.z));
  }

  private sees(m: Monster, eye: THREE.Vector3): boolean {
    const p = m.body.pos;
    _eye.set(p.x, p.y + m.def.height * 0.8, p.z);
    _sight.subVectors(eye, _eye);
    const dist = _sight.length();
    if (dist < 1e-3) return true;
    const hit = this.physics.raycast(_eye, _sight.divideScalar(dist), dist);
    return hit === null;
  }

  /**
   * Height of a ledge just ahead in the direction it is heading (`_dir`), if it can jump onto
   * it: higher than a step, no higher than `monsterJump`, with headroom for its body on top.
   */
  private ledgeAhead(m: Monster): number | null {
    const p = m.body.pos;
    const len = Math.hypot(_dir.x, _dir.z);
    if (len < 1e-3) return null;
    const reach = m.def.halfWidth + LEDGE_PROBE;
    const x = p.x + (_dir.x / len) * reach;
    const z = p.z + (_dir.z / len) * reach;
    const top = TUNING.combat.monsterJump + JUMP_MARGIN;
    // look down from just above the highest ledge it could take; starting inside a taller
    // wall finds nothing, which is the answer we want
    const down = this.physics.raycast({ x, y: p.y + top, z }, { x: 0, y: -1, z: 0 }, top);
    if (!down) return null;
    const rise = down.point.y - p.y;
    if (rise <= m.body.stepHeight || rise > TUNING.combat.monsterJump) return null;
    const up = this.physics.raycast({ x, y: down.point.y + 0.05, z }, { x: 0, y: 1, z: 0 }, m.def.height);
    return up ? null : rise;
  }

  /** Point _dir along a path to `goal`, planning one if needed and allowed. */
  private follow(m: Monster, goal: Waypoint): void {
    const p = m.body.pos;
    if (!this.nav) {
      this.cancelPlan(this.pathPlans, m);
      _dir.set(goal.x - p.x, 0, goal.z - p.z).normalize();
      return;
    }
    let pending = this.pathPlans.get(m);
    if (
      pending &&
      (pending.nav !== this.nav ||
        Math.hypot(goal.x - pending.goal.x, goal.z - pending.goal.z) > this.nav.cell * 2)
    ) {
      this.cancelPlan(this.pathPlans, m);
      pending = undefined;
    }
    if (pending) pending.frame = this.pathFrame;
    else if (m.repathT <= 0 && this.plans < PLANS_PER_FRAME) {
      this.plans++;
      const target = { x: goal.x, z: goal.z };
      this.pathPlans.set(m, {
        nav: this.nav,
        goal: target,
        frame: this.pathFrame,
        steps: findPathSteps(this.nav, { x: p.x, z: p.z }, target),
      });
    }
    while (m.path && m.path.length && Math.hypot(m.path[0]!.x - p.x, m.path[0]!.z - p.z) < 1.0)
      m.path.shift();
    const wp = m.path?.[0] ?? goal;
    _dir.set(wp.x - p.x, 0, wp.z - p.z);
    if (_dir.lengthSq() > 1e-6) _dir.normalize();
  }

  /** Share the frame budget fairly; keep walking while a replacement route is prepared. */
  private planPaths(): void {
    for (const [m, plan] of this.pathPlans)
      if (m.dead || plan.frame !== this.pathFrame || plan.nav !== this.nav) this.cancelPlan(this.pathPlans, m);
    for (const [m, plan] of this.detourPlans)
      if (m.dead || plan.frame !== this.pathFrame) this.cancelPlan(this.detourPlans, m);
    const until = performance.now() + PATH_MS;
    for (
      let step = 0;
      step < PATH_STEPS_PER_FRAME && (this.pathPlans.size || this.detourPlans.size) && performance.now() < until;
      step++
    ) {
      // Coarse routes and body-sized avoidance share one budget; neither can starve the other.
      const detour = this.detourPlans.size && (this.nextDetour || !this.pathPlans.size);
      this.nextDetour = !detour;
      if (detour) {
        const [m, plan] = this.detourPlans.entries().next().value!;
        this.detourPlans.delete(m);
        const result = plan.steps.next();
        if (result.done) {
          m.detour = { goal: plan.goal, pursuing: plan.pursuing, path: result.value };
          m.detourRetry = 1.2;
        } else this.detourPlans.set(m, plan);
        continue;
      }
      const [m, plan] = this.pathPlans.entries().next().value!;
      this.pathPlans.delete(m);
      const result = plan.steps.next();
      if (result.done) {
        m.path = result.value;
        m.repathT = 0.7 + Math.random() * 0.5;
      } else this.pathPlans.set(m, plan);
    }
  }

  /** Nocturnal rhythm: ink monsters rest longer & are less alert in bright sun, prowl actively at night. */
  private nocturnal(): { aggro: number; speed: number; rest: number } {
    const cal = calendarAt(calendarClock(this.ctx.state, !!this.ctx.net));
    const len = dayHours(cal.declination);
    const night = cal.hour < 12 - len / 2 || cal.hour >= 12 + len / 2;
    if (night) return { aggro: 1.25, speed: 1.12, rest: 0.55 };
    const rain = this.ctx.renderer?.atmosphere?.weather?.rain ?? 0;
    if (rain > 0.25) return { aggro: 1.0, speed: 1.0, rest: 0.9 };
    return { aggro: 0.72, speed: 0.85, rest: 2.5 };
  }

  private pauseRoam(m: Monster): void {
    this.cancelPlan(this.pathPlans, m);
    this.cancelPlan(this.detourPlans, m);
    m.detour = null;
    m.detourRetry = 0;
    m.roamGoal = null;
    m.roamWait = (1.2 + Math.random() * 2.5) * this.nocturnal().rest;
    m.roamBlocked = 0;
    m.path = null;
    m.repathT = 0;
  }

  /** Choose a destination occasionally, not a new heading on every frame. */
  private roam(m: Monster, dt: number): void {
    const p = m.body.pos;
    if (m.tag === 'reborn') m.home.copy(p);
    const homeDistance = Math.hypot(p.x - m.home.x, p.z - m.home.z);
    if (homeDistance > m.roamRadius + 1 && !m.returning) {
      m.returning = true;
      this.pauseRoam(m);
    }
    if (m.returning) {
      if (homeDistance > 1.2) {
        this.follow(m, m.home);
        return;
      }
      m.returning = false;
      this.pauseRoam(m);
    }
    if (m.roamGoal) {
      m.roamTime -= dt;
      if (Math.hypot(p.x - m.roamGoal.x, p.z - m.roamGoal.z) < 0.45 || m.roamTime <= 0 || m.roamBlocked > 0.9)
        this.pauseRoam(m);
    }
    if (!m.roamGoal) {
      m.roamWait -= dt;
      if (m.roamWait > 0) return;
      // Bound the work when a post is cramped, flooded or surrounded by walls.
      for (let attempt = 0; attempt < 6; attempt++) {
        const angle = Math.random() * Math.PI * 2;
        const radius = 1.5 + Math.random() * (m.roamRadius - 1.5);
        const x = m.home.x + Math.cos(angle) * radius;
        const z = m.home.z + Math.sin(angle) * radius;
        const distance = Math.hypot(x - p.x, z - p.z);
        if (distance < 1 || this.waterAhead(m.body, x - p.x, z - p.z, distance)) continue;
        if (
          this.nav &&
          !this.nav.walkable(
            Math.floor((x - (this.nav.ox ?? 0)) / this.nav.cell),
            Math.floor((z - (this.nav.oz ?? 0)) / this.nav.cell),
          )
        )
          continue;
        const floor = this.physics.groundBelow(x, p.y + m.body.stepHeight, z, 2);
        if (floor === null || floor < p.y - 1.2) continue;
        m.roamGoal = { x, z };
        m.roamTime = Math.max(5, distance / Math.min(1.5, m.def.speed * 0.4) * 1.5) + Math.random() * 4;
        m.roamBlocked = 0;
        m.path = null;
        m.repathT = 0;
        break;
      }
      if (!m.roamGoal) {
        this.pauseRoam(m);
        return;
      }
    }
    this.follow(m, m.roamGoal);
  }

  /** Check the next stretch of bank. A bridge deck within stepping reach counts as dry support. */
  private waterAhead(b: Body, dx: number, dz: number, distance: number): boolean {
    const ground = this.physics.ground;
    const length = Math.hypot(dx, dz);
    if (!ground || length < 1e-3) return false;
    const reach = distance + b.halfW;
    const samples = Math.ceil(reach / 0.65);
    const probeY = Math.max(WATER_LEVEL + 0.05, b.pos.y + b.stepHeight + 0.05);
    for (let i = 1; i <= samples; i++) {
      const scale = (reach * i) / (samples * length);
      const x = b.pos.x + dx * scale;
      const z = b.pos.z + dz * scale;
      if (ground(x, z) > WATER_LEVEL) continue;
      if (this.physics.groundBelow(x, probeY, z, probeY - WATER_LEVEL) === null) return true;
    }
    return false;
  }

  private sinkInWater(m: Monster, dt: number): boolean {
    const b = m.body;
    if (b.pos.y >= WATER_LEVEL - 0.08) {
      m.waterT = 0;
      return false;
    }
    m.waterT += dt;
    if (m.waterT >= DROWN_TIME) {
      this.defeat(m, { x: b.pos.x, y: WATER_LEVEL, z: b.pos.z }, 0);
      return true;
    }
    m.act = null;
    m.path = null;
    m.canSee = false;
    m.aggro = false;
    b.vel.x *= Math.exp(-5 * dt);
    b.vel.z *= Math.exp(-5 * dt);
    b.vel.y = Math.max(-2.2, b.vel.y - GRAVITY * dt);
    this.move(m, dt);
    return true;
  }

  /** Constrain the motion before terrain physics, including lunges and knockback. */
  private move(m: Monster, dt: number): void {
    if (dt <= 0) return;
    const b = m.body;
    const travel = b.vel.length() * dt + 5 * dt;
    this.contacts.nearby(m, travel, this.nearby);
    const steps = Math.max(1, Math.ceil((b.vel.length() * dt) / Math.max(0.1, b.halfW * 0.5)));
    const step = dt / steps;
    for (let i = 0; i < steps; i++) {
      // Revisit contacts because one correction can point into a second neighbour.
      for (let pass = 0; pass < 8; pass++) {
          const vx = b.vel.x, vz = b.vel.z;
        for (const other of this.nearby) {
          const at = other.body.pos;
          avoidPerson(
            b,
            at.x,
            at.y,
            at.z,
            other.body.height,
            step,
            m.id < other.id ? -1 : 1,
            b.halfW + other.body.halfW,
          );
        }
          if (b.vel.x === vx && b.vel.z === vz) break;
      }
      // In a tight crowd the contact planes may conflict. Waiting is safer than
      // accepting the last projection and stepping through a different neighbour.
      for (const other of this.nearby) {
        const at = other.body.pos;
        if (b.pos.y >= at.y + other.body.height || b.pos.y + b.height <= at.y) continue;
        const dx = b.pos.x - at.x,
          dz = b.pos.z - at.z;
        const spacing = b.halfW + other.body.halfW;
        if (
          Math.hypot(dx, dz) >= spacing - 1e-6 &&
          entersPerson(dx, dz, b.vel.x * step, b.vel.z * step, spacing - 1e-6)
        ) {
          b.vel.x = b.vel.z = 0;
          break;
        }
      }
      this.physics.moveBody(b, step);
    }
    this.contacts.update(m);
  }

  update(dt: number): void {
    const { player, combat } = this.ctx;
    const playerPos = player.position;
    this.plans = 0;
    this.pathFrame++;
    for (const m of this.monsters) {
      if (m.dead) {
        m.melt += dt / MELT_TIME;
        continue;
      }
      const b = m.body;
      const def = m.def;
      const playerDistSq = b.pos.distanceToSquared(playerPos);
      const worldGroup = m.tag === 'stronghold' || m.tag === 'infected' || m.tag.includes(',');
      // Distant, idle world monsters stay at their posts until the player approaches.
      if (
        worldGroup &&
        !m.aggro &&
        !m.act &&
        !m.victim &&
        m.hp >= def.hp &&
        playerDistSq > DRAW_RANGE ** 2 &&
        (b.onGround || m.fresh) &&
        m.knockT <= 0 &&
        !m.returning &&
        b.pos.distanceToSquared(m.home) < (m.roamRadius + 2) ** 2
      )
        continue;
      // Under heavy monster crowds (>16), mid-distance idle monsters tick at ~20 Hz (staggered).
      let stepDt = dt;
      if (
        this.monsters.length > 16 &&
        m.tag !== 'raid' &&
        !m.aggro &&
        !m.act &&
        !m.victim &&
        !m.fresh &&
        !this.pathPlans.has(m) &&
        !this.detourPlans.has(m) &&
        m.knockT <= 0 &&
        b.onGround &&
        !m.returning &&
        playerDistSq > 50 ** 2
      ) {
        m.simDt += dt;
        if ((this.pathFrame + m.id) % 3 !== 0) continue;
        stepDt = Math.min(0.05, m.simDt);
        m.simDt = 0;
      } else if (m.simDt > 0) {
        stepDt = Math.min(0.05, dt + m.simDt);
        m.simDt = 0;
      }
      m.fresh = false;
      if (b.pos.y < -50) {
        this.remove(m);
        continue;
      }
      m.knockT -= stepDt;
      if (m.act)
        m.act.t += stepDt / (m.act.kind === 'lunge' ? LUNGE_TIME :
          m.def.nativeAttackSeconds ?? (m.act.kind === 'melee' ? MELEE_TIME : SPIT_TIME));
      m.attackT -= stepDt;
      m.detourRetry -= stepDt;
      m.hurtT -= stepDt;
      m.stunT -= stepDt;
      m.freezeT -= stepDt;
      m.repathT -= stepDt;
      m.seeT -= stepDt;
      m.jumpT -= stepDt;
      m.calmT += stepDt;
      if (!m.aggro && m.hp < def.hp && m.calmT > RECOVER_AFTER) m.hp = Math.min(def.hp, m.hp + def.hp * RECOVER_RATE * stepDt);
      if (this.sinkInWater(m, stepDt)) continue;
      const rhythm = this.nocturnal();
      const aggroRange = def.aggro * rhythm.aggro;
      const now = this.ctx.state.clock;
      for (const [by, g] of m.grudges)
        if (now - g.at > PROVOKED_TIME || (by !== 'player' && (!by.alive || by.physics !== this.physics))) m.grudges.delete(by);
      if (m.seeT <= 0 || (m.victim && (!m.victim.alive || (m.victim.sheltered && !def.elite)))) {
        // Whoever hurts it most, unless someone else is much closer:
        // recent damage in points weighed against distance in metres.
        const current = m.victim ?? 'player';
        const score = (who: NpcFighter | 'player', distance: number) => {
          const g = m.grudges.get(who);
          return (g ? grudgeHeat(g, now) : 0) - distance + (who === current ? STICK : 0);
        };
        const playerDist = Math.sqrt(playerDistSq);
        // An unnoticed player who has not attacked is only the fallback target.
        let best = !this.ctx.state.observing && combat.alive && !combat.infected &&
          (m.grudges.has('player') || playerDist < aggroRange) ? score('player', playerDist) : -Infinity;
        let victim: NpcFighter | undefined;
        const consider = (p: NpcFighter | undefined, noticed: boolean) => {
          if (!p?.alive || p.physics !== this.physics || (p.sheltered && !def.elite)) return;
          const distance = p.position.distanceTo(b.pos);
          if (!noticed && !m.grudges.has(p) && distance >= aggroRange) return;
          const s = score(p, distance);
          if (s > best) { best = s; victim = p; }
        };
        consider(npcBattles(this.ctx).victim(this.physics, b.pos, aggroRange, def.elite), true);
        consider(m.victim, false);
        for (const by of m.grudges.keys()) if (by !== 'player') consider(by, true);
        if (victim !== m.victim) {
          this.cancelPlan(this.pathPlans, m);
          this.cancelPlan(this.detourPlans, m);
          m.act = null;
          m.path = null;
          m.repathT = 0;
          m.seeT = 0;
        }
        m.victim = victim;
      }
      const pp = m.victim?.position ?? playerPos;
      const eye = m.victim?.eye ?? player.eye;
      const targetAlive = m.victim ? m.victim.alive : !this.ctx.state.observing && combat.alive && !combat.infected;
      const angry = m.grudges.has(m.victim ?? 'player');
      const reach = angry ? Infinity : aggroRange * 2.5;
      const damageTarget = (amount: number) =>
        m.victim
          ? m.victim.damage(amount, m.foe)
          : combat.damagePlayer(amount, b.pos, { melee: true, inkMonster: true });
      _to.set(pp.x - b.pos.x, 0, pp.z - b.pos.z);
      const dist = _to.length();
      if (dist > 1e-3) _to.divideScalar(dist);
      if (m.seeT <= 0) {
        m.seeT = SIGHT_INTERVAL;
        m.canSee = targetAlive && dist < reach && this.sees(m, eye);
      }

      const wasAggro = m.aggro;
      if (!m.aggro && m.canSee && dist < aggroRange) m.aggro = true;
      if (
        m.aggro &&
        (!targetAlive || (m.tag !== 'raid' && b.pos.distanceTo(m.home) > (angry ? PROVOKED_LEASH : Math.max(TUNING.combat.leash, m.roamRadius + aggroRange))) || dist > reach)
      )
        m.aggro = false;
      if (m.aggro !== wasAggro) {
        this.pauseRoam(m);
        m.returning = !m.aggro;
        if (!m.aggro) m.act = null;
      }

      // where it wants to go, as a unit vector times a speed factor
      _dir.set(0, 0, 0);
      let speed = def.speed * rhythm.speed;
      const reeling = m.stunT > 0;
      if (reeling) speed = 0;
      if (!def.elite && m.foe)
        m.regroup.update(stepDt, npcBattles(this.ctx), m.foe, m.aggro ? m.victim ?? player : undefined);
      const retreat = m.regroup.goal;
      if (retreat) {
        m.act = null;
        if (!reeling) _dir.copy(retreat).sub(b.pos).setY(0).normalize();
      } else if (m.aggro && !reeling) {
        const a = def.attack;
        if (!m.canSee) this.follow(m, pp);
        if (a.kind === 'melee') {
          if (m.canSee && dist > a.range * 0.8) _dir.copy(_to);
          // wind up first; the blow lands partway through the swing, if the player is still there
          if (!m.act && m.canSee && dist < a.range && Math.abs(pp.y - b.pos.y) < 2 && m.attackT <= 0) {
            m.act = { kind: 'melee', t: 0, done: false };
            m.attackT = a.cooldown;
          }
          if (m.act?.kind === 'melee' && !m.act.done && m.act.t >= MELEE_LANDS) {
            m.act.done = true;
            this.attackCue(m, 'release', _to);
            if (m.canSee && this.sees(m, eye) && dist < a.range * 1.25 && Math.abs(pp.y - b.pos.y) < 2) {
              damageTarget(a.damage);
              this.attackCue(m, 'impact', _to, pp);
              this.ctx.events.emit('monster:bite', { at: b.pos });
            }
          }
          if (m.act) speed *= 0.3;
        } else if (a.kind === 'lunge') {
          // circle in, then crouch facing the player: the line is set when it springs
          if (!m.act && m.canSee) {
            if (dist > a.range * 0.85) _dir.copy(_to);
            else _dir.set(-_to.z * m.strafe, 0, _to.x * m.strafe).addScaledVector(_to, 0.3);
            if (Math.random() < dt * 0.5) m.strafe = -m.strafe;
          }
          const lungeReach = a.dash * LUNGE_TIME * (1 - LUNGE_GOES);
          if (
            !m.act &&
            m.canSee &&
            dist < a.range &&
            Math.abs(pp.y - b.pos.y) < 2 &&
            m.attackT <= 0 &&
            m.knockT <= 0 &&
            !this.waterAhead(b, _to.x, _to.z, lungeReach)
          ) {
            m.act = { kind: 'lunge', t: 0, done: false };
            m.attackT = a.cooldown;
          }
          if (m.act?.kind === 'lunge') {
            speed = 0;
            if (m.act.t < LUNGE_AIMED || m.act.dx === undefined) {
              m.act.dx = _to.x;
              m.act.dz = _to.z;
            }
          }
        } else if (m.canSee) {
          if (dist < a.keepAway[0]) _dir.copy(_to).negate();
          else if (dist > a.keepAway[1]) _dir.copy(_to);
          else {
            _dir.set(-_to.z * m.strafe, 0, _to.x * m.strafe);
            speed *= 0.5;
          }
          if (Math.random() < dt * 0.4) m.strafe = -m.strafe;
          if (!m.act && m.attackT <= 0 && dist < a.range) {
            m.act = { kind: 'spit', t: 0, done: false };
            m.attackT = a.cooldown;
          }
        }
      } else if (!reeling) {
        this.roam(m, stepDt);
        // A long chase ends with a brisk walk back, not a stroll.
        speed = m.returning && m.tag !== 'raid' && b.pos.distanceTo(m.home) > TUNING.combat.leash
          ? speed * 0.8 : Math.min(1.5, speed * 0.4);
      }
      const att = def.attack;
      if (m.act?.t === 0) this.attackCue(m, 'ready', _to);
      if (m.act?.kind === 'spit' && !m.act.done && m.act.t >= SPIT_LEAVES && att.kind === 'spit') {
        m.act.done = true;
        this.spit(m, att.speed, att.damage);
      }
      let dashing =
        m.act?.kind === 'lunge' && att.kind === 'lunge' && m.act.t >= LUNGE_GOES && !reeling ? m.act : null;
      if (
        dashing &&
        att.kind === 'lunge' &&
        this.waterAhead(b, dashing.dx ?? 0, dashing.dz ?? 0, att.dash * dt)
      ) {
        m.act = dashing = null;
      }
      if (dashing && !dashing.done) {
        if (!dashing.sprang) {
          dashing.sprang = true;
          this.attackCue(m, 'release', { x: dashing.dx ?? _to.x, y: 0, z: dashing.dz ?? _to.z });
        }
        // passing the player's body (feet to head) on the way through
        const dy = pp.y - b.pos.y;
        if (dist < LUNGE_REACH && dy > -1 && dy < 2 && this.sees(m, eye)) {
          dashing.done = true;
          damageTarget(att.damage);
          this.attackCue(m, 'impact', _to, pp);
          this.ctx.events.emit('monster:bite', { at: b.pos });
        }
      }
      if (m.act && m.act.t >= 1) m.act = null;
      const destination = retreat ?? (m.aggro ? pp : (m.roamGoal ?? m.home));
      const pursuing = !!retreat || !m.aggro || !m.canSee || _dir.dot(_to) > 0.5;
      const wantsMovement = _dir.lengthSq() > 0.04;
      const pendingDetour = this.detourPlans.get(m);
      if (pendingDetour) {
        if (!wantsMovement || m.act || reeling || m.knockT > 0 || pendingDetour.pursuing !== pursuing ||
            Math.hypot(destination.x - pendingDetour.goal.x, destination.z - pendingDetour.goal.z) > 3 ||
            Math.hypot(b.pos.x - pendingDetour.origin.x, b.pos.z - pendingDetour.origin.z) > 1.5 ||
            Math.abs(b.pos.y - pendingDetour.origin.y) > b.stepHeight)
          this.cancelPlan(this.detourPlans, m);
        else pendingDetour.frame = this.pathFrame;
      }
      if (m.detour && (m.detour.pursuing !== pursuing ||
        Math.hypot(destination.x - m.detour.goal.x, destination.z - m.detour.goal.z) > 3)) {
        m.detour = null;
        m.detourRetry = 0;
      }
      if (m.detour && wantsMovement && !m.act && !reeling && m.knockT <= 0) {
        const path = m.detour.path;
        while (path.length && Math.hypot(path[0]!.x - b.pos.x, path[0]!.z - b.pos.z) < 0.16) path.shift();
        const waypoint = path[0];
        if (waypoint) _dir.set(waypoint.x - b.pos.x, 0, waypoint.z - b.pos.z).normalize();
        else if (m.detourRetry > 0) _dir.set(0, 0, 0);
        else m.detour = null;
      }
      // Keep personal space while following either a direct or a detour heading.
      this.contacts.nearby(m, 0.35, this.nearby);
      for (const o of this.nearby) {
        if (o === m || o.dead) continue;
        if (b.pos.y >= o.body.pos.y + o.body.height || b.pos.y + b.height <= o.body.pos.y) continue;
        const dx = b.pos.x - o.body.pos.x;
        const dz = b.pos.z - o.body.pos.z;
        const d2 = dx * dx + dz * dz;
        if (d2 > 0.0001 && d2 < (b.halfW + o.body.halfW + 0.35) ** 2) {
          _dir.x += (dx / Math.sqrt(d2)) * 0.6;
          _dir.z += (dz / Math.sqrt(d2)) * 0.6;
        }
      }
      if (_dir.lengthSq() > 1) _dir.normalize();
      // Direct pursuit can see across a river even though the navigation grid can't cross it.
      const lookAhead = speed * 0.2;
      if (speed > 0 && this.waterAhead(b, _dir.x, _dir.z, lookAhead)) {
        if (retreat || !m.aggro || _dir.dot(_to) > 0.25) this.follow(m, destination);
        if (this.waterAhead(b, _dir.x, _dir.z, lookAhead)) _dir.set(0, 0, 0);
      }
      const tx = _dir.x * speed;
      const tz = _dir.z * speed;
      if (dashing && att.kind === 'lunge') {
        b.vel.x = (dashing.dx ?? 0) * att.dash;
        b.vel.z = (dashing.dz ?? 0) * att.dash;
      } else {
        b.vel.x += THREE.MathUtils.clamp(tx - b.vel.x, -ACCEL * stepDt, ACCEL * stepDt);
        b.vel.z += THREE.MathUtils.clamp(tz - b.vel.z, -ACCEL * stepDt, ACCEL * stepDt);
      }
      // Brake at the bank, but let a shove carry them into the water.
      const travel = Math.hypot(b.vel.x, b.vel.z) * stepDt;
      if (m.knockT <= 0 && this.waterAhead(b, b.vel.x, b.vel.z, travel)) b.vel.x = b.vel.z = 0;
      // A leisurely stroll should not step off a roof, terrace or cliff.
      const strollSpeed = Math.hypot(b.vel.x, b.vel.z);
      if (!m.aggro && m.knockT <= 0 && b.onGround && strollSpeed > 0) {
        const ahead = (strollSpeed * stepDt + b.halfW + 0.2) / strollSpeed;
        const floor = this.physics.groundBelow(
          b.pos.x + b.vel.x * ahead,
          b.pos.y + b.stepHeight,
          b.pos.z + b.vel.z * ahead,
          b.stepHeight + 0.65,
        );
        if (floor === null) {
          b.vel.x = b.vel.z = 0;
          this.pauseRoam(m);
        }
      }
      const beforeX = b.pos.x,
        beforeZ = b.pos.z;
      b.vel.y -= GRAVITY * stepDt;
      this.move(m, stepDt);
      if (!m.aggro && m.roamGoal && !reeling) {
        const moved = Math.hypot(b.pos.x - beforeX, b.pos.z - beforeZ);
        m.roamBlocked = moved < speed * stepDt * 0.15 ? m.roamBlocked + stepDt : 0;
      }
      const rise =
        m.aggro && b.hitWall && b.onGround && m.jumpT <= 0 && _dir.lengthSq() > 0.04
          ? this.ledgeAhead(m)
          : null;
      if (rise !== null) {
        // jumping is the answer to this wall, not sidestepping round it
        b.vel.y = Math.sqrt(2 * GRAVITY * (rise + JUMP_MARGIN));
        m.jumpT = 0.6;
        m.detour = null;
        this.cancelPlan(this.detourPlans, m);
      } else if (b.hitWall && b.onGround && wantsMovement && !m.act && !reeling && m.knockT <= 0 &&
        m.detourRetry <= 0 && !this.detourPlans.has(m) && this.plans < PLANS_PER_FRAME && _dir.lengthSq() > 0.04) {
        this.plans++;
        // Backpedalling or circling enemies keep their distance by following the wall.
        const normal = b.wallNormal;
        const along = normal.x * _dir.z - normal.z * _dir.x;
        const side = Math.abs(along) > 0.2 ? Math.sign(along) : m.strafe;
        const localGoal = pursuing ? destination : {
          x: b.pos.x + normal.x * 0.6 - normal.z * side * 4,
          z: b.pos.z + normal.z * 0.6 + normal.x * side * 4,
        };
        const origin = b.pos.clone();
        const steps = localDetourSteps(origin, { x: localGoal.x, z: localGoal.z }, (x, z) => {
          const y = this.physics.groundBelow(x, origin.y + b.stepHeight + 0.06, z, 6);
          if (y === null || y < WATER_LEVEL) return null;
          const radius = b.halfW + 0.18;
          const obstacles = this.physics.query({ x: x - radius, y: y + 0.06, z: z - radius },
            { x: x + radius, y: y + b.height, z: z + radius });
          return obstacles.length ? null : y;
        }, b.stepHeight);
        this.detourPlans.set(m, { origin, goal: { x: destination.x, z: destination.z },
          steps, pursuing, frame: this.pathFrame });
      }
      // face the player when after them, otherwise the way it walks; turn smoothly
      const moving = m.travelSpeed = stepDt > 0 ? Math.hypot(b.pos.x - beforeX, b.pos.z - beforeZ) / stepDt : 0;
      const want = dashing
        ? Math.atan2(-(dashing.dx ?? 0), -(dashing.dz ?? 0))
        : !retreat && m.aggro && (!m.detour?.pursuing || !m.detour.path.length || m.act) && dist > 0.1
          ? Math.atan2(-_to.x, -_to.z)
          : moving > 0.5
            ? Math.atan2(beforeX - b.pos.x, beforeZ - b.pos.z)
            : m.yaw;
      m.yaw += wrapAngle(want - m.yaw) * Math.min(1, stepDt * 10);
      m.walk += moving * stepDt * (def.attack.kind === 'spit' ? 2.6 : def.attack.kind === 'lunge' ? 4.6 : 3.4);
    }
    this.planPaths();
    for (let i = this.monsters.length - 1; i >= 0; i--) {
      const m = this.monsters[i]!;
      if (m.dead && m.melt >= 1) this.monsters.splice(i, 1);
    }
    this.draw();
    this.updateSpits(dt);
  }

  private draw(): void {
    const t = this.ctx.state.clock;
    // headless runs (tests) have no renderer: then everything is "drawn"
    const camera = (this.ctx.renderer as GameContext['renderer'] | undefined)?.camera;
    if (camera)
      _view.setFromProjectionMatrix(
        _viewMatrix.multiplyMatrices(camera.projectionMatrix, camera.matrixWorldInverse),
      );
    this.figures.begin();
    for (const m of this.monsters) {
      const b = m.body;
      let distSq = 0;
      // only those near enough to see, and in (or just outside) the view
      if (camera) {
        distSq = b.pos.distanceToSquared(camera.position);
        if (distSq > DRAW_RANGE * DRAW_RANGE) continue;
        _sphere.center.set(b.pos.x, b.pos.y + m.def.height / 2, b.pos.z);
        _sphere.radius = m.def.height + VIEW_MARGIN;
        if (!_view.intersectsSphere(_sphere)) continue;
      }
      // a heavy hit holds the drawn pose still for a moment (the body still moves underneath)
      // Keep the hit flash visible while the pose is frozen.
      const emergence = (m.tag === 'infected' || m.tag === 'reborn') && m.key ? monsterSize(npcInk(this.ctx, m.key)) : 1;
      if (emergence <= 0) continue;
      const flash = !m.dead && m.hurtT > FLASH_AFTER;
      if (m.freezeT > 0 && m.pose && !m.dead) {
        this.figures.draw(m.def, { ...m.pose, flash, emergence }, distSq);
        continue;
      }
      // reeling from a broken attack: it rocks back and forth
      const reel = m.stunT > 0 ? 0.55 + 0.35 * Math.sin(t * 30) : 0;
      const site = emergence < 1 && m.key ? this.ctx.state.infectedPeople.get(m.key) : undefined;
      let attack = m.act ? Math.min(1, m.act.t) : -1;
      let aimTarget: THREE.Vector3 | undefined;
      if (m.act && inkCombatModel(m.def.key)) {
        const beat = m.act.kind === 'spit' ? SPIT_LEAVES : m.act.kind === 'lunge' ? LUNGE_GOES : MELEE_LANDS;
        attack = attack <= beat ? CONTACT_PHASE * attack / beat
          : CONTACT_PHASE + (1 - CONTACT_PHASE) * (attack - beat) / (1 - beat);
        aimTarget = m.aimTarget ??= new THREE.Vector3();
        if (m.def.attack.kind === 'spit') {
          this.spitTarget(m, m.def.attack.speed, aimTarget);
        } else {
          const victim = m.victim ?? this.ctx.player;
          aimTarget.lerpVectors(victim.position, victim.eye, 0.6);
        }
      }
      m.pose = {
        worldActor: m.id,
        x: site ? site.x + (b.pos.x - site.x) * emergence : b.pos.x,
        y: site ? site.y + (b.pos.y - site.y) * emergence : b.pos.y,
        z: site ? site.z + (b.pos.z - site.z) * emergence : b.pos.z,
        yaw: m.yaw,
        walk: m.walk,
        stride: m.dead ? 0 : Math.min(1, m.travelSpeed / m.def.speed),
        attack,
        aimTarget,
        rangedAttack: m.act?.kind === 'spit',
        hurt: Math.max(Math.max(0, m.hurtT) / 0.12, reel),
        air: !m.dead && !b.onGround,
        dying: m.dead ? m.melt : -1,
        t,
        colors: m.accents,
        flash, emergence,
      };
      const skin = this.figures.draw(m.def, m.pose, distSq);
      if (skin && distSq < 24*24 && m.act && m.act.kind !== 'spit' && !inkCombatModel(m.def.key) &&
          m.act.t >= 0.18 && m.act.t <= 0.84 && !m.dead && !m.pose.hurt) {
        skin.attackTrail.sample(m.id, m.act.t, t, m.def.height, (from, to) =>
          this.ctx.events.emit('monster:trail', { from, to, width: 0.026 + m.def.halfWidth*0.025, tint: m.def.eyes }));
      }
    }
    this.figures.end();
  }

  private spitTarget(m: Monster, speed: number, target: THREE.Vector3): THREE.Vector3 {
    const from = m.body.pos;
    target.copy(m.victim?.eye ?? this.ctx.player.eye);
    const flight = Math.hypot(target.x - from.x, target.y - from.y - m.def.height * 0.8, target.z - from.z) / speed;
    target.y += 0.5 * SPIT_GRAVITY * flight * flight - 0.3;
    return target;
  }

  private spit(m: Monster, speed: number, damage: number): void {
    const from = new THREE.Vector3(m.body.pos.x, m.body.pos.y + m.def.height * 0.8, m.body.pos.z);
    const vel = this.spitTarget(m, speed, new THREE.Vector3()).sub(from).normalize().multiplyScalar(speed);
    let mesh = this.freeSpits.pop();
    if (!mesh) {
      mesh = new THREE.Mesh(spitGeo(), this.material);
      this.root.add(mesh);
    }
    mesh.visible = true;
    mesh.position.copy(from);
    this.spits.push({ pos: from, vel, damage, mesh, model: m.def.key, tint: m.def.eyes, life: SPIT_LIFE, victim: m.victim, attacker: m.foe });
    this.attackCue(m, 'release', vel.clone().normalize());
    this.ctx.events.emit('monster:spit', { at: from });
  }

  private attackCue(m: Monster, stage: 'ready' | 'release' | 'impact', forward: { x: number; y: number; z: number }, target?: THREE.Vector3): void {
    const size = Math.max(0.45, Math.min(2.0, m.def.halfLength ?? m.def.halfWidth * 1.6));
    const at = (target ?? m.body.pos).clone();
    at.y += target ? Math.min(1.1, m.hitCenterHeight) : m.def.attack.kind === 'lunge' ? 0.16 : m.hitCenterHeight;
    const reach = target ? -0.3 : m.def.halfWidth * 0.85;
    at.set(at.x + forward.x * reach, at.y + forward.y * reach, at.z + forward.z * reach);
    this.ctx.events.emit('monster:stroke', { at, forward: { ...forward }, model: m.def.key, size, tint: m.def.eyes, stage, kind: m.def.attack.kind });
  }

  private updateSpits(dt: number): void {
    const { player, combat } = this.ctx;
    for (let i = this.spits.length - 1; i >= 0; i--) {
      const s = this.spits[i]!;
      s.life -= dt;
      s.vel.y -= SPIT_GRAVITY * dt;
      const step = s.vel.length() * dt;
      _dir.copy(s.vel).normalize();
      const wall = this.physics.raycast(s.pos, _dir, step);
      s.pos.addScaledVector(s.vel, dt);
      // distance from the spit to the player's body (feet to eye)
      const pp = s.victim?.position ?? player.position;
      const y = THREE.MathUtils.clamp(s.pos.y, pp.y, s.victim?.eye.y ?? player.eye.y);
      const hitPlayer = (!!s.victim || !this.ctx.state.observing) && Math.hypot(s.pos.x - pp.x, s.pos.y - y, s.pos.z - pp.z) < 0.6;
      if (hitPlayer && !wall) {
        if (s.victim) s.victim.damage(s.damage, s.attacker);
        else combat.damagePlayer(s.damage, s.attacker?.position, { inkMonster: true });
      }
      if (hitPlayer || wall || s.life <= 0) {
        if (hitPlayer || wall) this.ctx.events.emit('monster:stroke', { at: wall?.point ?? s.pos, forward: _dir.clone(),
          size: 0.75, model: s.model, tint: s.tint, stage: 'impact', kind: 'spit' });
        s.mesh.visible = false;
        this.freeSpits.push(s.mesh);
        this.spits.splice(i, 1);
      } else s.mesh.position.copy(s.pos);
    }
  }

  dispose(): void {
    for (const stop of this.stopCounters) stop();
    for (const m of this.pathPlans.keys()) this.cancelPlan(this.pathPlans, m);
    for (const m of this.detourPlans.keys()) this.cancelPlan(this.detourPlans, m);
    this.release();
    this.figures.dispose();
    for (const s of this.spits) s.mesh.removeFromParent();
    for (const m of this.freeSpits) m.removeFromParent();
    this.freeSpits.length = 0;
    for (const m of this.monsters) {
      this.contacts.delete(m);
      if (m.foe) npcBattles(this.ctx).enemies.delete(m.foe);
    }
    this.monsters.length = 0;
    this.spits.length = 0;
  }
}

// Direction to the closest point along a long creature's body for melee and splash hits.
function toMonsterAxis(m: Monster, point: THREE.Vector3, out: THREE.Vector3): void {
  out.copy(m.body.pos).sub(point);
  out.y += m.hitCenterHeight;
  if (!m.def.halfLength) return;
  const x = Math.sin(m.yaw);
  const z = Math.cos(m.yaw);
  const extent = m.def.halfLength - m.def.halfWidth;
  const along = THREE.MathUtils.clamp(-(out.x * x + out.z * z), -extent, extent);
  out.x += along * x;
  out.z += along * z;
}

/** Angle into -π..π. */
function wrapAngle(a: number): number {
  return a - Math.PI * 2 * Math.round(a / (Math.PI * 2));
}

/** Ray against an axis-aligned box; distance or null. */
function slab(
  o: THREE.Vector3,
  d: THREE.Vector3,
  x0: number,
  y0: number,
  z0: number,
  x1: number,
  y1: number,
  z1: number,
): number | null {
  let tmin = 0;
  let tmax = Infinity;
  for (const [oa, da, lo, hi] of [
    [o.x, d.x, x0, x1],
    [o.y, d.y, y0, y1],
    [o.z, d.z, z0, z1],
  ] as const) {
    if (Math.abs(da) < 1e-9) {
      if (oa < lo || oa > hi) return null;
      continue;
    }
    let t1 = (lo - oa) / da;
    let t2 = (hi - oa) / da;
    if (t1 > t2) [t1, t2] = [t2, t1];
    tmin = Math.max(tmin, t1);
    tmax = Math.min(tmax, t2);
    if (tmin > tmax) return null;
  }
  return tmin;
}
