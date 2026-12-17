// The wilderness and the towns that stand in it. Towns near the player are worked out ahead of
// time (in the city worker), stood up as they come within sight and taken down once far behind;
// a town's state lives in the save, not the scene. Walking through a town's wall makes it the
// active scene, and walking out makes the wilderness active again: nothing is loaded and the
// player is never moved.
//
// An instance (the arena) is the exception: a scene apart, with coordinates of its own. While
// the player is in one the open world is hidden and not updated, and nothing streams.
import * as THREE from 'three';
import type { PhysicsWorld } from '@/engine/physics/world';
import type { GameContext, GameScene, InteractionAction, SceneApi, System } from '@/game/types';
import type { PlayerSave } from '@/world/state';
import { type Entrance, townDistance } from '@/world/wilderness/generator';
import { continentGateById, continentGatesOf, isGrandHubCity } from '@/world/planet/continent-gates';
import { townSubtitle, wildernessPlaceAt } from '@/world/wilderness/place-names';
import { type CityLayout, groundAt } from '@/world/city/layout';
import { travelStopsAfter } from '@/world/travel';
import { travelAltar } from '@/world/city/travel-altar';
import { TravelVeil } from './travel-veil';
import { friendLanding } from '@/world/friend-landing';
import { planetWaypoints, waypointVisited } from '@/world/planet/waypoints';
import type { SurfacePoint } from '@/world/planet/surface';
import { TUNING } from '@/content/tuning';
import { cityApproachClearance } from '@/world/city/approach-clearance';
import { groundedArrival } from '@/world/player-arrival';
import type { CityScene } from '../city/city-scene';
import type { WildScene } from '../wilderness/wild-scene';

/** Builds a town; the mode passes this in so scenes never import the city system. */
export type CityFactory = (entrance: Entrance, layout: CityLayout, physics: PhysicsWorld) => CityScene;

export interface TravelDestination {
  readonly id: string;
  readonly name: string;
  readonly continent: string;
  readonly kind: 'gate' | 'altar' | 'ink' | 'mark' | 'waypoint';
  readonly distance: number;
  readonly here: boolean;
  /** Non-empty when this destination cannot be reached from the player's current spot. */
  readonly lockedReason?: string;
}

/** Metres from a town's wall at which it is worked out in the background. */
const PREFETCH = 420;
/** ...stood up once its work is ready... */
const SHOW = 300;
/** ...or stood up at once, ready or not, because the player is about to see it close up. */
const SHOW_NOW = 120;
/** ...and taken down again. */
const HIDE = 480;
/** Milliseconds a frame spends putting a town together that has just come into view. */
const BUILD_MS = 3;
/** The guards of a town stay awake while the player is this close to its wall. */
const GUARDS_WAKE = 60;
/** Metres past the wall the player must go before the town or the wilderness takes over, so
 * standing in a gateway does not flip between the two. */
const THRESHOLD = 1;
/** How far outside the main gate `enterWild` puts the player. */
const OUTSIDE_GATE = 12;

const DX = [1, 0, -1, 0] as const;
const DZ = [0, 1, 0, -1] as const;

export class SceneManager implements SceneApi, System {
  readonly id = 'scenes';
  active: GameScene;
  /** Towns standing now, by city id. */
  private readonly towns = new Map<string, CityScene>();
  private firstStep = true;
  private detailElapsed = 0;
  /** The town the player is in. */
  private city: CityScene | null = null;
  private readonly veil = new TravelVeil();
  /** The instance the player is in, if any. */
  private instance: GameScene | null = null;
  /** The paper dissolve over going in or out of an instance, 1 down to 0. */
  private crossing = 0;
  private flightApproach: { id: string; x: number; z: number; height: number } | null = null;
  private transfer: {
    id: string;
    near?: () => { pos: THREE.Vector3; name: string } | null;
    fixed?: boolean;
    time: number;
    placed: boolean;
    town?: CityScene;
    focus?: THREE.Vector3;
    detailed?: boolean;
  } | null = null;
  private readonly stopTravel: () => void;

