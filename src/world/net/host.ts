import { InkPattern, INK_TARGETS, inkDistance, inkMultiplier, insideInk, type InkField, type InkCommand } from '@/content/ink-pattern';
import { factionCombatScale } from '../faction-combat';
import { ROLE_BODY_HEIGHT, bodyRayDistance } from '../role-sight';
import { roleArea } from '@/content/role-area';
import { ROLE_ATTACKS, meleeAngle, MAX_CHARGE_SECONDS, FOLLOW_WINDOW, canFollow, chargeSeconds, isHeavy, roleMove, type MoveVariant, type ModelKey } from '@/content/role-combat';
import { contactPhase } from '@/content/attack-motion';
import { humanCombatModel, humanPlayerModel, inkPlayerModel, pairedInk, inkCombatModel } from '@/content/player-model-roster';
// The world server's rules, without the sockets: who is in, each player's own things, judging
// patches against them, the clock, town keepers and the save file. Node-safe and
// tested directly; server/serve.ts wires it to WebSockets.
//
// Phase 1 of multiplayer (docs/game-design.md section 10): monsters still live on each client.
// Clients may act only near their location. Failed patches roll back all state changes.
import { ALTAR_RADIUS } from '../city/travel-altar';
import { inWellPool, wellGarrisonSize, wellOfGuard } from '../wilderness/ink-wells';
import clips from '@/content/ink-clips';


import { areaKey, inInfectionArea } from '../infection';
import { pathsOf } from '../wilderness/paths';
import { activeTravelLeg, journeysOn, travellerPose } from '../wilderness/travellers';
import { travelOptions, commitTravellerStop, decisionDue } from '../wilderness/traveller-talk';
import { rememberedSightings } from '../wilderness/traveller-memory';
import type { TravelOption, Sighting } from '../wilderness/traveller-options';
import type { Look } from '@/content/characters';
import { ARENA } from '@/content/arena';
import { TUNING } from '@/content/tuning';
import { fallenId, applyPatch, type Patch, type PatchResult } from '../patch';
import { cleanName, validLook } from '../profile';
import {
  type CitySave,
  type PlaceRef,
  type WorldState,
  deserializeWorld,
  garrisonPost,
  savedProgress,
  serializeWorld,
} from '../state';
import { createWilderness, type Wilderness } from '../wilderness/generator';
import { chartAt } from '../planet/surface';
import { ArenaHost, type Outgoing } from './arena-host';
import { entranceById, layoutCache, worldPatchContext } from './patch-context';
import {
  DEFAULT_MAX_PLAYERS,
  DASHING,
  DOWNED,
  INFECTED,
  OBSERVING,
  FLYING,
  GROUNDED,
  SWIMMING,
  GLIDING,
  type FriendLocation,
  type ServerMessage,
  type Motion,
  type PlayerInfo,
  SHARED_KINDS,
  VIEW_RANGE,
} from './protocol';
import { type PlayerSlice, deserializeSlice, newSlice, serializeSlice, withSlice } from './slices';
import { type Fix, cityFix } from './fix';
import { placeOf } from './validate';
import { recordFootprint } from '../planet/footprints';
import type { CityLayout } from '../city/layout';
import { COUNTERATTACK } from '../counterattack';

/** A patch must act within this distance of where its sender stands, metres. */
export const NEAR = 600;
/** Players remembered in the save; past this the longest-unseen is forgotten. */
export const MAX_SAVED_PLAYERS = 500;
/** Gestures (attacks and skills, to be seen) one player may send: a burst, then this many a
 * second. The rifle fires 9 times a second; more than this is not anyone playing. */
const GESTURE_BURST = 12;
const GESTURE_RATE = 12;
/** Different towns one player may act in within TOWN_WINDOW seconds. Working out a town the
 * server has not seen costs a noticeable moment, so nobody may make it do that over and over. */
const TOWN_BUDGET = 8;
const TOWN_WINDOW = 60;

type Vec3 = readonly [number, number, number];
interface Member {
  readonly id: number;
  readonly token: string;
  name: string;
  look: Look;
  readonly slice: PlayerSlice;
  motion: Motion | null;
  motionAt: number;
  visitAt: number;
  nextRoleHitAt: number;
  readonly pattern: InkPattern;
  nextMarkAt: number;
  warningUntil: number;
  lastPulse?: { field: InkField; until: number; left: number };
  lastComboOpener?: ModelKey;
  roleCharge?: { model: ModelKey; at: number };
  blows: Map<number, { attacker: number; at: number }>;
  inkReceipts: Map<number, { model: ModelKey; variant?: MoveVariant; attacker: number; at: number; damage: number; position: Vec3 }>;
  town: string | null;
  /** When they came into `town` (host clock), for picking keepers. */
  townSince: number;
  /** Gestures they may still send right now (refills at GESTURE_RATE). */
  gestures: number;
  /** Towns acted in lately -> host uptime of the last time. */
  readonly towns: Map<string, number>;
}

function heroRole(look: Look) {
  return humanPlayerModel(look.character) && humanCombatModel(look);
}

interface SavedPlayer {
  /** Only offline slices are immutable. Drop the cached encoding before handing one to a member. */
  offlineSlice?: string;
  name: string;
  look: Look;
  slice: PlayerSlice;
  /** World clock when they were last here, for forgetting the longest-gone first. */
  seen: number;
}

export type JoinResult =
  | {
      readonly ok: true;
      readonly id: number;
      /** The same player's older connection, now replaced (a dropped one that never closed). */
      readonly replaced: number | null;
    }
  | { readonly ok: false; readonly reason: string };

export type PatchOutcome = PatchResult & {
  readonly shared: boolean;
  /** The values the shared world ended with: what the patch changed if it went through, or
   * the true state of what it touched if not (so the sender can undo its early local change). */
  readonly fix: Fix | null;
};

export class WorldHost {
  private readonly members = new Map<number, Member>();
  private readonly players: Map<string, SavedPlayer>;
  private readonly patchContext;
  private readonly wilderness: Wilderness;
  private nextId = 1;
  private blowSerial = 0;
  /** Seconds the host has run, for ordering arrivals. */
  private uptime = 0;
  /** Something worth saving changed since the last save. */
  dirty = false;
  /** The arena (PvP), on the same clock. */
  readonly arena: ArenaHost;
  /** Arena messages from things that happened outside a message (someone dropping out), to go
   * out with the next tick. */
  private outbox: Outgoing[] = [];

