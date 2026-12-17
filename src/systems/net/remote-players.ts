import { INK_TARGETS, insideInk, type InkField } from '@/content/ink-pattern';
import { roleStroke } from '@/systems/effects/role-stroke';
import { ROLE_BODY_HEIGHT, bodyRayDistance } from '@/world/role-sight';
import { contactPhase, releasePhase, DRAW_PHASE } from '@/content/attack-motion';
import { humanCombatModel, humanPlayerModel } from '@/content/player-model-roster';
import { localInk } from '@/systems/figures/ink-transition';
import { extraHits, roleArea } from '@/content/role-area';
import { ROLE_ATTACKS, meleeAngle, type ModelKey, humanAttack, roleMove, type MoveVariant } from '@/content/role-combat';
import { inkPlayerModel } from '@/content/player-model-roster';
// The other players in a server world, drawn with the character models. Motion arrives 20 times
// a second; each player is drawn 100 ms in the past, between the two samples around that moment,
// so they move smoothly however the packets bunch up. Their walk cycle comes from how fast
// they are going; flags say whether they are on the ground, gliding or swimming. They carry what
// they hold (the motion says what), aim, and act out
// their attacks and skills as the gestures come in. In the arena they also flinch when hit and
// go down in ink, and wear their team's colour.
import { InkTransition, humanMelt, inkCastPose, monsterSize } from '@/systems/figures/ink-transition';
import clips from '@/content/ink-clips';
import { STARTING_INK_MODEL } from '@/content/wild-models';
import { swimPoseY } from '@/systems/figures/player-swim';
import * as THREE from 'three';
import { ENEMIES, enemyIndex } from '@/content/enemies';
import { MonsterFigures } from '@/systems/combat/monster-figure';
import type { Body } from '@/engine/physics/world';
import { avoidPerson } from '@/engine/physics/character-contact';
import type { Look } from '@/content/characters';
import { TUNING } from '@/content/tuning';
import { makeInkMaterial } from '@/engine/render/ink-material';
import type { GameContext, System } from '@/game/types';
import { NameTags } from '@/shell/name-tags';
import { ACTION_SECONDS, PlayerFigures } from '@/systems/figures/player-figure';
import { FlightMotion } from '@/systems/figures/flight-motion';
import { backpedaling, walkHeading } from '@/systems/figures/walk-heading';
import { GroundSteps } from '@/systems/figures/attack-footwork';
import type { Visitor } from '@/world/npc-attention';
import type { FactionPeer } from '@/world/faction-hint';
import {
  AIMING,
  DOWNED,
  INFECTED,
  OBSERVING,
  FLYING,
  GLIDING,
  GROUNDED,
  type Gesture,
  type HeldItem,
  type Motion,
  HELD_ITEMS,
  type PlayerInfo,
  SWIMMING,
  validRest,
  displayHealth,
} from '@/world/net/protocol';

/** How far in the past others are drawn, seconds. */
const DELAY = 0.1;
/** Samples kept per player. */
const KEEP = 12;
/** Players not heard from for this long (out of range, or gone) are not drawn. */
const STALE = 2;
/** After firing, a gun stays up at the shoulder this long. */
const AIM_HOLD = 0.8;
/** How fast sighting eases in and out (per second, exponential). */
const EASE = 10;

interface Sample {
  readonly t: number;
  readonly m: Motion;
}

interface Remote {
  info: PlayerInfo;
  readonly samples: Sample[];
  morph?: InkTransition;
  castAt?: number;
  walk: number;
  walkYaw?: number;
  readonly groundSteps: GroundSteps;
  readonly flight: FlightMotion;
  /** 1 just hit, easing to 0. */
  hurt: number;
  /** -1 standing; 0..1 going down in ink. */
  dying: number;
  /** The attack or skill being acted out: when it starts (this system's clock; a gesture is
   * played as late as the motion is drawn) and what it was done with. */
  action: { readonly kind: Gesture; readonly variant?: MoveVariant; readonly item: HeldItem | null; readonly start: number; inkSwing?: boolean; strokeReady?: boolean; strokeReleased?: boolean } | null;
  /** When they last fired, for keeping the gun up. */
  fired: number;
  aim: number;
  /** A team colour over their own accent, or null. */
  accent: number | null;
  /** Where they are drawn this frame (feet), followed by hit markers and health bars. */
  readonly at: { x: number; y: number; z: number; yaw: number };
  drawn: boolean;
}