  constructor(
    private readonly ctx: GameContext,
    readonly wild: WildScene,
    private readonly makeCity: CityFactory,
  ) {
    this.active = wild;
    this.stopTravel = ctx.events.on('player:hurt', () => {
      if (this.transfer && !this.transfer.placed) this.cancelTravel();
      else this.veil.show(0);
    });
    ctx.renderer.scene.add(wild.root);
  }

  get currentCity(): CityScene | null {
    return this.city;
  }

  private switchTo(scene: GameScene): void {
    if (this.active === scene) return;
    this.active.deactivate?.();
    this.active = scene;
    scene.activate?.();
    this.ctx.events.emit('scene:entered', { ref: scene.ref, name: scene.name });
  }

  /** Stand a town up: from its prebuilt work when ready, on the spot otherwise. It is put
   * together over the next few frames (see update); `finish` it to have it all at once. */
  private show(e: Entrance): CityScene {
    let town = this.towns.get(e.cityId);
    if (town) return town;
    town = this.makeCity(e, this.ctx.cities.layout(e), this.wild.physics);
    this.towns.set(e.cityId, town);
    this.ctx.renderer.scene.add(town.root);
    return town;
  }

  private hide(town: CityScene): void {
    if (town === this.city) return;
    this.towns.delete(town.layout.id);
    this.ctx.renderer.scene.remove(town.root);
    town.dispose();
  }

  /** Height above local ground (metres) where high flight hides town entries, banners, and town streaming. */
  private static readonly HIGH_FLIGHT_AGL = 90;

  /** Whether the player is flying high enough to stay above town streaming and entry banners. */
  private isHighFlight(): boolean {
    const { player, wilderness } = this.ctx;
    if (!player.flying) return false;
    const p = player.position;
    return p.y - Math.max(0, wilderness.heightAt(p.x, p.z)) > SceneManager.HIGH_FLIGHT_AGL;
  }

  /** Bring towns into being as the player nears them, and let them go once far behind. */
  private stream(): void {
    const p = this.ctx.player.position;
    const highFlight = this.isHighFlight();
    if (this.firstStep) this.ctx.cities?.updateAerial?.(highFlight);
    if (!highFlight) {
      for (const e of this.ctx.wilderness.entrancesNear(p.x, p.z, 1)) {
        if (this.towns.has(e.cityId)) continue;
        const d = townDistance(e, p.x, p.z);
        if (d > PREFETCH) continue;
        this.ctx.cities.prefetch(e);
        if ((d < SHOW_NOW && !this.canAwaitLayout(e)) || (d < SHOW && this.ctx.cities.ready(e.cityId)))
          this.show(e);
      }
    }
    for (const town of this.towns.values())
      if (town !== this.transfer?.town && (highFlight || townDistance(town.entrance, p.x, p.z) > HIDE))
        this.hide(town);
  }

  /** High flight can wait for the early layout instead of generating it on both threads.
   * Walking, low flight and failed/unavailable workers keep the immediate collision fallback. */
  private canAwaitLayout(e: Entrance): boolean {
    const { player, cities, wilderness } = this.ctx;
    if (!player.flying || cities.byId(e.cityId) || !cities.isPending(e.cityId)) return false;
    const p = player.position;
    const x = Math.floor((p.x - e.ox) / TUNING.city.cell);
    const z = Math.floor((p.z - e.oz) / TUNING.city.cell);
    let check = this.flightApproach;
    if (!check || check.id !== e.cityId || check.x !== x || check.z !== z) {
      check = { id: e.cityId, x, z, height: cityApproachClearance(e, wilderness.heightAt, p.x, p.z) };
      this.flightApproach = check;
    }
    return p.y > check.height;
  }

  private lastWildPlaceKey = '';
  private wildTitleAt = -Infinity;