  constructor(
    readonly state: WorldState,
    players: Map<string, SavedPlayer> = new Map(),
    readonly max = DEFAULT_MAX_PLAYERS,
  ) {
    this.players = players;
    const wilderness = createWilderness(state.seed, state.legacyTowns, state.terrainVersion, state.circumference);
    this.wilderness = wilderness;
    this.patchContext = worldPatchContext(wilderness, layoutCache(wilderness),
      (id) => savedProgress(this.state, id),
      (id) => [...this.state.wildOccupations.values()].some(a => a.members.includes(id)),
    );
    this.arena = new ArenaHost(() => this.state.clock);
  }

  private nextTravellerThink = 0;
  private thinking = false;

  async planTraveller(
    player: number,
    trailId: string,
    choose: (options: TravelOption[], memory: Sighting[]) => Promise<number | null>,
  ) {
    const plan = this.beginTravellerPlan(player, trailId);
    if (!plan) return null;
    try {
      return plan.finish(await choose(plan.options, plan.memory));
    } catch (error) {
      plan.finish(null);
      throw error;
    }
  }

  beginTravellerPlan(player: number, trailId: string) {
    const motion = this.members.get(player)?.motion;
    if (!motion || this.thinking || this.uptime < this.nextTravellerThink) return null;
    this.nextTravellerThink = this.uptime + 3;
    const [x, , z] = motion.p;
    const trail = pathsOf(this.wilderness)
      .trailsNear(x - 150, z - 150, x + 150, z + 150)
      .find((t) => t.id === trailId || t.id + ':second' === trailId);
    const j = trail && journeysOn(this.state.seed, trail).find(walker => walker.trail.id === trailId);
    const old = j ? activeTravelLeg(this.state, j) : undefined;
    if (!j || !decisionDue(j, this.state.clock, old)) return null;
    const p = travellerPose(j, this.state.clock, old);
    if (Math.hypot(x - p.x, z - p.z) > 155) return null;
    const options = travelOptions(this.wilderness, this.state, j);
    if (!options.length) return null;
    const memory = rememberedSightings(this.wilderness, this.state, j);
    this.thinking = true;
    return {
      options,
      memory,
      finish: (index: number | null) => {
        this.thinking = false;
        const stop = index !== null && options[index];
        if (!stop || !this.count || activeTravelLeg(this.state, j) !== old) return null;
        const leg = commitTravellerStop(this.wilderness, this.state, j, stop.at);
        if (leg) this.dirty = true;
        return leg;
      },
    };
  }

  get count(): number {
    return this.members.size;
  }

  /** Players in the save (online or not). */
  get remembered(): number {
    return this.players.size;
  }

  info(id: number): PlayerInfo | null {
    const m = this.members.get(id);
    return m ? { id: m.id, name: m.name, look: m.look } : null;
  }

  everyone(): PlayerInfo[] {
    return [...this.members.values()].map((m) => ({ id: m.id, name: m.name, look: m.look }));
  }

  /** Only the authenticated member can change their profile; keep late arrivals and saves current. */
  updateProfile(id: number, name: string, rawLook: Look): PlayerInfo | null {
    const member = this.members.get(id);
    const look = validLook(rawLook);
    if (!member || !look) return null;
    name = cleanName(name);
    if (
      member.name === name &&
      member.look.character === look.character &&
      member.look.profession === look.profession &&
      member.look.skin === look.skin &&
      member.look.hair === look.hair &&
      member.look.accent === look.accent &&
      member.look.coat === look.coat &&
      member.look.pants === look.pants &&
      member.look.boots === look.boots
    )
      return null;
    if (member.look.character !== look.character || member.look.profession !== look.profession) {
      member.lastComboOpener = undefined;
      member.roleCharge = undefined;
      if (member.look.character !== look.character) {
        member.pattern.clear();
        member.lastPulse = undefined;
      }
    }
    member.name = name;
    member.look = look;
    if (member.motion && (member.slice.infectedAt || member.motion.inkModel)) member.motion = { ...member.motion, inkModel: pairedInk(look.character) };
    const saved = this.players.get(member.token)!;
    saved.name = name;
    saved.look = look;
    this.dirty = true;
    return this.info(id);
  }

  /**
   * Let a player in, with their own things from last time if the token is known. The same
   * token already online is taken to be a dropped connection that never closed: the new one
   * replaces it.
   */
  join(token: string, name: string, look: Look): JoinResult {
    const clean = validLook(look);
    if (!clean) return { ok: false, reason: '角色外观无效' };
    look = clean;
    const old = [...this.members.values()].find((m) => m.token === token);
    if (old) this.leave(old.id);
    if (this.members.size >= this.max) return { ok: false, reason: `服务器已满（${this.max} 人）` };
    let saved = this.players.get(token);
    if (!saved) {
      this.forgetOldest();
      saved = { name, look, slice: newSlice(), seen: this.state.clock };
      this.players.set(token, saved);
    }
    saved.name = name;
    saved.look = look;
    saved.seen = this.state.clock;
    delete saved.offlineSlice;
    const id = this.nextId++;
    this.members.set(id, {
      id,
      token,
      name,
      look,
      slice: saved.slice,
      motion: null,
      motionAt: -Infinity,
      visitAt: -Infinity,
      nextRoleHitAt: -Infinity,
      pattern: new InkPattern(),
      nextMarkAt: -Infinity,
      warningUntil: -Infinity,
      blows: new Map(),
      inkReceipts: new Map(),
      town: null,
      townSince: 0,
      gestures: GESTURE_BURST,
      towns: new Map(),
    });
    this.dirty = true;
    return { ok: true, id, replaced: old?.id ?? null };
  }

  /** Make room for one more remembered player: forget whoever has been away longest. */
  private forgetOldest(): void {
    if (this.players.size < MAX_SAVED_PLAYERS) return;
    const online = new Set([...this.members.values()].map((m) => m.token));
    let oldest: string | null = null;
    let seen = Infinity;
    for (const [token, p] of this.players)
      if (!online.has(token) && p.seen < seen) {
        seen = p.seen;
        oldest = token;
      }
    if (oldest) this.players.delete(oldest);
  }