/** Seconds to go all the way down in ink. */
const FALL = 1.2;

/** The motion between two samples at time t (positions and angles eased, flags from the later). */
export function interpolate(samples: readonly Sample[], t: number): Motion | null {
  if (!samples.length) return null;
  const last = samples[samples.length - 1]!;
  if (t >= last.t) return last.m;
  let i = samples.length - 1;
  while (i > 0 && samples[i - 1]!.t > t) i--;
  if (i === 0) return samples[0]!.m;
  const a = samples[i - 1]!;
  const b = samples[i]!;
  const k = (t - a.t) / Math.max(1e-6, b.t - a.t);
  const lerp = (x: number, y: number): number => x + (y - x) * k;
  const angle = (x: number, y: number): number => x + Math.atan2(Math.sin(y - x), Math.cos(y - x)) * k;
  const ar = a.m.rest,
    br = b.m.rest;
  const rest =
    ar || br
      ? {
          sitting: lerp(ar?.sitting ?? 0, br?.sitting ?? 0),
          lying: lerp(ar?.lying ?? 0, br?.lying ?? 0),
          groundPitch: lerp(ar?.groundPitch ?? br!.groundPitch, br?.groundPitch ?? ar!.groundPitch),
          groundRoll: lerp(ar?.groundRoll ?? br!.groundRoll, br?.groundRoll ?? ar!.groundRoll),
          ...((br ?? ar)?.bench ? { bench: true } : {}),
          yaw: angle(ar?.yaw ?? a.m.yaw, br?.yaw ?? b.m.yaw),
        }
      : undefined;
  return {
    inkKills: b.m.inkKills,
    ...(b.m.aiHealth && { aiHealth: b.m.aiHealth }),
    inkModel: b.m.inkModel,
    ...(rest ? { rest } : {}),
    p: [lerp(a.m.p[0], b.m.p[0]), lerp(a.m.p[1], b.m.p[1]), lerp(a.m.p[2], b.m.p[2])],
    v: [lerp(a.m.v[0], b.m.v[0]), lerp(a.m.v[1], b.m.v[1]), lerp(a.m.v[2], b.m.v[2])],
    yaw: angle(a.m.yaw, b.m.yaw),
    pitch: lerp(a.m.pitch, b.m.pitch),
    f: b.m.f,
    h: b.m.h,
  };
}

export class RemotePlayers implements System {
  readonly id = 'remote-players';
  private readonly players = new Map<number, Remote>();
  private readonly group = new THREE.Group();
  private readonly material = makeInkMaterial({ cloth: true });
  private readonly figures = new PlayerFigures(this.group, this.material);
  private inkFigures?: MonsterFigures;
  private readonly tags: NameTags;
  private readonly head = new THREE.Vector3();
  private t = 0;

  constructor(
    private readonly ctx: GameContext,
    overlay: HTMLElement,
  ) {
    this.tags = new NameTags(ctx, overlay);
  }

  hasAiHealth(id: number): boolean {
    return !!this.players.get(id)?.samples.at(-1)?.m.aiHealth;
  }

  /** Use the view that drew this frame, not the actor's eye camera used for gameplay. */
  renderTags(camera: THREE.PerspectiveCamera, aiHead?: THREE.Vector3): void {
    const { combat } = this.ctx;
    if (aiHead && combat.alive && combat.hp > 0) this.tags.place(-1, '', aiHead, null, displayHealth(combat));
    else this.tags.remove(-1);
    this.tags.render(camera);
  }

  /** Everyone in the world but this player, for the menu. */
  list(): PlayerInfo[] {
    return [...this.players.values()].map((r) => r.info);
  }

  add(info: PlayerInfo): void {
    const r = this.players.get(info.id);
    if (r) {
      if (r.info.look.character !== info.look.character || r.info.look.profession !== info.look.profession) r.action = null;
      r.info = info;
    } else
      this.players.set(info.id, {
        info,
        samples: [],
        walk: Math.random() * 6,
        groundSteps: new GroundSteps(),
        flight: new FlightMotion(),
        hurt: 0,
        dying: -1,
        action: null,
        fired: -Infinity,
        aim: 0,
        accent: null,
        at: { x: 0, y: 0, z: 0, yaw: 0 },
        drawn: false,
      });
  }