  /** Make the town the player stands in the active scene, or the wilderness once they leave. */
  private follow(): void {
    const p = this.ctx.player.position;
    const highFlight = this.isHighFlight();
    if (this.city) {
      if (!highFlight && townDistance(this.city.entrance, p.x, p.z) <= THRESHOLD) return;
      this.city = null;
      this.switchTo(this.wild);
    }
    if (highFlight) return;
    for (const town of this.towns.values()) {
      const e = town.entrance;
      // a whole metre inside the wall, not just on it
      if (p.x < e.ox + THRESHOLD || p.z < e.oz + THRESHOLD) continue;
      if (p.x > e.ox + e.size - THRESHOLD || p.z > e.oz + e.size - THRESHOLD) continue;
      // Crossing a town high overhead does not need every house/collider this frame.
      // Near the scenery (or on foot), finish first so solid walls and safe footing remain ready.
      if (!town.ready && this.ctx.player.flying && p.y > town.clearFlightAbove) continue;
      // walked in faster than it went up: have the rest of it now
      if (!town.ready) town.finish();
      this.city = town;
      this.switchTo(town);
      this.ctx.events.emit('title', {
        text: town.layout.name,
        sub: townSubtitle(this.ctx.wilderness, e, town.peaceful, town.completed),
      });
      return;
    }
    // Announce entering a new named wilderness plain, forest, desert, snow ridge or sea (debounced).
    const place = wildernessPlaceAt(this.ctx.wilderness, p.x, p.z);
    if (place.key !== this.lastWildPlaceKey) {
      const first = !this.lastWildPlaceKey;
      this.lastWildPlaceKey = place.key;
      const now = this.ctx.state.clock;
      if (!first && now - this.wildTitleAt >= 18) {
        this.wildTitleAt = now;
        this.ctx.events.emit('title', { text: place.name, sub: place.sub });
      }
    }
  }

  /** Put the player down somewhere, with the ground and any town there ready under them. */
  private place(at: { pos: THREE.Vector3; yaw: number }, arrival?: 'saved' | 'spawn'): void {
    this.wild.ensureAt(at.pos.x, at.pos.z);
    const town = this.ctx.wilderness.townAt(at.pos.x, at.pos.z, SHOW_NOW);
    if (town) {
      const scene = this.show(town);
      if (!scene.ready) scene.finish();
    }
    const pos = arrival === 'saved' ? groundedArrival(this.wild.physics, at.pos) : at.pos;
    if (arrival) this.ctx.player.flying = false;
    this.ctx.player.teleport(pos, at.yaw, arrival === 'spawn');
    this.follow();
  }

  enterCity(entrance: Entrance): void {
    const town = this.show(entrance);
    town.finish();
    this.place(town.spawn());
  }

  enterWild(at?: { pos: THREE.Vector3; yaw: number }): void {
    this.place(at ?? (this.city ? this.outsideOf(this.city.layout) : this.wild.spawn()));
  }

  enterInstance(scene: GameScene, at: { pos: THREE.Vector3; yaw: number }): void {
    if (this.instance !== scene) {
      if (this.transfer) this.cancelTravel();
      this.city = null;
      this.instance = scene;
      this.wild.root.visible = false;
      for (const town of this.towns.values()) town.root.visible = false;
      this.ctx.cities.updateAerial?.(false);
      this.ctx.renderer.scene.add(scene.root);
      this.ctx.renderer.enclosed = true;
      this.switchTo(scene);
      this.cross();
    }
    this.ctx.player.teleport(at.pos, at.yaw);
  }

  leaveInstance(at?: { pos: THREE.Vector3; yaw: number }): void {
    if (!this.instance) return;
    this.ctx.renderer.scene.remove(this.instance.root);
    this.instance = null;
    this.ctx.renderer.enclosed = false;
    this.wild.root.visible = true;
    for (const town of this.towns.values()) town.root.visible = true;
    this.switchTo(this.wild);
    this.cross();
    this.place(at ?? this.wild.spawn());
  }

  private cross(): void {
    this.crossing = 1;
    this.veil.show(1);
  }

  private updateCrossing(dt: number): void {
    if (this.crossing <= 0) return;
    this.crossing = Math.max(0, this.crossing - dt / 0.7);
    if (!this.transfer) this.veil.show(this.crossing);
  }

