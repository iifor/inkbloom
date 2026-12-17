// The contracts every part of the game is written against. Read this file first.
import type * as THREE from 'three';
import type { GeometryData } from '@/engine/render/geometry-builder';
import type { InkRenderer } from '@/engine/render/renderer';
import type { Input } from '@/engine/input/input';
import type { Body, ColliderData, PhysicsWorld, Vec3Like } from '@/engine/physics/world';
import type { CityLayout } from '@/world/city/layout';
import type { Outing, OutingRequest } from '@/world/city/resident-routine';
import type { WeaponKey } from '@/content/weapons';
import type { ArenaMode, ArenaState, Team } from '@/world/arena/match';
import type { ActKind, PlayerInfo, RestMotion } from '@/world/net/protocol';
import type { Patch, PatchResult } from '@/world/patch';
import type { PlaceRef, SceneRef, WorldState } from '@/world/state';
import type { Entrance, Wilderness } from '@/world/wilderness/generator';
import type { EventBus, GameEvents } from './events';
import type { Visitor } from '@/world/npc-attention';
import type { FactionPeer } from '@/world/faction-hint';

/** A per-frame unit of behaviour. Systems run in the order a mode lists them. */
export interface System {
  /** Pure display work that may be skipped while no one watches this client. */
  readonly presentationOnly?: boolean;
  readonly id: string;
  update?(dt: number): void;
  /** Optional render-time interpolation between the previous and current fixed simulation step (alpha in 0..1). */
  interpolate?(alpha: number): void;
  dispose?(): void;
}

/** A place the player can be: the wilderness, a city, or an instance (the arena). */
export interface GameScene {
  readonly ref: PlaceRef;
  readonly name: string;
  readonly root: THREE.Group;
  readonly physics: PhysicsWorld;
  /** Deciduous canopy above a ground contact, if this scene has one. */
  leafCoverAt?(x: number, z: number): number;
  /** Where to put the player when entering without a saved position. */
  spawn(): { readonly pos: THREE.Vector3; readonly yaw: number };
  update(dt: number): void;
  /** Called each time the scene becomes active (set shared shader state here). */
  activate?(): void;
  /** Called when the scene stops being active. Scenes may stay cached. */
  deactivate?(): void;
  dispose(): void;
}

export interface InteractionAction {
  label(): string | null;
  activate(): void;
  readonly holdSeconds?: number;
  canHold?(): boolean;
  onHold?(progress: number): void;
}

export interface Interactable extends InteractionAction {
  readonly observationName?: string;
  readonly availableToObserver?: boolean;
  readonly requiresHuman?: boolean;
  /** Controls the HUD hint independently of whether the action can be used. */
  showPrompt?(label: string): boolean;
  readonly scene: string;
  readonly pos: THREE.Vector3;
  readonly radius: number;
  /** The prompt; null leaves the thing out (nothing to do here right now). */
  label(): string | null;
  activate(): void;
  /** Optional second action on F, shown under the main prompt (null hides it). */
  alt?: InteractionAction;
  /** Ask the focused NPC about their travels (T). */
  talk?: InteractionAction;
}

export interface PlayerApi {
  readonly currentLook?: import('@/content/characters').Look;
  /** A piloted boat advances the hull and carries the player each simulation step. */
  pilotBoat?: (dt: number) => { yaw: number; roll: number; standing?: boolean };
  rowing?: import('@/systems/figures/rowing').RowingStroke;
  readonly eye: THREE.Vector3;
  readonly forward: THREE.Vector3;
  readonly position: THREE.Vector3;
  readonly walkYaw: number;
  readonly groundSteps?: import('@/systems/figures/attack-footwork').GroundSteps;
  yaw: number;
  pitch: number;
  flying: boolean;
  readonly gliding: boolean;
  /** Airborne fall or its brief landing recovery, with both hands free. */
  readonly falling: boolean;
  readonly waterMode: 'dry' | 'wading' | 'swimming';
  readonly resting: 'sitting' | 'lying' | null;
  /** Still rising out of a resting pose; hands come back when the view settles. */
  readonly gettingUp?: boolean;
  readonly restMotion?: RestMotion;
  /** Push the player along a direction for a moment (dodges, dash attacks). */
  dash(dir: THREE.Vector3, distance: number, seconds: number): void;
  readonly dashing: boolean;
  /** Standing on something (for footsteps). */
  readonly grounded: boolean;
  /** Horizontal speed, metres per second. */
  readonly speed: number;
  /** Shake the camera briefly (0..1). */
  shake(amount: number): void;
  /** Tip the view up by `radians`, easing back (presentation; the aim itself is unchanged). */
  punch(radians: number): void;
  /** Shove the body along a direction, metres per second. */
  knock(dir: THREE.Vector3, speed: number): void;
  /** Move at `factor` of normal speed for `seconds`. */
  slow(factor: number, seconds: number): void;
  teleport(pos: THREE.Vector3, yaw?: number, onGround?: boolean): void;
}