  /** Where a player is drawn now (feet), or null when they are not drawn. Live: the same
   * object moves with them. */
  where(id: number): { readonly x: number; readonly y: number; readonly z: number } | null {
    const r = this.players.get(id);
    return r?.drawn ? r.at : null;
  }

  /** Who is drawn, standing, right now. */
  standing(): number[] {
    return [...this.players].filter(([, r]) => r.drawn && r.dying < 0).map(([id]) => id);
  }

  npcVisitors(out: Visitor[]): void {
    for (const [id, r] of this.players) {
      const motion = r.samples.at(-1)?.m;
      if (!r.drawn || r.dying >= 0 || !motion || motion.f & (DOWNED | FLYING | GLIDING | INFECTED | OBSERVING)) continue;
      const rest = motion.rest;
      const eyeHeight = 1.5 - 0.65 * (rest?.sitting ?? 0) - 1.15 * (rest?.lying ?? 0);
      out.push({ id, x: r.at.x, y: r.at.y, z: r.at.z, eyeY: r.at.y + eyeHeight });
    }
  }

  /** Living, non-observing peers' factions and last known world positions. */
  visiblePeers() {
    return [...this.players.values()].flatMap(r => {
      const sample = r.samples.at(-1);
      if (!r.drawn || !sample || this.t - sample.t >= STALE || r.dying >= 0 || sample.m.f & (DOWNED | OBSERVING)) return [];
      return [{ id: r.info.id, name: r.info.name, x: r.at.x, y: r.at.y, z: r.at.z, ink: !!(sample.m.f & INFECTED) }];
    });
  }

  peerFactions(): FactionPeer[] {
    const out: FactionPeer[] = [];
    for (const r of this.players.values()) {
      const sample = r.samples.at(-1);
      if (!sample || this.t - sample.t >= STALE || r.dying >= 0 || sample.m.f & (DOWNED | OBSERVING)) continue;
      out.push({
        faction: sample.m.f & INFECTED ? 'ink' : 'villager',
        x: r.drawn ? r.at.x : sample.m.p[0],
        z: r.drawn ? r.at.z : sample.m.p[2],
      });
    }
    return out;
  }

  /** A weapon dash cannot start or escape an engagement within either role's reach. */
  inWeaponDashRange(dashDistance: number): boolean {
    const { player, arena, scenes } = this.ctx;
    const reach = humanAttack(player.currentLook)?.range ?? 0;
    const from = player.position.clone();
    from.y += 1;
    const direction = new THREE.Vector3();
    for (const [id, r] of this.players) {
      const sample = r.samples.at(-1);
      if (!sample || this.t - sample.t >= STALE || r.dying >= 0 || !(sample.m.f & INFECTED) ||
          (sample.m.f & (DOWNED | OBSERVING)) || arena?.state?.members.some(member => member.id === id)) continue;
      const ink = inkPlayerModel(sample.m.inkModel ?? STARTING_INK_MODEL);
      const range = Math.max(reach, ink ? ROLE_ATTACKS[ink.key].range : 0) + dashDistance;
      const [x, y, z] = sample.m.p;
      direction.set(x, y + 1, z).sub(from);
      const distance = direction.length();
      if (distance <= range && (distance < 0.001 ||
          !scenes.active.physics.raycast(from, direction.divideScalar(distance), distance))) return true;
    }
    return false;
  }

  private roleTarget(r: Remote, ink: boolean): boolean {
    const sample = r.samples.at(-1);
    return !!sample && r.drawn && r.dying < 0 && this.t - sample.t < STALE && !(sample.m.f & (DOWNED | OBSERVING)) &&
      !!(sample.m.f & INFECTED) === ink && !this.ctx.arena?.state?.members.some(member => member.id === r.info.id);
  }

  inkGesture(id: number, active: boolean): void {
    const r = this.players.get(id);
    if (r) r.castAt = active ? this.t : undefined;
  }