  respawnPoint(near: THREE.Vector3): { pos: THREE.Vector3; yaw: number } {
    if (this.city) return this.city.spawn();
    const options = [...this.ctx.state.cities]
      .filter(([, c]) => c.completed || c.peaceful)
      .map(([id]) => this.mainStreet(id))
      .filter((o): o is { pos: THREE.Vector3; yaw: number } => o !== null);
    options.push(this.wild.spawn());
    options.sort((a, b) => a.pos.distanceTo(near) - b.pos.distanceTo(near));
    const best = options[0]!;
    // the player is put there next; have the ground and the town ready
    this.wild.ensureAt(best.pos.x, best.pos.z);
    const town = this.ctx.wilderness.townAt(best.pos.x, best.pos.z);
    if (town) this.show(town);
    return best;
  }

  /** Where a town's main street is, where travelling to it or coming back after a fall puts the
   * player. */
  private mainStreet(id: string): { pos: THREE.Vector3; yaw: number } | null {
    const e = this.ctx.cities.entranceOf(id);
    if (!e) return null;
    const l = this.ctx.cities.layout(e);
    return {
      pos: new THREE.Vector3(l.spawn.x, groundAt(l, l.spawn.x, l.spawn.z) + 0.05, l.spawn.z),
      yaw: l.spawn.yaw,
    };
  }

  /** Prefer the worker's early layout; only build locally when no worker is available. */
  private arrivalLayout(e: Entrance): CityLayout | undefined {
    const cities = this.ctx.cities;
    const cached = cities.byId(e.cityId);
    if (cached) return cached;
    cities.prefetch(e);
    return cities.isPending(e.cityId) ? undefined : cities.layout(e);
  }

  /** Undefined while loading; null for a locked or missing destination. */
  private destination(id: string): { pos: THREE.Vector3; yaw: number; name: string } | null | undefined {
    const mark = this.ctx.state.marks.find((m) => m.id === id);
    if (mark)
      return {
        pos: new THREE.Vector3(mark.x, mark.y + 0.05, mark.z),
        yaw: this.ctx.player.yaw,
        name: `墨迹标记 ${id.slice(1)}`,
      };
    const gate = continentGateById(this.ctx.wilderness, id);
    if (gate) {
      const layout = this.arrivalLayout(gate.entrance);
      if (!layout) return undefined;
      const altar = travelAltar(layout);
      if (altar) return { pos: new THREE.Vector3(altar.x, altar.y + 0.26, altar.z), yaw: altar.yaw, name: layout.name };
      const street = this.mainStreet(id);
      return street ? { ...street, name: layout.name } : null;
    }
    const state = this.ctx.state.cities.get(id);
    if (!state) return null;
    const recovered = !!(state.completed || state.peaceful);
    if (this.ctx.state.infectedAt ? recovered : !recovered) return null;
    const e = this.ctx.cities.entranceOf(id);
    if (!e) return null;
    const layout = this.arrivalLayout(e);
    if (!layout) return undefined;
    const altar = travelAltar(layout);
    return altar
      ? { pos: new THREE.Vector3(altar.x, altar.y + 0.26, altar.z), yaw: altar.yaw, name: layout.name }
      : null;
  }

  /** Discovered, usable altars and ink marks, the stops on the travel ring. */
  private ring(): string[] {
    const ink = !!this.ctx.state.infectedAt;
    const cities = [...this.ctx.state.cities]
      .filter(([, c]) => (ink ? !c.completed && !c.peaceful : c.completed || c.peaceful))
      .map(([id]) => id);
    return [...cities, ...this.ctx.state.marks.map((m) => m.id)];
  }