  leave(id: number): void {
    const m = this.members.get(id);
    if (!m) return;
    const saved = this.players.get(m.token);
    if (saved) saved.seen = this.state.clock;
    this.members.delete(id);
    this.outbox.push(...this.arena.leave(id));
    this.dirty = true;
  }

  move(id: number, motion: Motion, scene: PlaceRef, town: string | null): void {
    const m = this.members.get(id);
    if (!m) return;
    const inArena = this.arena.has(id);
    // the arena has coordinates of its own: a move sent before going in or out means nothing now
    if ((scene.kind === 'arena') !== inArena) return;
    if (!inArena && this.wilderness.planet && !this.wilderness.planet.valid(motion.p[0], motion.p[2])) return;
    if (inArena) {
      const { x, z, radius, ground } = this.arena.site;
      const [px, py, pz] = motion.p;
      if (
        (motion.f & (FLYING | GLIDING)) !== 0 ||
        Math.hypot(px - x, pz - z) > radius ||
        py < ground - 1 ||
        py > ground + ARENA.wall.height + 5
      )
        return;
    }
    if (inArena || motion.h || !(motion.f & GROUNDED) || motion.f & (FLYING | GLIDING | DOWNED | DASHING)) {
      m.roleCharge = undefined;
      m.lastComboOpener = undefined;
    }
    m.motion = { ...motion, inkModel: m.slice.infectedAt || motion.inkModel ? pairedInk(m.look.character) : undefined, inkKills: m.slice.infectedAt?.kills, f: (motion.f & ~(INFECTED | OBSERVING)) | (m.slice.observing ? OBSERVING : 0) | (m.slice.infectedAt && !inArena ? INFECTED : 0) };
    m.motionAt = this.uptime;
    // a town a player claims to be in has to be where they stand (it makes them its keeper)
    const inTown =
      !inArena && town !== null && this.near(motion, { kind: 'complete', city: town }) ? town : null;
    if (inArena || m.slice.observing || !m.slice.infectedAt || (motion.f & DOWNED) || inTown !== m.town) {
      m.pattern.clear();
      m.lastPulse = undefined;
    } else {
      if (motion.h || motion.rest || !(motion.f & GROUNDED) || (motion.f & (FLYING | GLIDING | DASHING | SWIMMING)))
        m.pattern.pending = undefined;
      if (m.pattern.marks.length) m.pattern.prune(pairedInk(m.look.character), this.uptime, motion.p);
    }
    if (inTown !== m.town) {
      m.roleCharge = undefined;
      m.lastComboOpener = undefined;
      m.town = inTown;
      m.townSince = this.uptime;
    }
    if (scene.kind === 'arena') {
      this.arena.track(id, motion.p);
      return;
    }
    m.slice.player = { scene, x: motion.p[0], y: motion.p[1], z: motion.p[2], yaw: motion.yaw };
    if (this.wilderness.planet) recordFootprint(m.slice.explored, this.wilderness.planet, m.slice.player);
    // where everyone stands is worth keeping too (saves still come at most every few seconds)
    this.dirty = true;
  }

  /** Whether a patch acts within reach of where this motion stands. */
  private near(motion: Motion | null, patch: Patch): boolean {
    const place = placeOf(patch);
    if (!place) return true;
    if (!motion) return false;
    if ('city' in patch) {
      // A city id identifies its seeded cell, not its terrain-adjusted centre. Bound the
      // lookup first, then measure the actual town so distant requests stay cheap to reject.
      if (
        Math.hypot(place.x - motion.p[0], place.z - motion.p[2]) >
        NEAR + TUNING.structures.cityGrid * TUNING.world.chunkSize * Math.SQRT2
      )
        return false;
      const town = entranceById(this.wilderness, patch.city);
      return town !== null && Math.hypot(town.x - motion.p[0], town.z - motion.p[2]) <= NEAR;
    }
    return Math.hypot(place.x - motion.p[0], place.z - motion.p[2]) <= NEAR;
  }

  /** The true state of whatever this patch touches in the shared world. */
  private truth(patch: Patch, cityBefore?: CitySave): Fix | null {
    const city = 'city' in patch ? this.state.cities.get(patch.city) : undefined;
    const fix: { -readonly [K in keyof Fix]?: Fix[K] } = {};
    const poolId = fallenId(patch);
    if (poolId) {
      fix.inkPool = [poolId, this.state.inkPools.get(poolId) ?? null];
    }
    if (patch.kind === 'occupyWild') fix.wildOccupations = [[patch.area, this.state.wildOccupations.get(patch.area) ?? null]];
    if (patch.kind === 'hunt') {
      const well = wellOfGuard(patch.monster);
      if (well) fix.heldWell = [well, this.state.heldWells.has(well)];
    }
    if (patch.kind === 'wellGuardFell') {
      fix.heldWell = [patch.well, this.state.heldWells.has(patch.well)];
      const found = this.patchContext.inkWellOf?.(patch.well);
      fix.garrisonLosses = found ? Array.from({ length: wellGarrisonSize(found.well) }, (_, i) => {
        const post = garrisonPost(patch.well, i);
        return [post, this.state.garrisonLosses.get(post) ?? null] as [string, number | null];
      }) : [];
    }
    if (patch.kind === 'hunt') fix.wildOccupations = [...this.state.wildOccupations];
    if (patch.kind === 'overrun') fix.inkArea = [areaKey(patch.site), this.state.inkAreas.get(areaKey(patch.site)) ?? null];
    if ((patch.kind === 'infectNpc' || patch.kind === 'defeatNpc') || patch.kind === 'defeatInfected' || (patch.kind === 'residentArrived' || patch.kind === 'replenishNpc'))
      fix.infectedPerson = [patch.person, this.state.infectedPeople.get(patch.person) ?? null];
    if (city && 'city' in patch) {
      // Accepted operations transmit a delta. Rejections resync the entire village.
      const delta = cityFix(patch.city, cityBefore, city);
      if (delta) fix.city = delta;
    }
    // always: a kill the server would not take has to come back to life on the client (an ink
    // well's guard left dead there would let it try to cleanse the well for a quarter of an hour)
    if (patch.kind === 'hunt') fix.hunted = [[patch.monster, this.state.hunted.get(patch.monster) ?? null]];
    // always: a client that cleansed a well the server would not has to put it back
    if (patch.kind === 'cleanse') fix.cleansed = [[patch.well, this.state.cleansed.get(patch.well) ?? null]];
    return Object.keys(fix).length ? fix : null;
  }