export interface SceneApi {
  /** The wilderness, or the town the player is standing in. Towns stand in the wilderness:
   * walking through a town's wall switches this, with nothing to load in between. */
  readonly active: GameScene;
  /** Put the player in the wilderness: at `at`, or just outside the main gate of the town
   * they are in. */
  enterWild(at?: { pos: THREE.Vector3; yaw: number }): void;
  /** Where to come back after being knocked out at `near`: the main street inside a town; in
   * the wilderness, the nearest restored town's main street or the world spawn. */
  respawnPoint(near: THREE.Vector3): { pos: THREE.Vector3; yaw: number };
  /** Fade to an unlocked altar or ink mark. Gameplay invokes this after a held interaction. */
  travelTo(id: string): void;
  /** Resolve again during the fade so offline/arena/death cancels a friend visit. */
  travelNear(target: () => { pos: THREE.Vector3; name: string } | null): boolean;
  /** The action at a travel stop (on `key`, F unless given): go to the next stop on the ring. */
  travelAction(from: string, key?: 'E' | 'F'): InteractionAction;
  /** Go to a town's main street. */
  enterCity(entrance: Entrance): void;
  /** Put the player in an instance: a scene with coordinates, ground and sky of its own. The
   * open world is hidden and stands still until leaveInstance. Going in again (getting up after
   * a fall) only moves the player. */
  enterInstance(scene: GameScene, at: { pos: THREE.Vector3; yaw: number }): void;
  /** Back to the open world: at `at`, or where a fresh arrival would stand. */
  leaveInstance(at?: { pos: THREE.Vector3; yaw: number }): void;
}

/** One addBox call to replay into a city's physics world. */
export interface CityCollider {
  readonly group: string;
  readonly min: Vec3Like;
  readonly max: Vec3Like;
  readonly data: ColliderData;
  readonly yaw: number;
}

/** A city's geometry and colliders, built ahead of time (off the main thread). */
export interface BuiltCity {
  /** Near base and far shell. Trees and detailed houses are installed by CityScene. */
  readonly tiles: readonly { readonly full: GeometryData; readonly far: GeometryData; readonly paving: Float32Array }[];
  /** Decoded as the scene's budgeted build consumes them, rather than all at reception. */
  readonly boxes: Iterable<CityCollider>;
}

export interface CityApi {
  /** Render nearby roofs during high flight, independently of playable city scenes. */
  updateAerial?(highFlight: boolean): void;
  layout(entrance: Entrance): CityLayout;
  /** Start working out a city in the background (layout, geometry, colliders) so entering it
   * does not stall. Cheap to call again. */
  prefetch(entrance: Entrance): void;
  /** The city's name if its layout is ready; otherwise null (and it is prefetched). */
  nameOf(entrance: Entrance): string | null;
  /** Whether the city's prebuilt geometry and colliders are waiting to be taken. */
  ready(id: string): boolean;
  /** Whether a worker is still preparing this city; normal streaming can wait for it. */
  isPending(id: string): boolean;
  /** The city's prebuilt geometry and colliders, if ready; each is handed out once. */
  takeBuilt(id: string): BuiltCity | undefined;
  /** Undefined when busy or unsupported. An empty reply means the caller must plan locally. */
  planOutings?(id: string, requests: OutingRequest[]): Promise<Outing[]> | undefined;
  /** Layout by id, if it has been generated this session. */
  byId(id: string): CityLayout | undefined;
  entranceOf(id: string): Entrance | undefined;
  /** Village control in saved state: 1 for Minglan, 0 for Xuanmo. */
  progress(id: string): number;
}