  inkTargets(field: InkField): number[] {
    const hits: { id: number; distance: number }[] = [];
    const origin = new THREE.Vector3(...field.origin);
    origin.y += 1;
    for (const [id, r] of this.players) {
      const { x, y, z } = r.at;
      if (!this.roleTarget(r, false) || !insideInk(field, [x, y, z])) continue;
      const dir = new THREE.Vector3(x, y + 1, z).sub(origin);
      const distance = dir.length();
      if (distance > 0.01 && this.ctx.scenes.active.physics.raycast(origin, dir.normalize(), distance)) continue;
      hits.push({ id, distance });
    }
    return hits.sort((a, b) => a.distance - b.distance).slice(0, INK_TARGETS).map(hit => hit.id);
  }

  roleExtras(primary: number, model: ModelKey, variant?: MoveVariant) {
    const area = roleArea(model, variant);
    const first = this.players.get(primary);
    const sample = first?.samples.at(-1);
    if (!area || !first || !sample) return;
    const targetInk = !!(sample.m.f & INFECTED);
    const { player, scenes } = this.ctx;
    const center = area.kind === 'sweep' ? player.position : new THREE.Vector3().copy(first.at);
    const points = new Map<number, THREE.Vector3>();
    const minCos = Math.cos(meleeAngle(model, variant));
    for (const [id, r] of this.players) {
      if (id === primary || !this.roleTarget(r, targetInk)) continue;
      const p = new THREE.Vector3().copy(r.at);
      if (area.kind === 'sweep' && p.clone().sub(center).normalize().dot(player.forward) < minCos) continue;
      points.set(id, p);
    }
    const chest = (p: THREE.Vector3) => p.clone().setY(p.y + 1.1);
    const hits = extraHits(area, center, points.keys(), id => points.get(id)!, (a, b) => a.distanceTo(b),
      (a, b) => !scenes.active.physics.raycast(chest(a), b.clone().sub(a).normalize(), a.distanceTo(b)));
    if (area.kind === 'chain') for (const hit of hits)
      this.ctx.events.emit('role:arc', { from: chest(hit.from), to: chest(points.get(hit.target)!) });
    return hits.map(hit => hit.target);
  }

  inkTarget(cure: boolean, range: number, ranged?: boolean, model?: ModelKey, variant?: MoveVariant) {
    const { player, scenes } = this.ctx;
    const role = inkPlayerModel(localInk.get(this.ctx)?.model);
    const ray = ranged ?? (role && ROLE_ATTACKS[role.key].kind === 'ranged');
    let result: { id: number; dist: number } | null = null;
    const origin = ray ? player.eye : player.position.clone().add(new THREE.Vector3(0, 1, 0));
    if (ray) range = scenes.active.physics.raycast(origin, player.forward, range)?.dist ?? range;
    const dir = new THREE.Vector3();
    for (const [id, r] of this.players) {
      if (!this.roleTarget(r, cure)) continue;
      dir.set(r.at.x, r.at.y + (ray ? ROLE_BODY_HEIGHT : 1), r.at.z).sub(origin);
      let dist: number | null;
      if (ray) {
        dist = bodyRayDistance(dir.lengthSq(), dir.dot(player.forward), range);
        if (dist === null) continue;
      } else {
        dist = dir.length();
        if (dist < 0.001 || dist > range || dir.divideScalar(dist).dot(player.forward) < (model ? Math.cos(meleeAngle(model, variant)) : 0.75) ||
            scenes.active.physics.raycast(origin, dir, dist)) continue;
      }
      range = dist;
      result = { id, dist };
    }
    return result;
  }

  avoidPlayers(body: Body, dt: number, me: number): void {
    if (this.ctx.state.observing) return;
    for (const [id, r] of this.players) {
      const sample = r.samples.at(-1);
      if (!sample || this.t - sample.t >= STALE || r.dying >= 0 || sample.m.f & (DOWNED | OBSERVING)) continue;
      const { p, rest, f } = sample.m;
      const height =
        TUNING.player.height - (f & SWIMMING ? 0.65 : (rest?.lying ?? 0) * 1.2 + (rest?.sitting ?? 0) * 0.7);
      avoidPerson(body, p[0], p[1], p[2], height, dt, me < id ? -1 : 1);
    }
  }