  joinArena(id: number): Outgoing[] {
    const member = this.members.get(id);
    if (!member || member.slice.observing || this.arena.has(id)) return [];
    this.setAside(member);
    return this.arena.join(id);
  }

  leaveArena(id: number): Outgoing[] {
    const member = this.members.get(id);
    if (!member || !this.arena.has(id)) return [];
    this.setAside(member);
    return this.arena.leave(id);
  }

  /** Going in or out of the arena: where they stood belongs to the place they left. Until their
   * first move in the new one they stand nowhere, and look after no town. */
  private setAside(m: Member): void {
    m.motion = null;
    m.town = null;
    m.roleCharge = undefined;
    m.lastComboOpener = undefined;
    m.lastPulse = undefined;
    m.pattern.clear();
  }

  /** A client reports contacts, never a shape, profession, multiplier or damage. */
  inkPattern(id: number, command: InkCommand): Outgoing[] {
    const a = this.members.get(id);
    if (command.t === 'inkCancel') {
      // The movement that stopped the cast can arrive before the cancellation itself.
      if (!a || a.warningUntil < this.uptime) return [];
      a.pattern.interrupt();
      a.warningUntil = -Infinity;
      return this.nearby(id).map(peer => ({ to: peer.id, m: { t: 'inkInterrupted', from: id } }));
    }
    if (!a?.motion || !a.slice.infectedAt || a.slice.observing || this.arena.has(id) ||
        this.uptime - a.motionAt > 1 || a.motion.h || a.motion.rest || !(a.motion.f & GROUNDED) ||
        (a.motion.f & (FLYING | GLIDING | DOWNED | SWIMMING | DASHING))) return [];
    const { pattern, motion } = a;
    const model = pairedInk(a.look.character);
    const strike = ROLE_ATTACKS[model];
    if (pattern.pending && this.uptime > pattern.pending.due + 0.6) pattern.pending = undefined;
    pattern.prune(model, this.uptime, motion.p);

    if (command.t === 'inkPlace') {
      if (this.uptime < a.nextMarkAt) return [];
      const at = this.positionFor(command.at, motion.p);
      const d = inkDistance(at, motion.p);
      if (model === 'yongchao') {
        if (d > 1.4) return [];
      } else {
        const dx = at[0] - motion.p[0], dz = at[2] - motion.p[2];
        const dy = at[1] - motion.p[1] - TUNING.player.eyeHeight;
        const projection = -(dx * Math.sin(motion.yaw) + dz * Math.cos(motion.yaw)) * Math.cos(motion.pitch)
          + dy * Math.sin(motion.pitch);
        // Allow for the difference between an eye ray and a hit at a target's feet.
        if (d > strike.range + 1.4 || projection < d * 0.84 - 2) return [];
      }
      a.nextMarkAt = this.uptime + strike.interval - 0.12;
      pattern.place(at, this.uptime);
      return [];
    }

    if (command.t === 'inkCast') {
      const field = pattern.cast(model, this.uptime, motion.p);
      if (!field) return [];
      a.warningUntil = pattern.pending!.due + 0.6;
      const warnings: Outgoing[] = [];
      for (const peer of this.nearby(id)) {
        const viewer = this.members.get(peer.id)?.motion;
        if (!viewer || this.arena.has(peer.id)) continue;
        warnings.push({ to: peer.id, m: { t: 'inkWarning', from: id, field: {
          model, origin: this.positionFor(field.origin, viewer.p),
          marks: field.marks.map(p => this.positionFor(p, viewer.p)),
        } } });
      }
      return warnings;
    }

    const field = pattern.resolve(this.uptime + 0.08);
    if (!field || model !== field.model || inkDistance(motion.p, field.origin) > 10) return [];
    a.warningUntil = -Infinity;
    a.lastPulse = { field, until: this.uptime + 0.35, left: INK_TARGETS };
    const damage = strike.damage * inkMultiplier(field.marks.length) * factionCombatScale(a.slice.growth, a.slice.infectedAt);
    const hits: Outgoing[] = [];
    for (const target of new Set(command.targets.slice(0, INK_TARGETS))) {
      const b = this.members.get(target);
      if (!this.roleTarget(a, b) || !insideInk(field, this.positionFor(b.motion.p, field.origin))) continue;
      hits.push(...this.issueRoleHit(id, field.origin, b, model, undefined, true, damage, true));
    }
    return hits;
  }

  chargeRole(id: number, active: boolean): void {
    const m = this.members.get(id);
    if (!m) return;
    if (!active) { m.roleCharge = undefined; return; }
    const role = m.slice.infectedAt ? inkPlayerModel(pairedInk(m.look.character)) : heroRole(m.look);
    if (role && m.roleCharge?.model !== role.key && m.motion && !m.motion.h && !(m.motion.f & DASHING) && (m.motion.f & GROUNDED) && !m.slice.observing && !this.arena.has(id))
      m.roleCharge = { model: role.key, at: this.uptime };
  }

  inkTouch(id: number, target: number, cure: boolean, variant?: MoveVariant, extras?: number[]): Outgoing[] {
    if (cure) return [];
    return this.roleHit(id, target, true, variant, extras);
  }

  private roleTarget(attacker: Member, peer?: Member): peer is Member & { motion: Motion } {
    return !!peer?.motion && peer !== attacker && !peer.slice.observing && !this.arena.has(peer.id) &&
      !(peer.motion.f & DOWNED) && this.uptime - peer.motionAt <= 1 && peer.town === attacker.town &&
      !!peer.slice.infectedAt !== !!attacker.slice.infectedAt;
  }