  /** All teleport destinations: the 4 fixed large-city Grand Gates + discovered village altars & marks. */
  travelDestinations(fromCity?: string, atGate = false): TravelDestination[] {
    const p = this.ctx.player.position;
    const w = this.ctx.wilderness;
    const currentId = fromCity ?? (this.active.ref.kind === 'city' ? this.active.ref.id : undefined);
    const currentEntrance = currentId ? this.ctx.cities.entranceOf(currentId) : null;
    const standingAtGate = atGate || (!!currentEntrance && isGrandHubCity(currentEntrance.chunks));
    const ink = !!this.ctx.state.infectedAt;
    const myContinent = w.planet?.region(p.x, p.z)?.name;
    const distanceTo = (target: SurfacePoint) => {
      const delta = w.planet?.offset(p, target);
      return delta ? Math.hypot(delta.x, delta.z) : Math.hypot(target.x - p.x, target.z - p.z);
    };
    const out: TravelDestination[] = [];
    const listed = new Set<string>();
    // 1. Fixed Continent Grand Hub Cities (linked from game start; cross-continent jump requires a large city's gate).
    for (const gate of continentGatesOf(w)) {
      const distance = distanceTo(gate);
      const here = gate.id === currentId;
      const visited = this.ctx.state.cities.has(gate.id);
      const sameContinent = gate.continent === myContinent;
      const lockedReason =
        !here && !standingAtGate && !visited && !sameContinent
          ? '需在大城传送阵跨洲'
          : undefined;
      const layout = this.ctx.cities.byId(gate.id);
      out.push({
        id: gate.id,
        name: layout ? `${gate.continent}主城 · ${layout.name}` : gate.name,
        continent: gate.continent,
        kind: 'gate',
        distance,
        here,
        ...(lockedReason ? { lockedReason } : {}),
      });
      listed.add(gate.id);
    }
    // 2. Discovered village altars / ink pools across ALL continents (always directly reachable once unlocked).
    for (const [id, saved] of this.ctx.state.cities) {
      if (listed.has(id)) continue;
      const recovered = !!(saved.completed || saved.peaceful);
      if (ink ? recovered : !recovered) continue;
      const entrance = this.ctx.cities.entranceOf(id);
      if (!entrance) continue;
      const layout = this.ctx.cities.byId(id);
      const name = layout?.name ?? `村镇 ${id}`;
      const continent = w.planet?.region(entrance.x, entrance.z)?.name ?? '弥澜';
      const distance = distanceTo(entrance);
      out.push({
        id,
        name,
        continent,
        kind: recovered ? 'altar' : 'ink',
        distance,
        here: id === currentId,
      });
    }
    // 3. Player-placed wilderness ink marks.
    for (const point of planetWaypoints(w)) {
      const distance = distanceTo(point);
      out.push({
        id: point.id,
        name: point.name,
        continent: point.continent,
        kind: 'waypoint',
        distance,
        here: distance < 12,
        lockedReason: waypointVisited(w, this.ctx.state.explored, point) ? undefined : '首次到访后解锁',
      });
    }
    for (const mark of this.ctx.state.marks) {
      const continent = w.planet?.region(mark.x, mark.z)?.name ?? '弥澜';
      out.push({
        id: mark.id,
        name: `墨迹标记 ${mark.id.slice(1)}`,
        continent,
        kind: 'mark',
        distance: distanceTo(mark),
        here: false,
      });
    }
    return out;
  }

  travelTo(id: string): boolean {
    if (id.startsWith('waypoint-')) {
      const world = this.ctx.wilderness;
      const point = planetWaypoints(world).find(point => point.id === id);
      return !!point && waypointVisited(world, this.ctx.state.explored, point) && this.travelToPoint(point, point.name);
    }
    if (this.transfer || !this.ctx.combat.alive || this.ctx.arena?.inside || this.destination(id) === null) return false;
    this.transfer = { id, time: 0, placed: false };
    return true;
  }

  travelToPoint(point: SurfacePoint, name: string): boolean {
    const world = this.ctx.wilderness;
    if (!Number.isFinite(point.x) || !Number.isFinite(point.z) || !world.planet?.valid(point.x, point.z)) return false;
    const pos = new THREE.Vector3(point.x, world.terrainHeightAt(point.x, point.z), point.z);
    if (!this.travelNear(() => ({ pos, name }))) return false;
    this.transfer!.fixed = true;
    return true;
  }

