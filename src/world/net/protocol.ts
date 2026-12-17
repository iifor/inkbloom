// The messages between a game client and the world server, as JSON over a WebSocket. Shared by
// both sides; everything a client sends is checked here before the server looks at it.
// design: docs/game-design.md section 10
import { INK_TARGETS, type InkCommand, type InkField } from '@/content/ink-pattern';
import { isPlayableInkModel } from '@/content/continent-unlocks';
import type { WildModelKey } from '@/content/wild-models';
import type { Look } from '@/content/characters';
import { WEAPONS, type WeaponKey } from '@/content/weapons';
import type { ArenaMode, ArenaState } from '../arena/match';
import type { Patch } from '../patch';
import { WORLD_COORD_LIMIT as MAX_COORD } from '../planet/surface';
import { cleanName, validLook } from '../profile';
import type { PlaceRef, SceneRef } from '../state';
import type { TravelLeg } from '../wilderness/travellers';
import type { Fix } from './fix';
import { validCity, validPatch, validScene } from './validate';

export const PROTOCOL = 27;
export const DEFAULT_PORT = 5195;
export const DEFAULT_MAX_PLAYERS = 10;
/** Motion updates per second, each way. */
export const SEND_HZ = 20;
/** Players farther apart than this do not get each other's motion. */
export const VIEW_RANGE = 300;

/** Motion flags. */
export const GROUNDED = 1;
export const GLIDING = 2;
export const SWIMMING = 4;
export const DASHING = 8;
/** Sighting down a gun: the sniper's scope, or a skill that steadies the aim. */
export const AIMING = 32;
/** Winged flight (F2), distinct from jumping and the overhead glider. */
export const FLYING = 64;
export const DOWNED = 128;
export const INFECTED = 256;
export const OBSERVING = 512;
// Infection is assigned by the host from the player's saved state.
const CLIENT_FLAGS = GROUNDED | GLIDING | SWIMMING | DASHING | AIMING | FLYING | DOWNED;

/** Low-frequency directory, independent of nearby figure streaming. */
export interface FriendLocation {
  readonly id: number;
  readonly p: Vec3 | null;
  readonly scene: SceneRef | null;
  readonly arena: boolean;
  readonly alive: boolean;
}

/** Markers and empty hands send nothing. */
export type HeldItem = WeaponKey;
export const HELD_ITEMS: readonly HeldItem[] = WEAPONS.map((w) => w.key);

/** Something another player does with what is in their hand, for their figure to act out
 * (the swing of a blade, a gun's recoil, a staff's cast). Outside the arena only: in the arena
 * the server already passes every attack on as an `act`. */
export type { MoveVariant } from '@/content/role-combat';
import type { MoveVariant } from '@/content/role-combat';
function validVariant(v: unknown): v is MoveVariant | undefined {
  return v === undefined || v === 'alternate' || v === 'follow' || v === 'heavy' || v === 'alternateHeavy';
}
export interface RolePrep { readonly fraction: number; readonly variant?: MoveVariant }
export type Gesture = 'attack' | 'skill';

export type Vec3 = readonly [number, number, number];

export interface PlayerInfo {
  readonly id: number;
  readonly name: string;
  readonly look: Look;
}

export function displayHealth({ hp, maxHp }: { hp: number; maxHp: number }): readonly [number, number] {
  const max = Math.max(1, Math.ceil(maxHp));
  return [Math.max(0, Math.min(max, Math.ceil(hp))), max];
}

export interface Motion {
  /** AI overhead display only. Never used to resolve damage or death. */
  readonly aiHealth?: readonly [hp: number, maxHp: number];
  readonly prep?: RolePrep;
  readonly inkKills?: number;
  readonly inkModel?: WildModelKey;
  /** Rest blends and anchored body heading, including the get-up transition. */
  readonly rest?: RestMotion;
  readonly p: Vec3;
  readonly v: Vec3;
  readonly yaw: number;
  readonly pitch: number;
  /** GROUNDED | GLIDING | SWIMMING | DASHING | AIMING | FLYING */
  readonly f: number;
  /** What is in hand; absent for nothing. */
  readonly h?: HeldItem;
}

export interface RestMotion {
  readonly bench?: boolean;
  readonly sitting: number;
  readonly lying: number;
  readonly groundPitch: number;
  readonly groundRoll: number;
  readonly yaw: number;
}