export interface InteractionApi {
  /** Progress for presentation only. A cancelled hold returns immediately to zero. */
  readonly holdProgress?: number;
  readonly holdKey?: 'interact' | 'secondary' | 'talk';
  /** A targeted input must still match when the simulation consumes the key. */
  guardNext?(target: Interactable): () => void;
  readonly registered?: Iterable<Interactable>;
  add(item: Interactable): () => void;
  readonly focused: Interactable | null;
}

/** One thing that was hit, and a way to hurt it (returns whether it died). */
/** How a hit lands beyond its damage. */
export interface HitOptions {
  /** Extra targets around an impact, one multiplier per visible target, nearest first. */
  readonly field?: { readonly radius: number; readonly factors: readonly number[] };
  /** Receives the target's actual contact position after damage is applied. */
  readonly onContact?: (at: import('@/game/events').Point3) => void;
  /** NPC self-defence must not award the observing player personal kill rewards. */
  readonly byNpc?: boolean;
  /** Shove away from the attacker, metres per second (0 for none). */
  readonly knock?: number;
  /** A heavy blow (a blade, a shell's direct hit): the target holds still for a moment. */
  readonly heavy?: boolean;
}

export interface TargetHit {
  /** Local monster id shared across ray and area queries. Arena proxies have no id. */
  readonly targetId?: number;
  /** Point on the body axis to check for cover in a sphere query. */
  readonly fieldPoint?: Vec3Like;
  readonly dist: number;
  damage(amount: number, from: THREE.Vector3, opts?: HitOptions): boolean;
}

/** Something the player can hit (a group of monsters registers one). */
export interface TargetSource {
  /** Nearest hit along a ray. */
  raycast(origin: THREE.Vector3, dir: THREE.Vector3, max: number): TargetHit | null;
  /** Everything within `range` and `halfAngle` of a direction (a melee swing). */
  inArc(origin: THREE.Vector3, dir: THREE.Vector3, range: number, halfAngle: number): TargetHit[];
  /** Everything within `radius` of a point (an explosion), nearest first. */
  inSphere(point: THREE.Vector3, radius: number): TargetHit[];
}

export interface ShotResult {
  readonly point: THREE.Vector3;
  /** A target (not the world) was hit. */
  readonly hitTarget: boolean;
  /** The shot stopped on the world (a wall or the ground) rather than flying out of range. */
  readonly hitWorld: boolean;
  readonly killed: boolean;
}

export interface CombatApi {
  readonly hp: number;
  readonly maxHp: number;
  readonly infected?: boolean;
  readonly alive: boolean;
  /** `melee`: a blow that shoves the player back and slows them for a moment. */
  damagePlayer(
    amount: number,
    from?: THREE.Vector3,
    opts?: { readonly melee?: boolean; readonly fall?: boolean; readonly inkMonster?: boolean; readonly inkBlow?: number; readonly duelMaxHp?: number },
  ): number;
  addTargets(source: TargetSource): () => void;
  /** Distance to the first target or surface on the player's sight line. */
  aimDistance(origin: THREE.Vector3, dir: THREE.Vector3, range: number, includePeers?: boolean): number;
  /** A hitscan shot: hits the nearest target unless a wall is closer. */
  shoot(origin: THREE.Vector3, dir: THREE.Vector3, range: number, damage: number, feel?: HitOptions): ShotResult;
  /** A melee swing; returns how many targets were hit. */
  strike(origin: THREE.Vector3, dir: THREE.Vector3, range: number, halfAngle: number, damage: number, feel?: HitOptions): number;
  /** An explosion with linear falloff to the edge; returns how many targets were hit. A
   * shell passes `knock` to shove what it hits; a lingering field does not. */
  blast(point: THREE.Vector3, radius: number, damage: number, knock?: number): number;
  /** Whether any target is within `radius` of a point (shells burst on contact). */
  probe(point: THREE.Vector3, radius: number): boolean;
  /** Absorbs damage before health for a while. */
  shield(amount: number, seconds: number): void;
  readonly shieldLeft: number;
  /** In the arena the server keeps this player's health: no regeneration, no death patch, no
   * respawn of its own. `hit`, `fall` and `rise` apply what the server says. */
  serverHealth(on: boolean): void;
  hit(amount: number, hp: number, from: THREE.Vector3 | null): void;
  fall(): void;
  rise(pos: THREE.Vector3, yaw: number): void;
}