  travelNear(target: () => { pos: THREE.Vector3; name: string } | null): boolean {
    if (this.transfer || !this.ctx.combat.alive || this.ctx.arena?.inside || !target()) return false;
    this.transfer = { id: '', near: target, time: 0, placed: false };
    return true;
  }

  /** Prepare terrain and town concurrently. Never drain a construction generator
   * in a travel update. The normal stream budget advances both while the veil is up. */
  private prepareLanding(x: number, z: number): boolean {
    const t = this.transfer!;
    const terrain = this.wild.prepareArrival(x, z);
    const e = this.ctx.wilderness.townAt(x, z, SHOW_NOW);
    if (!e) return terrain;
    if (!this.towns.has(e.cityId)) {
      this.ctx.cities.prefetch(e);
      if (!this.ctx.cities.byId(e.cityId) && this.ctx.cities.isPending(e.cityId)) return false;
    }
    const town = this.show(e);
    t.town = town;
    return terrain && town.ready;
  }

  private friendDestination(resolve: () => { pos: THREE.Vector3; name: string } | null) {
    const target = this.ctx.arena?.inside ? null : resolve();
    if (!target) return null;
    const prepared = new Map<string, boolean>();
    const prepare = (x: number, z: number): boolean => {
      const size = TUNING.world.chunkSize;
      const key = `${Math.floor(x / size)},${Math.floor(z / size)}`;
      if (!prepared.has(key)) prepared.set(key, this.prepareLanding(x, z));
      return prepared.get(key)!;
    };
    const pos = friendLanding(
      target.pos,
      this.wild.physics,
      (x, z) => this.transfer?.fixed
        ? this.ctx.wilderness.terrainHeightAt(x, z)
        : this.ctx.wilderness.heightAt(x, z),
      prepare,
      this.transfer?.fixed,
    );
    if (!pos) return pos;
    return { pos, yaw: this.ctx.player.yaw, name: this.transfer?.fixed ? target.name : `${target.name}身边` };
  }

  travelAction(fromCity: string, key: 'E' | 'F' = 'F'): InteractionAction {
    let progress = 0;
    let locked: string | null = null;
    let signature = '';
    let stops: string[] = [];
    let index = 0;
    const dest = (resolve = false): string | null => {
      if (locked) return locked;
      const next =
        [...this.ctx.state.cities].map(([id, c]) => `${id}:${Number(c.completed || c.peaceful)}`).join('|') +
        '/' +
        this.ctx.state.marks.map((m) => m.id).join('|');
      if (signature !== next) {
        signature = next;
        const origin = this.ctx.cities.byId(fromCity);
        stops = origin && !travelAltar(origin) ? [] : travelStopsAfter(this.ring(), fromCity);
        index = 0;
      }
      while (index < stops.length) {
        const id = stops[index]!;
        if (this.ctx.state.marks.some((mark) => mark.id === id)) return id;
        const entrance = this.ctx.cities.entranceOf(id);
        if (entrance) {
          const layout = this.ctx.cities.byId(id);
          if (layout && travelAltar(layout)) return id;
          if (!layout) {
            // Switching from baptism to the travel prompt must not build towns in this frame.
            if (!resolve) {
              this.ctx.cities.prefetch(entrance);
              return id;
            }
            if (this.destination(id) !== null) return id;
          }
        }
        index++;
      }
      return null;
    };
    const fromEntrance = this.ctx.cities.entranceOf(fromCity);
    const isGrand = !!fromEntrance && isGrandHubCity(fromEntrance.chunks);
    return {
      holdSeconds: isGrand && key === 'E' ? 0.9 : 2,
      canHold: () => {
        const p = this.ctx.player;
        const hasGrand = isGrand && continentGatesOf(this.ctx.wilderness).length > 1;
        return (
          !this.transfer &&
          this.ctx.combat.alive &&
          !p.flying &&
          !p.gliding &&
          !p.resting &&
          !p.gettingUp &&
          p.grounded &&
          p.waterMode !== 'swimming' &&
          (hasGrand || (this.destination(fromCity) !== null && dest(true) !== null))
        );
      },
      label: () => {
        if (key === 'E' && isGrand && continentGatesOf(this.ctx.wilderness).length > 1) {
          return `长按 ${key} 开启大城跨洲传送阵${progress > 0 ? ` · ${Math.floor(progress * 100)}%` : ''}`;
        }
        const id = dest();
        if (!id) return null;
        if (key === 'E') {
          const count = this.travelDestinations(fromCity).filter((d) => !d.here && !d.lockedReason).length;
          if (count > 1)
            return `长按 ${key} 开启传送阵（${count} 处可选）${progress > 0 ? ` · ${Math.floor(progress * 100)}%` : ''}`;
        }
        const name = this.ctx.state.marks.some((m) => m.id === id)
          ? `墨迹标记 ${id.slice(1)}`
          : this.ctx.cities.byId(id)?.name ?? '下一个祭坛';
        return `长按 ${key} 传送到${name}${progress > 0 ? ` · ${Math.floor(progress * 100)}%` : ''}`;
      },
      onHold: (value) => {
        if (value > 0 && !locked) locked = dest();
        progress = value;
        this.ctx.events.emit('travel:charge', { from: fromCity, progress });
        if (!this.transfer) this.veil.show(value * value * 0.32);
        if (value === 0) locked = null;
      },
      activate: () => {
        if (key === 'E' && (isGrand || this.travelDestinations(fromCity).filter((d) => !d.here && !d.lockedReason).length > 1)) {
          this.veil.show(0);
          this.ctx.events.emit('travel:picker', { from: fromCity, atGate: isGrand });
          return;
        }
        const id = dest(true);
        if (id) this.travelTo(id);
      },
    };
  }