export function validRest(value: unknown): RestMotion | null {
  if (!value || typeof value !== 'object') return null;
  const r = value as RestMotion;
  if (
    ![r.sitting, r.lying, r.groundPitch, r.groundRoll, r.yaw].every(finite) ||
    r.sitting < 0 ||
    r.lying < 0 ||
    r.sitting + r.lying > 1.000001 ||
    Math.abs(r.groundPitch) > 0.6 ||
    Math.abs(r.groundRoll) > 0.6
  )
    return null;
  return {
    sitting: r.sitting,
    lying: r.lying,
    groundPitch: r.groundPitch,
    groundRoll: r.groundRoll,
    yaw: r.yaw % (Math.PI * 2),
    ...(r.bench === true ? { bench: true } : {}),
  };
}

export type RoomRequest = { readonly action: 'create' } | { readonly action: 'join'; readonly code: string };
export interface RoomInfo {
  readonly code: string;
  readonly count: number;
  readonly max: number;
  readonly locked: boolean;
  readonly paused?: boolean;
}
export const ROOM_CODE = /^[A-F0-9]{6}$/;

export type ClientMessage =
  | InkCommand
  | { readonly t: 'inkReceipt'; readonly serial: number; readonly amount: number; readonly absorbed: number; readonly hp: number }
  | { readonly t: 'roleCharge'; readonly active: boolean }
  | { readonly t: 'roleHit'; readonly target: number; readonly extras?: number[]; readonly variant?: MoveVariant }
  | { readonly t: 'inkTouch'; readonly target: number; readonly extras?: number[]; readonly cure: boolean; readonly variant?: MoveVariant }
  | { readonly t: 'profile'; readonly name: string; readonly look: Look }
  | { readonly t: 'traveller'; readonly trail: string }
  | { readonly t: 'listRooms'; readonly v: number; readonly password: string }
  | { readonly t: 'visit'; readonly target: number; readonly request: number }
  | {
      readonly t: 'hello';
      readonly v: number;
      /** A random id the browser keeps, so a player gets their own things back next time. */
      readonly token: string;
      readonly name: string;
      readonly look: Look;
      /** The server's password, if it has one. */
      readonly password?: string;
      readonly room?: RoomRequest;
      readonly roomPassword?: string;
    }
  /** Where the player is, 20 times a second; `town` is the town they are inside, if any. */
  | (Motion & { readonly t: 'move'; readonly scene: PlaceRef; readonly town: string | null })
  /** A patch already applied locally, for the server to judge. */
  | { readonly t: 'patch'; readonly seq: number; readonly patch: Patch }
  /** Into or out of the arena, or a vote for the next round's mode. */
  | { readonly t: 'arena'; readonly a: 'join' | 'leave' | 'vote'; readonly mode?: ArenaMode }
  /** An attack or a skill outside the arena, for the players nearby to see. A few a second
   * at most (the server drops the rest). */
  | { readonly t: 'gesture'; readonly g: Gesture; readonly variant?: MoveVariant }
  /** In the arena: an attack or a skill, from `o` along `d`, as the player saw the world at
   * world clock `at`. The server works out what it hits. */
  | {
      readonly t: 'act';
      readonly w: WeaponKey;
      readonly k: ActKind;
      readonly o: Vec3;
      readonly d: Vec3;
      readonly at: number;
    };

/** What a weapon can do: its attack and its skill. */
export type ActKind = 'shot' | 'strike' | 'slash' | 'shell' | 'bigshell' | 'field' | 'shield' | 'focus';
export const WEAPON_ACTS: Readonly<Record<WeaponKey, readonly [attack: ActKind, skill: ActKind]>> = {
  rifle: ['shot', 'shield'],
  katana: ['strike', 'slash'],
  sniper: ['shot', 'focus'],
  launcher: ['shell', 'bigshell'],
  staff: ['shot', 'field'],
};