  flinch(id: number): void {
    const r = this.players.get(id);
    if (r) r.hurt = 1;
  }
  anchor(id: number): { x: number; y: number; z: number } | undefined { return this.players.get(id)?.at; }

  /** They attacked or used a skill: act it out. With `item`, it is done with that (the arena
   * says which weapon) rather than whatever their motion last said was in hand. */
  gesture(id: number, kind: Gesture, item?: HeldItem, variant?: MoveVariant): void {
    const r = this.players.get(id);
    if (!r || r.dying >= 0 || (kind !== 'attack' && kind !== 'skill')) return;
    const start = this.t + DELAY;
    r.action = { kind, variant, item: item && HELD_ITEMS.includes(item) ? item : null, start };
    if (kind === 'attack') r.fired = start;
  }

  fall(id: number): void {
    const r = this.players.get(id);
    if (r && r.dying < 0) r.dying = 0;
  }

  /** Up again at `p`: drawn there at once, not sliding over from where they fell. */
  rise(id: number, p: readonly [number, number, number], yaw: number): void {
    const r = this.players.get(id);
    if (!r) return;
    r.dying = -1;
    r.hurt = 0;
    r.action = null;
    r.flight.reset();
    r.samples.length = 0;
    r.walkYaw = yaw;
    r.samples.push({ t: this.t - 1, m: { p, v: [0, 0, 0], yaw, pitch: 0, f: GROUNDED } });
  }

  /** This player went somewhere else altogether: nobody seen before is in sight until the server
   * says where they are again. */
  forget(): void {
    for (const r of this.players.values()) {
      r.samples.length = 0;
      r.dying = -1;
      r.hurt = 0;
      r.action = null;
    }
  }

  setAccent(id: number, accent: number | null): void {
    const r = this.players.get(id);
    if (r) r.accent = accent;
  }

  remove(id: number): void {
    this.players.delete(id);
    this.tags.remove(id);
  }

  /** A motion sample for one player, as it arrived. */
  push(id: number, m: Motion): void {
    const r = this.players.get(id);
    if (!r) return;
    const wasDown = !!(r.samples.at(-1)?.m.f! & DOWNED);
    const last = r.samples.at(-1)?.m.p;
    if (last && Math.hypot(m.p[0]-last[0],m.p[2]-last[2]) > 2000) {
      r.samples.length = 0;
      r.walkYaw = m.yaw;
    }
    if (m.f & DOWNED) {
      if (r.dying < 0) this.fall(id);
    } else if (wasDown) {
      r.dying = -1;
      r.hurt = 0;
      r.action = null;
    }
    r.samples.push({ t: this.t, m });
    if (r.samples.length > KEEP) r.samples.shift();
  }