  private cancelTravel(): void {
    this.wild.clearArrival();
    this.transfer = null;
    this.veil.show(0);
  }

  private updateTravel(dt: number): void {
    const t = this.transfer;
    if (!t) return;
    if (!this.ctx.combat.alive || this.ctx.arena?.inside) {
      this.cancelTravel();
      return;
    }
    t.time += Math.max(0, Math.min(dt, 0.1));
    this.veil.show(t.placed ? 1 - (t.time - 0.5) / 0.65 : Math.min(1, t.time / 0.35), !t.placed && t.time > 0.75);
    if (!t.placed) {
      this.wild.clearArrival();
      if (t.time > 20) {
        this.cancelTravel();
        this.ctx.events.emit('toast', { text: '目的地加载超时，请稍后重试' });
        return;
      }
      // Re-evaluate the target on every step: a friend can move or leave mid-transfer.
      const previous = t.town;
      t.town = undefined;
      const target = t.near ? this.friendDestination(t.near) : this.destination(t.id);
      if (target === undefined) return;
      if (!target) {
        this.cancelTravel();
        if (t.near) this.ctx.events.emit('toast', {
          text: t.fixed ? '附近没有安全落脚点，请选择平坦陆地' : '无法传送：伙伴状态已变化，或附近没有安全落脚点',
        });
        return;
      }
      const ready = this.prepareLanding(target.pos.x, target.pos.z);
      if (t.town !== previous || !t.focus || t.focus.distanceToSquared(target.pos) > 4) t.detailed = false;
      t.focus = target.pos;
      if (!ready || t.time < 0.5 || (t.town && t.town !== this.city && !t.detailed)) return;
      if (t.near) this.ctx.player.flying = false;
      this.wild.clearArrival();
      t.town = undefined;
      this.place(target);
      t.placed = true;
      t.time = 0.5;
      this.ctx.events.emit('title', { text: target.name });
    }
    if (t.time >= 1.15) this.cancelTravel();
  }