export type ServerMessage =
  | { readonly t: 'inkWarning'; readonly from: number; readonly field: InkField }
  | { readonly t: 'inkInterrupted'; readonly from: number }
  | { readonly t: 'inkResult'; readonly model?: import('@/content/role-combat').ModelKey; readonly variant?: MoveVariant; readonly attacker: number; readonly target: number; readonly serial: number; readonly amount: number; readonly absorbed: number; readonly hp: number; readonly at: Vec3 }
  | { readonly t: 'inkBlow'; readonly human?: boolean; readonly ranged?: boolean; readonly serial: number; readonly damage: number; readonly duelMaxHp: number; readonly from: Vec3 }
  | { readonly t: 'inkStatus'; readonly kills: number | null }
  | { readonly t: 'profile'; readonly player: PlayerInfo }
  | { readonly t: 'traveller'; readonly trail: string; readonly leg: TravelLeg }
  | { readonly t: 'rooms'; readonly rooms: readonly RoomInfo[] }
  | { readonly t: 'friends'; readonly players: readonly FriendLocation[] }
  | {
      readonly t: 'visit';
      readonly request: number;
      readonly target: FriendLocation | null;
      readonly reason: string;
    }
  | {
      readonly t: 'welcome';
      readonly travellerAI?: boolean;
      readonly room?: string;
      readonly v: number;
      readonly id: number;
      readonly max: number;
      /** The shared world (serializeWorld) and this player's own things (serializeSlice). */
      readonly world: string;
      readonly you: string;
      readonly players: readonly PlayerInfo[];
    }
  /** The server will not take this player (full, a different version, or the password: then
   * `password` is set so the client can ask for it). */
  | {
      readonly t: 'refused';
      readonly reason: string;
      readonly password?: boolean;
      readonly roomPassword?: boolean;
    }
  | { readonly t: 'joined'; readonly player: PlayerInfo }
  /** Another player nearby attacked or used a skill (outside the arena). */
  | { readonly t: 'gesture'; readonly from: number; readonly g: Gesture; readonly variant?: MoveVariant }
  | { readonly t: 'left'; readonly id: number }
  /** The clock, nearby players' motion, and the towns this client runs the tide for. */
  | {
      readonly t: 'snap';
      readonly clock: number;
      readonly players: readonly (Motion & { readonly id: number })[];
      readonly keeps: readonly string[];
    }
  /** Another player's patch, already judged: apply its effect on the shared world, then the
   * values the server ended with. */
  | { readonly t: 'applied'; readonly from: number; readonly patch: Patch; readonly fix: Fix | null }
  /** One of this client's patches went through: the values the shared world ended with, and
   * this player's own things as the server has them. */
  | { readonly t: 'ok'; readonly seq: number; readonly fix: Fix | null; readonly you: string }
  /** One of this client's patches failed on the server: here is their true slice. */
  | {
      readonly t: 'rejected';
      readonly seq: number;
      readonly kind: Patch['kind'];
      readonly reason: string;
      readonly you: string;
      /** The true state of what it touched, to undo the early local change. */
      readonly fix: Fix | null;
    }
  /** The arena as it stands (to everyone: the menu shows it). */
  | { readonly t: 'arena'; readonly state: ArenaState }
  /** In the arena (to those in it): someone's attack, to draw; a hit; someone down; someone
   * getting up at `p` (the one getting up moves there). */
  | {
      readonly t: 'act';
      readonly from: number;
      readonly w: WeaponKey;
      readonly k: ActKind;
      readonly o: Vec3;
      readonly d: Vec3;
    }
  | {
      readonly t: 'hit';
      readonly from: number;
      readonly to: number;
      readonly amount: number;
      readonly head: boolean;
      readonly hp: number;
    }
  | { readonly t: 'down'; readonly who: number; readonly by: number; readonly w: string }
  | { readonly t: 'spawn'; readonly who: number; readonly p: Vec3; readonly yaw: number };

/** Patches that change the shared world, so other players need them. The rest only touch the
 * sender's own things. */
export const SHARED_KINDS: ReadonlySet<Patch['kind']> = new Set([
  'startCounterattack',
  'finishCounterattack',
  'occupyWild',
  'defeat',
  'defeatAltarGuard',
  'restoreAltar',
  'hunt',
  'cleanse',
  'infectNpc',
  'defeatInfected',
  'replenishNpc',
  'defeatNpc',
  'residentArrived',
  'overrun',
  'captureVillage',
  'rescueInvader',
  'defeatReborn',
]);

const finite = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v);
/** Positions and speeds beyond these are not anywhere a player can be. */
const MAX_SPEED = 500;
function vec3(v: unknown, limit: number): Vec3 | null {
  if (!Array.isArray(v) || v.length !== 3 || !v.every((x) => finite(x) && Math.abs(x) <= limit)) return null;
  const [x, y, z] = v as number[];
  return [x!, y!, z!];
}

