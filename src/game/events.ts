// Session-scoped event bus. Systems publish facts here instead of importing each other.
// Add an event by adding a key to GameEvents; TypeScript then checks every emit and listener.
import type { Patch } from '@/world/patch';
import type { SceneRef } from '@/world/state';

export interface GameEvents {
  'interaction:activated': { readonly key: 'interact' | 'secondary' | 'talk' };
  'traveller:reply': { readonly words: string };
  'role:arc': { from: Point3; to: Point3 };
  'role:stroke': { variant?: import('@/content/role-combat').MoveVariant; model: import('@/content/role-combat').ModelKey; stage: 'ready' | 'charged' | 'release' | 'impact'; at: Point3; local?: boolean; muzzle?: Point3; missedField?: boolean; direction: Point3; end: Point3 };
  'monster:trail': { from: Point3; to: Point3; width: number; tint: number };
  'player:attack': { readonly seconds: number; readonly role?: boolean; readonly variant?: import('@/content/role-combat').MoveVariant };
  'ink:attack': { readonly at: Point3; readonly yaw: number; readonly color: number; readonly size: number; readonly stage: 'windup' | 'swing'; readonly remote?: boolean; readonly variant?: import('@/content/role-combat').MoveVariant; readonly modelAttack?: boolean };
  /** Confirmed local NPC damage, never inferred from sending a multiplayer attack request. */
  'ink:impact': { readonly at: Point3; readonly result: 'hit' | 'blocked' | 'down'; readonly remote?: boolean };
  'npc:skill': { readonly at: Point3; readonly kind: 'arrow' | 'magic' | 'heal' | 'block' | 'impact' | 'food' | 'armour' };
  'npc:strike': { readonly origin: Point3; readonly target: Point3; readonly stage: 'ready' | 'release' | 'impact'; readonly job: import('@/content/npc-jobs').NpcJobKey; readonly model?: import('@/content/role-combat').ModelKey };
  'monster:stroke': { at: Point3; forward: Point3; model?: string; kind: 'melee' | 'lunge' | 'spit'; stage: 'ready' | 'release' | 'impact'; size: number; tint: number };
  'villager:healed': { readonly id: number; readonly anchor: Point3; readonly hp: number };
  'npc:alarm': { readonly at: Point3; readonly voice: number; readonly radius: number; readonly stage: 'attack' | 'repeat' | 'altar' };
  'player:cheer': { readonly village: string };
  'travel:charge': { readonly from: string; readonly progress: number };
  'travel:picker': { readonly from?: string; readonly atGate?: boolean };
  'faction:altar': { readonly city: string };
  /** A change to the save. `remote`: another player's (or the server's correction), in a
   * server world: the world shows it, but it is not this player's doing (no sound, splash or
   * playtest entry of their own). */
  'patch:applied': { readonly patch: Patch; readonly remote?: boolean };
  'patch:rejected': { readonly patch: Patch; readonly reason: string };
  'scene:entered': { readonly ref: SceneRef; readonly name: string };
  'city:completed': { readonly city: string; readonly name: string };
  /** Damage the player actually took (after armour), what a shield absorbed, and where from. */
  'player:hurt': {
    readonly amount: number;
    readonly absorbed: number;
    readonly from: Point3 | null;
    /** A blow up close (it shoves and slows), rather than a shot from range. */
    readonly melee: boolean;
    readonly fall?: boolean;
  };
  'growth:level': { readonly level: number };
  'growth:points': { readonly gained: number; readonly total: number };
  'weapon:unlocked': { readonly key: string };
  // ---- feedback: sound and effects listen to these; gameplay never depends on them
  'weapon:fired': { readonly key: string };
  'weapon:skill': { readonly key: string };
  'weapon:reload': { readonly key: string };
  /** The trigger was pulled with nothing to fire (still reloading). */
  'weapon:dry': { readonly key: string };
  /** Something new taken in hand: a tool's id ('brush', 'marker', 'weapons'), or a weapon's
   * key when switching weapons. */
  equip: { readonly key: string };
  blast: { readonly at: Point3; readonly radius: number };
  'villager:hit': { readonly id: number; readonly anchor: Point3; readonly amount: number; readonly hp: number };
  'monster:hit': {
    readonly at: Point3;
    readonly id: number;
    readonly amount: number;
    /** Health left, 0..1. */
    readonly hp: number;
    /** The monster's live position (read it each frame to follow it) and its height. */
    readonly anchor: Point3;
    readonly height: number;
  };
  'monster:died': {
    readonly at: Point3;
    readonly id: number;
    readonly amount: number;
    /** The colours it had stolen, set free as it melts. */
    readonly colors: readonly number[];
  };
  /** A hit broke a monster's wind-up (破招): its attack is cancelled and it reels. */
  'monster:interrupted': { readonly at: Point3; readonly id: number };
  'monster:spit': { readonly at: Point3 };
  'monster:bite': { readonly at: Point3 };
  /** A fleck of paint off the brush while it works on a surface (effects only). */
  'paint:dab': { readonly at: Point3; readonly color: number };
  /** A surface the brush just coloured (bloom of its colour). */
  'paint:bloom': { readonly at: Point3; readonly color: number };
  /** A surface the ink took (tide or erosion). */
  'paint:drained': { readonly at: Point3 };
  'brush:stroke': { readonly stroking: boolean };
  'tide:warning': { readonly at: Point3 };
  'tide:start': { readonly at: Point3 };
  'tide:end': { readonly held: boolean };
  /** A drop of ink falling off the tide curtain (effects only). */
  'tide:drip': { readonly at: Point3 };
  'player:step': { readonly side: number };
  'player:jump': { readonly air: boolean };
  'player:land': { readonly impact: number; readonly water?: boolean };
  /** A swimming stroke kicked: the hands shot forward through the water (where they broke it). */
  'player:stroke': { readonly hands: readonly Point3[]; readonly power: number };
  'boat:oar-entry': { readonly at: Point3; readonly power: number };
  'player:died': { readonly lostInk: number };
  /** In the arena, the server says another player was hit (by anyone): `hp` is what they have
   * left, 0..1; `anchor` follows them each frame. */
  'rival:hit': {
    readonly overheadHealth?: boolean;
    readonly at: Point3;
    readonly id: number;
    readonly amount: number;
    readonly hp: number;
    readonly head: boolean;
    readonly anchor: Point3;
  };
  'rival:down': { readonly at: Point3; readonly id: number };
  /** The arena changed: who is in, the round, the score (HUD and menu redraw). */
  'arena:changed': Record<string, never>;
  /** The player's attack hit something. `heavy`: a blade or a shell's direct hit (hitstop). */
  'shot:hit': { readonly killed: boolean; readonly heavy: boolean };
  /** A bullet's streak reached the wall or ground it hit (a little after the instant hit). */
  'shot:impact': { readonly at: Point3 };
  /** Lightning struck `distance` metres from where the weather is read (the player, or a
   * city's entrance outside). Thunder follows at the speed of sound. */
  'weather:bolt': { readonly at: Point3; readonly distance: number };
  /** A short message. With `once`, it is a lesson: shown the first time(s) only (see
   * shell/hints.ts), never again once the player has seen it. */
  toast: { readonly text: string; readonly seconds?: number; readonly once?: string };
  /** A place name shown as a fading title card (entering a city, arriving by travel). */
  title: { readonly text: string; readonly sub?: string };
}

export interface Point3 {
  readonly x: number;
  readonly y: number;
  readonly z: number;
}

type Listener<T> = (payload: T) => void;

export class EventBus<E extends object> {
  private readonly listeners = new Map<keyof E, Set<Listener<never>>>();

  on<K extends keyof E>(type: K, fn: Listener<E[K]>): () => void {
    let set = this.listeners.get(type);
    if (!set) this.listeners.set(type, (set = new Set()));
    set.add(fn as Listener<never>);
    return () => set.delete(fn as Listener<never>);
  }

  emit<K extends keyof E>(type: K, payload: E[K]): void {
    for (const fn of this.listeners.get(type) ?? []) (fn as Listener<E[K]>)(payload);
  }

  clear(): void {
    this.listeners.clear();
  }
}