  /** Put the player back where a save says they were. */
  restore(save: PlayerSave | null): void {
    if (!save) {
      // A fresh spawn already has its walkable surface; the first physics frame starts on it.
      this.place(this.wild.spawn(), 'spawn');
      this.emitEntered();
      return;
    }
    const pos = new THREE.Vector3(save.x, save.y + 0.05, save.z);
    if (save.scene.kind === 'city') {
      const e = this.ctx.cities.entranceOf(save.scene.id);
      if (e) {
        const town = this.show(e);
        // a save from before towns stood in the wilderness has the player at city-local
        // coordinates, and one from an older layout may have them inside a house
        const inside = townDistance(e, pos.x, pos.z) === 0;
        this.place(inside && !town.wasReset ? { pos, yaw: save.yaw } : town.spawn(), 'saved');
        this.emitEntered();
        return;
      }
    }
    this.place({ pos, yaw: save.yaw }, 'saved');
    this.emitEntered();
  }

  /** Announce the wilderness when the player starts in it (follow() announced a town). */
  private emitEntered(): void {
    if (this.active !== this.wild) return;
    this.wild.activate();
    this.ctx.events.emit('scene:entered', { ref: this.wild.ref, name: this.wild.name });
  }

  /** Just outside a town's main gate, facing it. */
  private outsideOf(l: CityLayout): { pos: THREE.Vector3; yaw: number } {
    const g = l.gates.find((x) => x.main) ?? l.gates[0]!;
    const x = l.ox + (g.ix + 0.5) * l.cell - DX[g.dir]! * OUTSIDE_GATE;
    const z = l.oz + (g.iz + 0.5) * l.cell - DZ[g.dir]! * OUTSIDE_GATE;
    return {
      pos: new THREE.Vector3(x, this.ctx.wilderness.heightAt(x, z) + 0.05, z),
      yaw: Math.atan2(-DX[g.dir]!, -DZ[g.dir]!),
    };
  }

  get startupCharactersReady(): boolean {
    const p = this.ctx.player.position;
    // Wait only for towns within the current display range, not distant prefetches.
    if (!this.isHighFlight()) {
      for (const e of this.ctx.wilderness.entrancesNear(p.x, p.z, 1))
        if (townDistance(e, p.x, p.z) < SHOW && !this.towns.has(e.cityId) && this.ctx.cities.isPending(e.cityId)) return false;
    }
    return this.wild.startupCharactersReady && [...this.towns.values()].every(town => town.startupCharactersReady);
  }

  setFrameMode(first: boolean, simulationOnly: boolean): void {
    this.firstStep = first;
    this.wild.setFrameMode(first, simulationOnly);
  }

  update(dt: number): void {
    this.updateCrossing(dt);
    if (this.instance) {
      this.instance.update(dt);
      return;
    }
    this.updateTravel(dt);
    this.wild.update(dt);
    this.stream();
    this.follow();
    const p = this.ctx.player.position;
    // Catch-up ticks share the frame's construction budget. Carry their elapsed
    // time into the next detail pass so surface fades still run at game speed.
    this.detailElapsed += dt;
    if (this.firstStep) {
      for (const town of this.towns.values())
        if (!town.ready) {
          town.build(BUILD_MS);
          break;
        }
    }
    for (const town of this.towns.values()) {
      const trip = this.transfer;
      if (trip && town === trip.town && town !== this.city) {
        if (this.firstStep && trip.focus)
          trip.detailed = town.updateDetail(this.ctx.renderer.camera, this.detailElapsed, trip.focus);
      } else {
        if (this.firstStep) town.updateDetail(this.ctx.renderer.camera, this.detailElapsed);
        town.updateResidents(dt);
      }
    }
    if (this.firstStep) this.detailElapsed = 0;
    for (const town of this.towns.values())
      if (town === this.city) town.update(dt);
      else if (townDistance(town.entrance, p.x, p.z) < GUARDS_WAKE) town.updateOutside(dt);
  }

  dispose(): void {
    this.stopTravel();
    this.veil.dispose();
    this.transfer = null;
    this.city = null;
    for (const town of [...this.towns.values()]) this.hide(town);
    this.wild.dispose();
  }
}