/** A message from a client, checked; null when it is not one. Patches are rebuilt from their
 * known fields (validPatch); applyPatch then judges what they ask for. */
export function parseClientMessage(text: string): ClientMessage | null {
  if (text.length > 16_000) return null;
  let m: Record<string, unknown>;
  try {
    m = JSON.parse(text) as Record<string, unknown>;
  } catch {
    return null;
  }
  if (!m || typeof m !== 'object') return null;
  switch (m.t) {
    case 'profile': {
      const look = validLook(m.look);
      return look ? { t: 'profile', name: cleanName(m.name), look } : null;
    }
    case 'traveller':
      return typeof m.trail === 'string' && /^[a-z0-9_:-]{1,80}$/.test(m.trail)
        ? { t: 'traveller', trail: m.trail }
        : null;
    case 'listRooms':
      return finite(m.v) && typeof m.password === 'string' && m.password.length <= 128
        ? { t: 'listRooms', v: m.v, password: m.password }
        : null;
    case 'visit':
      return Number.isSafeInteger(m.target) &&
        Number(m.target) > 0 &&
        Number.isSafeInteger(m.request) &&
        Number(m.request) > 0
        ? { t: 'visit', target: Number(m.target), request: Number(m.request) }
        : null;
    case 'hello': {
      const look = validLook(m.look);
      if (!finite(m.v) || typeof m.token !== 'string' || !/^[\w-]{8,64}$/.test(m.token) || !look) return null;
      const password = typeof m.password === 'string' ? m.password.slice(0, 128) : '';
      if (m.room !== undefined) {
        const room = m.room as Partial<{ action: string; code: string }> | null;
        if (
          !room ||
          (room.action !== 'create' &&
            !(room.action === 'join' && typeof room.code === 'string' && ROOM_CODE.test(room.code)))
        )
          return null;
        if (
          m.roomPassword !== undefined &&
          (typeof m.roomPassword !== 'string' || m.roomPassword.length > 128)
        )
          return null;
        return {
          t: 'hello',
          v: m.v,
          token: m.token,
          name: cleanName(m.name),
          look,
          password,
          room: room.action === 'create' ? { action: 'create' } : { action: 'join', code: room.code! },
          roomPassword: m.roomPassword,
        };
      }
      return { t: 'hello', v: m.v, token: m.token, name: cleanName(m.name), look, password };
    }
    case 'move': {
      const p = vec3(m.p, MAX_COORD);
      const v = vec3(m.v, MAX_SPEED);
      const s: PlaceRef | null =
        (m.scene as { kind?: unknown } | null)?.kind === 'arena' ? { kind: 'arena' } : validScene(m.scene);
      if (!p || !v || !s || !finite(m.yaw) || !finite(m.pitch) || !finite(m.f)) return null;
      // empty hands, or something that can be held: anything else is not a move
      const h = m.h === undefined || m.h === null ? undefined : HELD_ITEMS.find((x) => x === m.h);
      if (h === undefined && m.h !== undefined && m.h !== null) return null;
      const town = validCity(m.town) ? m.town : null;
      const pitch = Math.max(-1.6, Math.min(1.6, m.pitch));
      const rest = m.rest === undefined ? null : validRest(m.rest);
      if (m.rest !== undefined && !rest) return null;
      const prep = m.prep as Partial<RolePrep> | undefined;
      if (prep !== undefined && (!prep || !finite(prep.fraction) || prep.fraction < 0 || prep.fraction > 1 || !validVariant(prep.variant))) return null;
      const health = m.aiHealth;
      if (health !== undefined && (!Array.isArray(health) || health.length !== 2 ||
        !Number.isSafeInteger(health[0]) || !Number.isSafeInteger(health[1]) ||
        health[0] < 0 || health[1] < 1 || health[0] > health[1] || health[1] > 1_000_000)) return null;
      const move = {
        ...(health ? { aiHealth: [health[0], health[1]] as const } : {}),
        ...(prep ? { prep: { fraction: prep.fraction!, variant: prep.variant } } : {}),
        t: 'move',
        p,
        v,
        yaw: m.yaw % (Math.PI * 2),
        pitch,
        f: m.f & CLIENT_FLAGS,
        ...(isPlayableInkModel(m.inkModel) ? { inkModel: m.inkModel } : {}),
        scene: s,
        town,
        ...(rest && !(m.f & (FLYING | GLIDING | SWIMMING | DOWNED)) ? { rest } : {}),
      } as const;
      return h ? { ...move, h } : move;
    }
    case 'inkPlace': {
      const at = vec3(m.at, MAX_COORD);
      return at && { t: 'inkPlace', at };
    }
    case 'inkCast': return { t: 'inkCast' };
    case 'inkCancel': return { t: 'inkCancel' };
    case 'inkPulse':
      return Array.isArray(m.targets) && m.targets.length <= INK_TARGETS &&
        m.targets.every(id => Number.isSafeInteger(id) && id > 0) && new Set(m.targets).size === m.targets.length
        ? { t: 'inkPulse', targets: m.targets } : null;
    case 'roleCharge': return typeof m.active === 'boolean' ? { t: 'roleCharge', active: m.active } : null;
    case 'roleHit':
    case 'inkTouch': {
      if (typeof m.target !== 'number' || !Number.isSafeInteger(m.target) || m.target <= 0 || !validVariant(m.variant) ||
          (m.extras !== undefined && (!Array.isArray(m.extras) || m.extras.length > 4 ||
            !m.extras.every(id => Number.isSafeInteger(id) && id > 0)))) return null;
      const hit = { target: m.target, ...(m.extras && { extras: m.extras }), ...(m.variant && { variant: m.variant }) };
      if (m.t === 'roleHit') return { t: 'roleHit', ...hit };
      return typeof m.cure === 'boolean' ? { t: 'inkTouch', ...hit, cure: m.cure } : null;
    }
    case 'inkReceipt':
      return Number.isSafeInteger(m.serial) && (m.serial as number) > 0 &&
        [m.amount, m.absorbed, m.hp].every(v => typeof v === 'number' && Number.isFinite(v) && v >= 0) && (m.hp as number) <= 1
        ? { t: 'inkReceipt', serial: m.serial as number, amount: m.amount as number, absorbed: m.absorbed as number, hp: m.hp as number } : null;
    case 'gesture':
      if (!validVariant(m.variant)) return null;
      return m.g === 'attack' || m.g === 'skill' ? { t: 'gesture', g: m.g, ...(m.variant && { variant: m.variant }) } : null;
    case 'patch': {
      const patch = validPatch(m.patch);
      return finite(m.seq) && patch ? { t: 'patch', seq: m.seq, patch } : null;
    }
    case 'arena': {
      if (m.a !== 'join' && m.a !== 'leave' && m.a !== 'vote') return null;
      if (m.a !== 'vote') return { t: 'arena', a: m.a };
      return m.mode === 'ffa' || m.mode === 'teams' ? { t: 'arena', a: 'vote', mode: m.mode } : null;
    }
    case 'act': {
      const w = WEAPONS.find((x) => x.key === m.w)?.key;
      const o = vec3(m.o, MAX_COORD);
      const d = vec3(m.d, 2);
      if (!w || !o || !d || !finite(m.at) || !WEAPON_ACTS[w].includes(m.k as ActKind)) return null;
      // a direction, made exactly one long
      const len = Math.hypot(d[0], d[1], d[2]);
      if (len < 0.5) return null;
      const unit: Vec3 = [d[0] / len, d[1] / len, d[2] / len];
      return { t: 'act', w, k: m.k as ActKind, o, d: unit, at: m.at };
    }
    default:
      return null;
  }
}

/** A message from the server. The client trusts the server, so this only parses. */
export function parseServerMessage(text: string): ServerMessage | null {
  try {
    const m = JSON.parse(text) as ServerMessage;
    return m && typeof m === 'object' && typeof m.t === 'string' ? m : null;
  } catch {
    return null;
  }
}

export function validFriendLocation(value: unknown): value is FriendLocation {
  if (!value || typeof value !== 'object') return false;
  const m = value as FriendLocation;
  return (
    Number.isSafeInteger(m.id) &&
    m.id > 0 &&
    (m.p === null || vec3(m.p, MAX_COORD) !== null) &&
    (m.scene === null || validScene(m.scene) !== null) &&
    typeof m.arena === 'boolean' &&
    typeof m.alive === 'boolean'
  );
}