export interface GameContext {
  readonly dungeons?: import('@/systems/dungeon/dungeons').Dungeons;
  readonly renderer: InkRenderer;
  readonly input: Input;
  readonly events: EventBus<GameEvents>;
  readonly state: WorldState;
  readonly wilderness: Wilderness;
  readonly player: PlayerApi;
  readonly scenes: SceneApi;
  readonly cities: CityApi;
  readonly interactions: InteractionApi;
  readonly combat: CombatApi;
  /** The single entry point for changing saved world state. */
  apply(patch: Patch): PatchResult;
  /** Set in a server world (multiplayer); absent when playing alone. */
  readonly net?: NetApi;
  /** The arena (PvP); there is one only in a server world. */
  readonly arena?: ArenaApi;
}

/** This player's view of the arena. */
export interface ArenaApi {
  /** Whether this player is in the arena (fighting, or waiting for a round). */
  readonly inside: boolean;
  /** Waiting for the server to remove this player from the arena. */
  readonly leaving: boolean;
  /** How it stands, as the server last said (null until anyone has been in). */
  readonly state: ArenaState | null;
  /** This player's id on the server. */
  readonly me: number;
  /** -1 in a free-for-all or when not in the arena. */
  teamOf(id: number): Team;
  /** What a village's arena gate offers here and now; null while it offers nothing. */
  gatePrompt(): string | null;
  join(): void;
  leave(): void;
  vote(mode: ArenaMode): void;
  /** This player attacked or used a skill: the server decides what it hit. */
  act(w: WeaponKey, k: ActKind, o: THREE.Vector3, d: THREE.Vector3): void;
}

/** This client's part in a server world. */
export interface NetApi {
  /** Rendered, living peers only; AI perception still applies view and occlusion checks. */
  visiblePeers?(): readonly { id: number; name: string; x: number; y: number; z: number; ink: boolean }[];
  peerAimDistance?(range: number): number | undefined;
  weaponMobilityBlocked?(distance: number): boolean;
  hitInkRole?(range: number, ranged: boolean, variant?: import('@/content/role-combat').MoveVariant): boolean;
  roleCharge?(active: boolean): void;
  touchInkPeer(cure: boolean, range: number, variant?: import('@/content/role-combat').MoveVariant): boolean;
  avoidPlayers(body: Body, dt: number): void;
  readonly me?: number;
  /** Visible, living peers who can attract nearby NPCs' attention. */
  npcVisitors?(out: Visitor[]): void;
  /** Living non-observing peers' factions and positions, for proximity-based faction hints. */
  peerFactions?(): readonly FactionPeer[];
  /** Fail closed if peer positions are unavailable; includes flying and ink-form players. */
  spawnAreaClear?(x: number, z: number, radius: number): boolean;
  requestTravellerPlan(trail: string): void;
  readonly friends: readonly FriendStatus[];
  readonly friendGuide: string;
  trackFriend(id: number): void;
  visitFriend(id: number): boolean;
  /** Whether this client is the current town keeper. */
  keeps(town: string): boolean;
  /** Everyone else in the world. */
  readonly players: readonly PlayerInfo[];
  /** Most players the server takes. */
  readonly max: number;
  /** Why the connection went down, once it has; null while connected. */
  readonly down: string | null;
  sendPatch(patch: Patch): void;
  leave(): void;
}

export interface FriendStatus {
  readonly id: number;
  readonly name: string;
  readonly detail: string;
  readonly tracking: boolean;
  readonly canTrack: boolean;
  readonly canVisit: boolean;
  readonly reason: string;
}

/** What saves and shared changes call where a player is. An instance is nowhere in the open world;
 * nothing in it changes that world, so anything still asking is answered as the wilderness. */
export const worldRef = (ref: PlaceRef): SceneRef => (ref.kind === 'arena' ? { kind: 'wild' } : ref);

export const sceneKey = (ref: PlaceRef): string => (ref.kind === 'city' ? `city:${ref.id}` : ref.kind);