  roleHit(id: number, target: number, ink: boolean, requested?: MoveVariant, extras?: number[]): Outgoing[] {
    const a = this.members.get(id), b = this.members.get(target);
    if (!a?.motion || a.motion.h || !(a.motion.f & GROUNDED) || (a.motion.f & (FLYING | GLIDING | DASHING | DOWNED)) ||
        a.slice.observing || this.arena.has(id) || this.uptime - a.motionAt > 1 || this.uptime < a.nextRoleHitAt ||
        !!a.slice.infectedAt !== ink || !this.roleTarget(a, b)) return [];
    const role = ink ? inkCombatModel(pairedInk(a.look.character)) : heroRole(a.look);
    if (!role || (requested === 'follow' && !canFollow(role.key))) return [];
    // A missed opener only played a gesture. An unearned follow can hit one target
    // with normal reach and damage, without granting an area or opening a combo.
    const variant = requested === 'follow' &&
      (a.lastComboOpener !== role.key || this.uptime > a.nextRoleHitAt + FOLLOW_WINDOW) ? undefined : requested;
    const attack = roleMove(role.key, variant);
    if (!attack) return [];
    if (isHeavy(variant)) {
      if (a.roleCharge?.model !== role.key) return [];
      const held = this.uptime - a.roleCharge.at;
      // Hits arrive on the native contact frame, a little after the forced release.
      const latest = MAX_CHARGE_SECONDS + attack.interval * contactPhase(role.key, variant) + 0.20;
      if (held > latest) { a.roleCharge = undefined; return []; }
      if (held + 0.03 < chargeSeconds(attack.kind)) return [];
    }
    const [ax, ay, az] = a.motion.p, [bx, by, bz] = b.motion.p;
    const planet = this.wilderness.planet;
    const { x: dx, z: dz } = planet ? planet.offset({ x: ax, z: az }, { x: bx, z: bz }) : { x: bx - ax, z: bz - az };
    const dy = by - ay + (attack.kind === 'ranged' ? ROLE_BODY_HEIGHT - TUNING.player.eyeHeight : 0);
    const d = Math.hypot(dx, dy, dz);
    const forward = -(dx * Math.sin(a.motion.yaw) + dz * Math.cos(a.motion.yaw)) * Math.cos(a.motion.pitch)
      + dy * Math.sin(a.motion.pitch);
    if (attack.kind === 'ranged') {
      if (bodyRayDistance(d * d, forward, attack.range) === null) return [];
    } else if (d < 0.001 || d > attack.range || forward < d * Math.cos(meleeAngle(role.key, variant))) return [];
    a.roleCharge = undefined;
    a.lastComboOpener = requested === undefined && canFollow(role.key) ? role.key : undefined;
    a.nextRoleHitAt = this.uptime + attack.interval;
    const damage = attack.damage * factionCombatScale(a.slice.growth, a.slice.infectedAt);
    const hits = this.issueRoleHit(id, a.motion.p, b, role.key, variant, ink, damage, attack.kind === 'ranged');
    const area = requested === variant && roleArea(role.key, variant);
    if (!area || !extras?.length) return hits;
    // The client excludes occluded paths. Recheck every hop, never trusting client damage or radius.
    const seen = new Set([id, target]);
    let origin = area.kind === 'sweep' ? a.motion.p : b.motion.p;
    for (const [index, factor] of area.factors.entries()) {
      const next = extras[index];
      if (next === undefined || seen.has(next)) break;
      const peer = this.members.get(next);
      if (!this.roleTarget(a, peer)) break;
      const [x, y, z] = peer.motion.p;
      const delta = planet ? planet.offset({x: origin[0], z: origin[2]}, {x, z}) : {x: x-origin[0], z: z-origin[2]};
      const distance = Math.hypot(delta.x, y-origin[1], delta.z);
      if (distance > area.radius) break;
      if (area.kind === 'sweep') {
        const along = -(delta.x*Math.sin(a.motion.yaw) + delta.z*Math.cos(a.motion.yaw))*Math.cos(a.motion.pitch)
          + (y-ay)*Math.sin(a.motion.pitch);
        if (distance < 0.001 || along < distance * Math.cos(meleeAngle(role.key, variant))) break;
      }
      hits.push(...this.issueRoleHit(id, a.motion.p, peer, role.key, variant, ink, damage*factor, attack.kind === 'ranged'));
      seen.add(next);
      if (area.kind === 'chain') origin = peer.motion.p;
    }
    return hits;
  }

  private issueRoleHit(id: number, from: Vec3, b: Member, model: ModelKey, variant: MoveVariant | undefined,
    ink: boolean, damage: number, ranged: boolean): Outgoing[] {
    if (!b.motion) return [];
    for (const [key, blow] of b.blows)
      if (this.uptime - blow.at > 3) b.blows.delete(key);
    const serial = ++this.blowSerial;
    if (ink) b.blows.set(serial, { attacker: id, at: this.uptime });
    const defender = b.slice.infectedAt ? inkPlayerModel(pairedInk(b.look.character)) : heroRole(b.look);
    const baseHp = defender ? ROLE_ATTACKS[defender.key].hp : TUNING.combat.playerHp;
    const duelMaxHp = baseHp * factionCombatScale(b.slice.growth, b.slice.infectedAt);
    for (const [key, receipt] of b.inkReceipts) if (this.uptime - receipt.at > 3) b.inkReceipts.delete(key);
    b.inkReceipts.set(serial, { model, variant, attacker: id, at: this.uptime, damage, position: [...b.motion.p] });
    return [{ to: b.id, m: { t: 'inkBlow', human: !ink, ranged, from: this.positionFor(from, b.motion.p), damage, duelMaxHp, serial } }];
  }

  /** An effect on the other side of an ocean chart edge must use its viewer's coordinates. */
  private positionFor(position: Vec3, viewer: Vec3): Vec3 {
    const planet = this.wilderness.planet;
    const [x, y, z] = position;
    const face = chartAt(viewer[0], viewer[2]);
    if (!planet || chartAt(x, z) === face) return position;
    const delta = planet.offset({ x: viewer[0], z: viewer[2] }, { x, z });
    if (Math.hypot(delta.x, delta.z) > VIEW_RANGE) return position;
    const projected = planet.onChart({ x, z }, face);
    return [projected.x, y, projected.z];
  }