  update(dt: number): void {
    this.t += dt;
    const root = this.ctx.scenes.active.root;
    if (this.group.parent !== root) root.add(this.group);
    this.figures.begin();
    this.inkFigures?.begin();
    for (const [id, r] of this.players) {
      const newest = r.samples[r.samples.length - 1];
      const m = newest && this.t - newest.t < STALE ? interpolate(r.samples, this.t - DELAY) : null;
      r.drawn = m !== null;
      if (!m) {
        r.morph = undefined;
        r.walkYaw = undefined;
        r.flight.reset();
        this.tags.remove(id);
        continue;
      }
      r.hurt = Math.max(0, r.hurt - dt * 4);
      if (r.dying >= 0) r.dying = Math.min(1, r.dying + dt / FALL);
      // Foot placement follows the physical rig, independently of the selected profession.
      const stepModel = m.f & INFECTED ? inkPlayerModel(m.inkModel ?? STARTING_INK_MODEL) : humanPlayerModel(r.info.look.character);
      r.groundSteps.advance(m.p[0] - r.at.x, m.p[2] - r.at.z, dt, m.yaw, stepModel?.key);
      r.at.x = m.p[0];
      r.at.y = m.p[1];
      r.at.z = m.p[2];
      r.at.yaw = m.yaw;
      // A teleport or a late snapshot can put the delayed figure around the lens for a frame.
      const eye = this.ctx.renderer.camera.position;
      if (
        Math.hypot(eye.x - r.at.x, eye.z - r.at.z) < 0.48 &&
        eye.y > r.at.y - 0.1 &&
        eye.y < r.at.y + TUNING.player.height + 0.35
      ) {
        this.tags.remove(id);
        continue;
      }
      const speed = Math.hypot(m.v[0], m.v[2]);
      r.flight.update(dt, (m.f & FLYING) !== 0 && r.dying < 0, m.yaw, speed, m.v[1]);
      const stride = Math.min(1.7, speed / (m.f & INFECTED ? TUNING.player.inkWalkSpeed : TUNING.player.walkSpeed));
      const swim = (m.f & SWIMMING) !== 0;
      r.walk += dt * (swim ? TUNING.player.swimStrokeRate : 6 * Math.min(1.5, stride));
      const look: Look = r.accent === null ? r.info.look : { ...r.info.look, accent: r.accent };
      const rest = r.dying < 0 && !(m.f & (FLYING | GLIDING | SWIMMING | DOWNED)) ? validRest(m.rest) : null;
      const resting = rest ? rest.sitting + rest.lying : 0;
      // what they act with: the weapon an arena attack named, while it plays out
      let held: HeldItem | null = !swim && m.h && HELD_ITEMS.includes(m.h) ? m.h : null;
      const prep = swim ? undefined : m.prep;
      let action: { kind: Gesture; t: number; variant?: MoveVariant } | null = null;
      if (swim) r.action = null;
      const a = r.action;
      if (a && this.t >= a.start) {
        const item = a.item ?? held;
        const seconds = (m.f & INFECTED) && a.kind === 'attack'
          ? ROLE_ATTACKS[inkPlayerModel(m.inkModel)?.key ?? STARTING_INK_MODEL].interval
          : item ? ACTION_SECONDS[item]?.[a.kind] : humanAttack(look)?.interval;
        const k = seconds ? (this.t - a.start) / seconds : 1;
        if (k >= 1) r.action = null;
        else {
          held = item;
          action = { kind: a.kind, variant: a.variant, t: k };
        }
      }
      if (a && action?.kind === 'attack' && r.dying < 0 && !this.ctx.arena?.inside) {
        const role = m.f & INFECTED ? inkPlayerModel(m.inkModel ?? STARTING_INK_MODEL) : !held && stepModel && humanCombatModel(look);
        const contact = role ? contactPhase(role.key, a.variant) : 1;
        if (role && (!a.strokeReady || (!a.strokeReleased && action.t >= contact))) {
          const at = { x: r.at.x, y: r.at.y + 1.5, z: r.at.z };
          const dir = { x: -Math.sin(m.yaw) * Math.cos(m.pitch), y: Math.sin(m.pitch), z: -Math.cos(m.yaw) * Math.cos(m.pitch) };
          if (!a.strokeReady && action.t < contact) roleStroke(this.ctx, role.key, 'ready', at, dir, undefined, a.variant);
          a.strokeReady = true;
          if (action.t >= contact && !a.strokeReleased) {
            roleStroke(this.ctx, role.key, 'release', at, dir, undefined, a.variant);
            a.strokeReleased = true;
          }
        }
      }
      const sighted = (m.f & AIMING) !== 0 || this.t - r.fired < AIM_HOLD;
      const backpedal = !!stepModel && !(m.f & (INFECTED | OBSERVING | SWIMMING | FLYING | GLIDING)) &&
        backpedaling(m.yaw, m.v[0], m.v[2]);
      const walking = !backpedal && (m.f & GROUNDED) !== 0 && !(m.f & (SWIMMING | FLYING | GLIDING | DOWNED)) &&
        !rest && !action && !m.prep && !sighted;
      if (swim) {
        // Interpolated velocity already follows the turn. Keep the last stroke's
        // heading while treading water, even if the player looks around.
        if (speed > 0.12) r.walkYaw = Math.atan2(-m.v[0], -m.v[2]);
        else r.walkYaw ??= m.yaw;
      } else r.walkYaw = walking ? walkHeading(r.walkYaw ?? m.yaw, m.v[0], m.v[2], dt) : m.yaw;
      const bodyYaw = rest?.yaw ?? r.walkYaw;
      const ease = 1 - Math.exp(-EASE * dt);
      if (swim) r.aim = 0;
      else r.aim += ((sighted ? 1 : 0) - r.aim) * ease;
      const infected = !!(m.f & INFECTED);
      const morph = r.morph ??= new InkTransition(infected, infected ? m.inkKills : 0);
      morph.step(infected, dt);
      if (infected) morph.kills = m.inkKills ?? 0;
      else if (!morph.amount) morph.kills = 0;
      morph.grow(morph.kills, dt);
      const melt = humanMelt(morph.amount);
      const emergence = monsterSize(morph.amount);
      if (emergence > 0) {
        if(!this.inkFigures){this.inkFigures=new MonsterFigures(this.group,this.material);this.inkFigures.begin();}
        const model = m.inkModel && clips[m.inkModel] ? m.inkModel : STARTING_INK_MODEL;
        const form = ENEMIES[enemyIndex(model)]!;
        const inkRole = inkPlayerModel(model);
        const flourish = r.castAt !== undefined && (m.f & GROUNDED) && infected && !swim && !rest
          ? inkCastPose(this.t - r.castAt) : -1;
        const phase = action?.kind === 'attack' ? inkRole ? releasePhase(inkRole.key, action.variant, action.t) : action.t : -1;
        const contact = TUNING.combat.feel.inkAttack.slamContact;
        if (infected && phase >= contact && a && !a.inkSwing) {
          a.inkSwing = true;
          this.ctx.events.emit('ink:attack', { at: { x: r.at.x, y: r.at.y + Math.min(1.2, form.height * 0.65), z: r.at.z },
            yaw: m.yaw, color: form.eyes, size: form.key === 'giant' ? 1.35 : 1, stage: 'swing', remote: true, modelAttack: true });
        }
        this.inkFigures.draw(form,{nativeOnly:true,swimming:swim,flying:!!(m.f & (FLYING | GLIDING)),x:r.at.x,y:r.at.y,z:r.at.z,yaw:bodyYaw,rest:rest ?? undefined,walk:r.walk,stride,groundSteps:r.groundSteps,air:!(m.f&GROUNDED),
          hurt:r.hurt,aimPitch:m.pitch,aimDraw:action ? undefined : prep?.fraction,variant:action?.variant ?? prep?.variant,attack:phase >= 0 ? phase : prep ? prep.fraction * DRAW_PHASE : flourish,dying:r.dying,t:this.t,colors:[form.eyes], height:form.height, emergence, washing: !infected});
        this.head.set(r.at.x,r.at.y + form.height * emergence + 0.35,r.at.z);
        if (r.dying >= 0 || m.f & DOWNED) this.tags.remove(id);
        else this.tags.place(id, r.info.name + ' · ' + form.name, this.head, r.accent, m.aiHealth);
        if (melt >= 1) continue;
      }
      this.figures.draw(
        look,
        {
          x: m.p[0],
          y: swimPoseY(m.p[1], swim),
          z: m.p[2],
          ground: this.ctx.scenes.active.physics.ground ?? undefined,
          yaw: bodyYaw,
          pitch: m.pitch * (1 - resting),
          walk: r.walk,
          groundSteps: r.groundSteps,
          stride: resting > 0.0001 ? 0 : stride,
          groundSpeed: speed,
          backpedal,
          verticalSpeed: m.v[1],
          air: !swim && resting <= 0.0001 && (m.f & GROUNDED) === 0,
          glide: (m.f & GLIDING) !== 0,
          swim,
          flight: r.flight,
          ...(rest ? { rest } : {}),
          hurt: r.hurt,
          dying: morph.changing ? melt : r.dying,
          t: this.t,
          held: morph.changing ? null : held,
          action: morph.changing ? null : action,
          prep: action ? undefined : prep,
          aim: r.aim,
        },
        this.head,
      );
      this.head.y += 0.4;
      if (r.dying >= 0 || m.f & DOWNED) this.tags.remove(id);
      else this.tags.place(id, r.info.name, this.head, r.accent, m.aiHealth);
    }
    this.figures.end();
    this.inkFigures?.end();
  }

  dispose(): void {
    this.inkFigures?.dispose();
    this.figures.dispose();
    this.material.dispose();
    this.group.removeFromParent();
    this.tags.dispose();
  }
}