  /** Outdoor health belongs to the victim client; accept only one bounded result for a real blow. */
  inkReceipt(id: number, serial: number, amount: number, absorbed: number, hp: number): Outgoing[] {
    const victim = this.members.get(id), receipt = victim?.inkReceipts.get(serial);
    if (!victim || !receipt || this.uptime - receipt.at > 3 ||
        ![amount, absorbed, hp].every(n => Number.isFinite(n) && n >= 0) || hp > 1 ||
        absorbed !== 0 || amount > receipt.damage + 0.001) return [];
    victim.inkReceipts.delete(serial);
    if (amount + absorbed <= 0) return [];
    const at: Vec3 = [receipt.position[0], receipt.position[1] + 1.1, receipt.position[2]];
    const viewers = new Set([id, receipt.attacker, ...this.nearby(id).map(p => p.id)]);
    return [...viewers].filter(to => this.members.has(to)).map(to => {
      const viewer = this.members.get(to)?.motion;
      return { to, m: { t: 'inkResult', model: receipt.model, variant: receipt.variant, attacker: receipt.attacker, target: id, serial, amount, absorbed, hp,
        at: viewer ? this.positionFor(at, viewer.p) : at } };
    });
  }

  /** Judge a player's patch against their own things and the shared world. */
  patch(id: number, patch: Patch): PatchOutcome {
    const fail = (reason: string): PatchOutcome => ({
      ok: false,
      reason,
      shared: false,
      fix: this.truth(patch),
    });
    const m = this.members.get(id);
    if (!m) return fail('不在这个世界里');
    let usedPulse: Member['lastPulse'];
    if (patch.kind === 'startCounterattack') {
      if (this.arena.has(id)) return fail('竞技场内不触发反攻');
      if (!this.near(m.motion, patch)) return fail('离那里太远了');
      const layout = this.patchContext.cityOf(patch.city) as CityLayout | null;
      const gate = layout?.gates?.[patch.gate];
      if (!layout || !gate) return fail('没有安全的出征入口');
      if (patch.mode === 'raid') {
        const x = layout.ox + (gate.ix + 0.5) * layout.cell;
        const z = layout.oz + (gate.iz + 0.5) * layout.cell;
        for (const peer of this.members.values()) {
          if (this.arena.has(peer.id)) continue;
          if (!peer.motion || this.uptime - peer.motionAt > 5) return fail('等待玩家位置同步');
          const dx = x - peer.motion.p[0], dz = z - peer.motion.p[2];
          const distance = Math.hypot(dx, dz);
          if (distance < COUNTERATTACK.spawnDistance + 3 ||
            (distance <= TUNING.world.landscape.far &&
              -dx * Math.sin(peer.motion.yaw) - dz * Math.cos(peer.motion.yaw) >= -0.15 * distance))
            return fail('玩家附近或视野内不刷新反攻队伍');
        }
      }
    }
    if (patch.kind === 'chooseFaction') {
      if (this.arena.has(id) || !m.motion || (m.motion.f & DOWNED))
        return fail('当前无法选择身份');
      if (patch.altar !== undefined &&
          (!(m.motion.f & GROUNDED) || (m.motion.f & (FLYING | GLIDING | SWIMMING)) || m.motion.rest ||
            !this.near(m.motion, { kind: 'baptize', city: patch.altar })))
        return fail('请站到祭坛上变更身份');
    }
    if (patch.kind === 'occupyWild' && this.arena.has(id)) return fail('竞技场里不会落下墨域');
    if (patch.kind === 'replenishNpc') {
      const slot = this.state.infectedPeople.get(patch.person);
      const home = slot?.home ?? slot;
      if (!slot || this.arena.has(id) || [...this.members.values()].some(p =>
        !this.arena.has(p.id) && (!p.motion || !home || Math.hypot(p.motion.p[0] - home.x, p.motion.p[2] - home.z) < 60)))
        return fail('玩家附近不补充人口');
    }
    if (patch.kind === 'captureVillage') {
      const site = this.state.infectedPeople.get(patch.person);
      if (!site || this.arena.has(id) || [...this.members.values()].some(p =>
        !this.arena.has(p.id) && !p.slice.observing && !p.slice.infectedAt && p.slice.player && inInfectionArea(site, p.slice.player)))
        return fail('附近还有未感染的玩家');
    }
    if (
      (patch.kind === 'infectNpc' || patch.kind === 'defeatNpc') || patch.kind === 'overrun' || patch.kind === 'defeatInfected' ||
      (patch.kind === 'death' && patch.inkMonster)
    ) {
      const site = patch.kind === 'death' ? patch
        : patch.kind === 'defeatInfected' ? this.state.infectedPeople.get(patch.person) : patch.site;
      if (patch.kind === 'defeatInfected' && patch.site && (!m.motion ||
          Math.hypot(m.motion.p[0] - patch.site.x, m.motion.p[2] - patch.site.z) > 110)) return fail('不在交战现场');
      // Towns and wilderness share world coordinates; a border is not a combat boundary.
      if (
        !site || this.arena.has(id) || !m.motion || !m.slice.player ||
        Math.hypot(m.motion.p[0] - site.x, m.motion.p[2] - site.z) > (patch.kind === 'death' ? 12 : 110)
      )
        return fail('不在感染现场');
      if (patch.kind === 'overrun' && [...this.members.values()].some(p => !this.arena.has(p.id) && !p.slice.observing && !p.slice.infectedAt && p.slice.player &&
          inInfectionArea(site,p.slice.player))) return fail('附近还有未感染的玩家');
      if ((patch.kind === 'infectNpc' || patch.kind === 'defeatNpc') && patch.byPlayer) {
        if (!(m.motion.f & GROUNDED) || (m.motion.f & (FLYING | GLIDING))) return fail('空中无法攻击');
        const form = m.slice.infectedAt;
        if (!form || patch.thrown || !clips[pairedInk(m.look.character)]?.Attack)
          return fail('无法使用这次感染攻击');
        const model = inkPlayerModel(pairedInk(m.look.character));
        if (!model) return fail('未知的玩家形态');
        const range = ROLE_ATTACKS[model.key].range + 0.35;
        const point: Vec3 = [site.x, site.y, site.z];
        if (inkDistance(m.motion.p, point) > range) {
          const pulse = m.lastPulse;
          if (patch.kind !== 'defeatNpc' || !pulse || this.uptime > pulse.until || pulse.left <= 0 ||
              !insideInk(pulse.field, point)) return fail('村民超出了攻击范围');
          usedPulse = pulse;
        }
      }
    }
    if (patch.kind === 'enterInkWell') {
      if (!m.motion || this.arena.has(id) || m.motion.f & (DOWNED | FLYING) || !this.near(m.motion, patch)) return fail('请站进墨泉');
      const site = this.patchContext.inkWellOf?.(patch.well);
      if (!site || !inWellPool(site.well, ...m.motion.p)) return fail('请站进墨泉');
    }
    const target = patch.fall;
    if (target && (!m.motion || Math.hypot(target.x - m.motion.p[0], target.z - m.motion.p[2],
      target.y - m.motion.p[1]) > 160)) return fail('距离墨迹太远');
    if (!this.near(m.motion, patch)) return fail('离那里太远了');
    if ('city' in patch && !this.townAllowed(m, patch.city)) return fail('一下子去了太多城');
    if (patch.kind === 'baptize') {
      const altar = this.patchContext.altarOf?.(patch.city);
      if (!altar || !m.motion || this.arena.has(id) || !(m.motion.f & GROUNDED) || (m.motion.f & (DOWNED | GLIDING | FLYING)) ||
          Math.hypot(m.motion.p[0] - altar.x, m.motion.p[1] - (altar.y + 0.21), m.motion.p[2] - altar.z) > ALTAR_RADIUS)
        return fail('请站到祭坛上洗礼');
    }
    if (patch.kind === 'restoreAltar') {
      const altar = this.patchContext.altarOf?.(patch.city);
      if (!altar || !m.motion || this.arena.has(id) || m.slice.infectedAt ||
          Math.hypot(m.motion.p[0] - altar.x, m.motion.p[1] - (altar.y + 0.21), m.motion.p[2] - altar.z) > 3.5)
        return fail('请站到祭坛上修复');
    }
    const firstInfection = !m.slice.infectedAt;
    if (patch.kind === 'death' && patch.inkBlow && !m.blows.has(patch.inkBlow))
      return fail('这次墨怪攻击已经失效');
    const { result, cityBefore } = this.attempt(m, patch);
    if (!result.ok) return fail(result.reason);
    if (usedPulse) usedPulse.left--;
    if (patch.kind === 'death' || m.slice.observing || !m.slice.infectedAt) {
      m.pattern.clear();
      m.lastPulse = undefined;
    }
    if (patch.kind === 'death') {
      m.roleCharge = undefined;
      m.lastComboOpener = undefined;
      const blow = patch.inkBlow && m.blows.get(patch.inkBlow);
      m.blows.clear();
      if (firstInfection && patch.inkMonster && blow && this.uptime - blow.at <= 3) {
        const attacker = this.members.get(blow.attacker);
        if (attacker?.slice.infectedAt) {
          const kills = (attacker.slice.infectedAt.kills ?? 0) + 1;
          attacker.slice.infectedAt = { ...attacker.slice.infectedAt, kills };
          this.outbox.push({ to: attacker.id, m: { t: 'inkStatus', kills } });
        }
      }
    }
    this.dirty = true;
    // what the shared world ended with (stamped with the server's clock, where it matters)
    return { ok: true, shared: SHARED_KINDS.has(patch.kind), fix: this.truth(patch, cityBefore) };
  }

  /** Whether this player may act in this town now (see TOWN_BUDGET); remembers it if so. */
  private townAllowed(m: Member, town: string): boolean {
    for (const [t, when] of m.towns) if (this.uptime - when > TOWN_WINDOW) m.towns.delete(t);
    if (!m.towns.has(town) && m.towns.size >= TOWN_BUDGET) return false;
    m.towns.set(town, this.uptime);
    return true;
  }

  /** Run a patch so that it either fully happens or leaves nothing behind (not even a half-paid
   * reward from one that threw partway). */
  private attempt(m: Member, patch: Patch): { result: PatchResult; cityBefore: CitySave | undefined } {
    // Patches cannot change the movement journal. Keep it out of the per-action rollback copy.
    const { explored, ...rest } = m.slice;
    const slice = { ...structuredClone(rest), explored };
    const city = 'city' in patch ? patch.city : null;
    const citySave = city ? this.state.cities.get(city) : undefined;
    const cityBefore = citySave ? structuredClone(citySave) : undefined;
    const timed =
      patch.kind === 'hunt'
        ? { map: this.state.hunted, key: patch.monster }
        : patch.kind === 'cleanse'
          ? { map: this.state.cleansed, key: patch.well }
          : null;
    const timedBefore = timed?.map.get(timed.key);
    let result: PatchResult;
    try {
      result = withSlice(this.state, m.slice, () => applyPatch(this.state, patch, this.patchContext));
    } catch {
      result = { ok: false, reason: '无法识别的操作' };
    }
    if (!result.ok) {
      Object.assign(m.slice, slice);
      if (city) {
        if (cityBefore) this.state.cities.set(city, cityBefore);
        else this.state.cities.delete(city);
      }
      if (timed) {
        if (timedBefore === undefined) timed.map.delete(timed.key);
        else timed.map.set(timed.key, timedBefore);
      }
    }
    return { result, cityBefore };
  }

  /** A player's own things as text (sent to them on joining, or to correct them). */
  sliceOf(id: number, includeFootprints = true): string | null {
    const m = this.members.get(id);
    if (!m) return null;
    return serializeSlice(includeFootprints ? m.slice : { ...m.slice, explored: new Set() });
  }

  /** The shared world as text, for a joining player. */
  world(): string {
    return serializeWorld(this.state);
  }

  /** Time passes. Returns the arena's messages (rounds starting and ending, players getting up,
   * ink circles biting). */
  tick(dt: number): Outgoing[] {
    this.uptime += dt;
    this.state.clock += dt;
    for (const m of this.members.values()) {
      m.gestures = Math.min(GESTURE_BURST, m.gestures + GESTURE_RATE * dt);
    }
    const out = [...this.outbox, ...this.arena.tick()];
    this.outbox = [];
    return out;
  }

  /** Town id -> player who has been inside longest. */
  keepers(): Map<string, number> {
    const out = new Map<string, { id: number; since: number }>();
    for (const m of this.members.values()) {
      if (!m.town) continue;
      const k = out.get(m.town);
      if (!k || m.townSince < k.since || (m.townSince === k.since && m.id < k.id))
        out.set(m.town, { id: m.id, since: m.townSince });
    }
    return new Map([...out].map(([town, k]) => [town, k.id]));
  }

  /** The other players near this one, with their latest motion. */
  locations(id: number): FriendLocation[] {
    const arena = this.arena.members();
    const hidden = arena.includes(id);
    return [...this.members.values()]
      .filter((m) => m.id !== id)
      .map((m) => {
        const playing = arena.includes(m.id);
        const fresh = m.motion && this.uptime - m.motionAt <= 5;
        return {
          id: m.id,
          arena: playing,
          alive: !!fresh && !(m.motion!.f & DOWNED),
          p: fresh && !hidden && !playing ? m.motion!.p : null,
          scene: fresh && !hidden && !playing ? (m.slice.player?.scene ?? null) : null,
        };
      });
  }

  visit(id: number, target: number, request: number): Extract<ServerMessage, { t: 'visit' }> {
    const fail = (reason: string): Extract<ServerMessage, { t: 'visit' }> => ({
      t: 'visit',
      request,
      target: null,
      reason,
    });
    const me = this.members.get(id);
    if (!me || id === target) return fail('请选择另一位伙伴');
    if (this.arena.members().includes(id)) return fail('竞技场内不能传送');
    const friend = this.locations(id).find((p) => p.id === target);
    if (!friend) return fail('伙伴已离线');
    if (friend.arena) return fail('伙伴正在竞技场中');
    if (!me.motion || this.uptime - me.motionAt > 5 || !friend.p) return fail('等待玩家位置更新');
    if (me.motion.f & DOWNED || !friend.alive) return fail('倒下时不能传送，请等待恢复');
    const remaining = 8 - (this.uptime - me.visitAt);
    if (remaining > 0) return fail(`请等 ${Math.ceil(remaining)} 秒再传送`);
    me.visitAt = this.uptime;
    return { t: 'visit', request, target: friend, reason: '' };
  }

  /** Snapshot reuse is scoped to one tick. Cross-chart projections are always viewer-specific. */
  nearby(id: number, sameChart?: Map<number, Motion & { id: number }>): (Motion & { id: number })[] {
    const me = this.members.get(id)?.motion;
    if (!me) return [];
    const out: (Motion & { id: number })[] = [];
    // those in the arena see each other, and nobody else; nobody outside sees in
    if (this.arena.has(id)) {
      for (const m of this.members.values())
        if (m.id !== id && m.motion && this.arena.has(m.id)) out.push({ id: m.id, ...m.motion });
      return out;
    }
    const planet = this.wilderness.planet;
    const face = chartAt(me.p[0], me.p[2]);
    const range = VIEW_RANGE * (planet?.scaleAt(me.p[0], me.p[2]) ?? 1);
    for (const m of this.members.values()) {
      if (m.id === id || !m.motion || this.arena.has(m.id)) continue;
      const motion = m.motion, [x,y,z] = motion.p;
      if (planet && face !== chartAt(x,z)) {
        const delta = planet.offset({ x:me.p[0],z:me.p[2] },{ x,z });
        if (Math.hypot(delta.x,delta.z) > VIEW_RANGE) continue;
        const p = planet.onChart({x,z},face), c = Math.cos(p.turn), s = Math.sin(p.turn);
        const [vx,vy,vz] = motion.v;
        out.push({ ...motion,id:m.id,p:[p.x,y,p.z],yaw:motion.yaw+p.turn,
          v:[c*vx+s*vz,vy,c*vz-s*vx],
          ...(motion.rest ? { rest:{ ...motion.rest,yaw:motion.rest.yaw+p.turn } } : {}) });
      } else if (Math.hypot(x - me.p[0], z - me.p[2]) <= range) {
        let sample = sameChart?.get(m.id);
        if (!sample) {
          sample = { id: m.id, ...motion };
          sameChart?.set(m.id, sample);
        }
        out.push(sample);
      }
    }
    return out;
  }

  /** Who gets to see this player's gesture: the players near them, or nobody when they send
   * too many. The server only passes it on; nothing about it is judged. */
  gesture(id: number): number[] {
    const m = this.members.get(id);
    if (!m || m.slice.observing || m.gestures < 1) return [];
    m.gestures -= 1;
    return this.nearby(id).map((o) => o.id);
  }

  /** The save file: the shared world and every player remembered. */
  save(): string {
    const players: Record<string, { name: string; look: Look; slice: string; seen: number }> = {};
    const online = new Set([...this.members.values()].map(m => m.token));
    for (const [token, p] of this.players) {
      const slice = online.has(token) ? serializeSlice(p.slice) : (p.offlineSlice ??= serializeSlice(p.slice));
      players[token] = { name: p.name, look: p.look, slice, seen: p.seen };
    }
    this.dirty = false;
    return JSON.stringify({ v: 1, world: serializeWorld(this.state), players });
  }

  /** Read a save file back. Throws SaveError when the world in it is unreadable; a broken
   * player entry is skipped (that player starts fresh). */
  static load(text: string, max?: number): WorldHost {
    const raw = JSON.parse(text) as {
      world?: unknown;
      players?: Record<string, { name?: unknown; look?: unknown; slice?: unknown; seen?: unknown }>;
    };
    const state = deserializeWorld(String(raw.world));
    const players = new Map<string, SavedPlayer>();
    for (const [token, p] of Object.entries(raw.players ?? {})) {
      if (players.size >= MAX_SAVED_PLAYERS) break;
      try {
        const look = validLook(p.look);
        if (!look || !/^[\w-]{8,64}$/.test(token)) continue;
        const seen = typeof p.seen === 'number' && Number.isFinite(p.seen) ? p.seen : 0;
        players.set(token, { name: cleanName(p.name), look, slice: deserializeSlice(String(p.slice)), seen });
      } catch {
        // skip it
      }
    }
    return new WorldHost(state, players, max);
  }
}
