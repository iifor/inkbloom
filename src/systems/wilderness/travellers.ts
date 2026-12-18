import { npcInfected } from '@/world/infection';
import { perfCounter } from '@/game/perf-counters';
import { humanMelt, npcInk, recoveryMelt } from '@/systems/figures/ink-transition';
import type { PhysicsWorld } from '@/engine/physics/world';
import { type NpcFighter, inkFighter, populationSurvey } from '@/systems/combat/npc-combat';
import * as THREE from 'three';
import { color } from '@/content/palette';
import { TUNING } from '@/content/tuning';
import { ALWAYS_COLOR, GeometryBuilder } from '@/engine/render/geometry-builder';
import { sceneKey, type GameContext } from '@/game/types';
import type { KayKitVillager } from '@/systems/figures/kaykit-villager';
import { ResidentPreload, type ResidentRequest } from './resident-preload';
import { NpcVisitors } from '@/systems/figures/npc-visitors';
import { npcSpawnPosition, walkNpc } from '@/systems/figures/npc-walking';
import { attentionYaw } from '@/world/npc-attention';
import { calendarAt, calendarClock } from '@/world/climate/calendar';
import { dayHours } from '@/engine/render/daylight';
import { hashAt, hashString } from '@/world/math/hash';
import { rememberedSightings } from '@/world/wilderness/traveller-memory';
import { chunkKey } from '@/world/wilderness/chunk';
import { pathsOf, type Trail } from '@/world/wilderness/paths';
import {
  askTraveller,
  travelOptions,
  commitTravellerStop,
  decisionDue,
} from '@/world/wilderness/traveller-talk';
import { activeTravelLeg, journeysOn, TravellerRoutine, type Journey } from '@/world/wilderness/travellers';

/** A rolled blanket with two leather straps, tied across the traveller's back. */
function bedroll(material: THREE.Material) {
  const g = new GeometryBuilder();
  const cylinder = new THREE.CylinderGeometry(1, 1, 1, 10);
  const rotation = new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(0, 0, 1), Math.PI / 2);
  const roll = (x: number, width: number, radius: number, pigment: number) => {
    const at = new THREE.Matrix4().compose(
      new THREE.Vector3(x, 0, -0.21),
      rotation,
      new THREE.Vector3(radius, width, radius),
    );
    g.mesh(cylinder, at, pigment, ALWAYS_COLOR);
  };
  roll(0, 0.56, 0.13, color('sand'));
  for (const x of [-0.17, 0.17]) roll(x, 0.045, 0.14, color('bark'));
  cylinder.dispose();
  return new THREE.Mesh(g.build(), material);
}

/** A bedroll spread out on the ground for the night. */
function spreadBed(material: THREE.Material) {
  const g = new GeometryBuilder();
  const box = new THREE.BoxGeometry(1, 1, 1);
  g.mesh(box, new THREE.Matrix4().compose(new THREE.Vector3(0, 0.03, 0), new THREE.Quaternion(),
    new THREE.Vector3(0.72, 0.06, 1.85)), color('sand'), ALWAYS_COLOR);
  g.mesh(box, new THREE.Matrix4().compose(new THREE.Vector3(0, 0.09, 0.72), new THREE.Quaternion(),
    new THREE.Vector3(0.6, 0.12, 0.3)), color('bark'), ALWAYS_COLOR);
  box.dispose();
  return new THREE.Mesh(g.build(), material);
}

/** Beside the road, on the traveller's right, facing back across it. */
function campSpot(p: { x: number; z: number; angle: number }) {
  return { x: p.x + Math.cos(p.angle) * 2.4, z: p.z - Math.sin(p.angle) * 2.4, facing: p.angle - Math.PI / 2 };
}

/** A worker sends a separate copy of a road with each chunk it crosses. Keep
 * the same pair of walkers until the last chunk with that road goes away. */
export function loadedJourneys(
  seed: number,
  chunks: Iterable<{ trails: readonly Trail[] }>,
  previous: ReadonlyMap<string, Journey[]>,
): Map<string, Journey[]> {
  const next = new Map<string, Journey[]>();
  for (const chunk of chunks) {
    for (const trail of chunk.trails) {
      if (!next.has(trail.id)) next.set(trail.id, previous.get(trail.id) ?? journeysOn(seed, trail));
    }
  }
  return next;
}

export class WildTravellers {
  private readonly stopSurvey: () => void;
  private nearby: Journey[] = [];
  private readonly fighters = new Map<Journey, NpcFighter>();
  private journeys = new Map<string, Journey[]>();
  private readonly actors = new Map<Journey, KayKitVillager>();
  private readonly stopCounter = perfCounter('travellers', () => this.actors.size);
  /** The pack on each traveller's back, and the bed it becomes at a camp. */
  private readonly packs = new Map<Journey, { pack: THREE.Object3D; bed: THREE.Mesh }>();
  /** Travellers stop for the night and for storms: camping by the road, or lodging in a town. */
  private resting = false;
  private visible = new Set<Journey>();
  private readonly removePrompt = new Map<Journey, () => void>();
  private readonly attempted = new WeakMap<Journey, number>();
  private plannerAvailable = true;
  private nextThink = 0;
  private pending?: AbortController;
  private refreshIn = 0;
  private readonly preload = new ResidentPreload((x, z) => this.physics.ground?.(x, z) ?? -Infinity);
  private roadsChanged = true;
  private readonly lastReturn = new WeakMap<Journey, number>();
  private readonly routines = new WeakMap<Journey, TravellerRoutine>();
  private readonly visitors: NpcVisitors;

  constructor(
    private readonly ctx: GameContext,
    private readonly root: THREE.Group,
    private readonly material: THREE.Material,
    private readonly physics: PhysicsWorld,
  ) {
    this.visitors = new NpcVisitors(ctx);
    this.stopSurvey = populationSurvey(ctx,physics,healthy => this.nearby.some(j => healthy('traveller:'+hashString(j.trail.id),
      this.fighters.get(j)?.position ?? this.routine(j).pose(ctx.state.clock,activeTravelLeg(ctx.state, j)))));
  }

  private routine(j: Journey): TravellerRoutine {
    const returned = this.ctx.state.infectedPeople.get('traveller:' + hashString(j.trail.id))?.returnedAt;
    if (returned !== undefined && this.lastReturn.get(j) !== returned) {
      this.lastReturn.set(j, returned);
      this.routines.delete(j);
      this.fighters.get(j)?.dispose();
      this.fighters.delete(j);
    }
    let routine = this.routines.get(j);
    if (!routine) this.routines.set(j, (routine = new TravellerRoutine(j)));
    return routine;
  }

  invalidateRoads(): void {
    this.roadsChanged = true;
  }

  prepare(until: number): void {
    this.preload.advance(until);
  }

  private request(j: Journey): ResidentRequest {
    return { id: j.trail.id, model: 'rogue-hooded', phase: j.offset,
      seed: hashAt(this.ctx.wilderness.seed, 'traveller', hashString(j.trail.id)) };
  }

  update(dt: number, loaded: ReadonlyMap<string, { trails: readonly Trail[] }>): void {
    if (typeof window === 'undefined') return;
    const clock = this.ctx.state.clock;
    const player = this.ctx.player.position;
    this.visitors.update();
    this.refreshIn = dt === 0 ? 0 : this.refreshIn - dt;
    if (this.refreshIn <= 0) {
      this.refreshIn = 0.4;
      this.resting = this.restTime();
      if (this.roadsChanged || dt === 0) {
        this.journeys = loadedJourneys(this.ctx.wilderness.seed, loaded.values(), this.journeys);
        this.roadsChanged = false;
      }
      const nearby: { j: Journey; d: number }[] = [];
      const approaching: { j: Journey; d: number }[] = [];
      for (const pair of this.journeys.values()) {
        for (const j of pair) {
          const routine = this.routine(j);
          routine.rest(clock, this.resting);
          const p = routine.pose(clock, activeTravelLeg(this.ctx.state, j));
          const d = (p.x - player.x) ** 2 + (p.z - player.z) ** 2;
          const size = TUNING.world.chunkSize;
          if (d >= 260 ** 2 || !loaded.has(chunkKey(Math.floor(p.x / size), Math.floor(p.z / size)))) continue;
          // Lodging in a town overnight: indoors, unless someone is close enough to watch them go.
          if (this.resting && this.ctx.wilderness.townAt(p.x, p.z, 40) && !(this.actors.has(j) && d < 50 ** 2)) continue;
          if (d < 140 ** 2) nearby.push({ j, d });
          if (dt > 0 && !this.actors.has(j)) approaching.push({ j, d });
        }
      }
      this.nearby = nearby.map(n => n.j);
      this.visible = new Set(
        nearby
          .sort((a, b) => a.d - b.d)
          .slice(0, 12)
          .map((n) => n.j),
      );
      this.preload.plan(approaching.sort((a, b) => a.d - b.d).slice(0, 4).map(({ j }) => this.request(j)));
      this.considerNextStop(clock);
      for (const [j, actor] of this.actors)
        if (!this.visible.has(j)) {
          this.routine(j).attention.release(clock);
          this.removePrompt.get(j)?.();
          this.removePrompt.delete(j);
          this.fighters.get(j)?.dispose();
          this.fighters.delete(j);
          actor.dispose();
          this.actors.delete(j);
          this.dropPack(j);
        }
    }
    if (!this.visible.size) return;
    // The visibility survey is nearest-first. Spread distant rig construction
    // over simulation steps, without delaying local encounters or skipping
    // updates of already active travellers. A preload (dt = 0) can finish all.
    let constructed = false;
    for (const j of this.visible) {
      const id = 'traveller:'+hashString(j.trail.id);
      let actor = this.actors.get(j);
      if (npcInfected(this.ctx.state.infectedPeople, id)) {
        actor?.showInfection(humanMelt(npcInk(this.ctx, id)));
        this.fighters.get(j)?.dispose(); this.fighters.delete(j);
        continue;
      }
      if (actor) actor.showInfection(recoveryMelt(this.ctx, id));
      if (!actor) {
        if (constructed && dt > 0) {
          const at = this.routine(j).pose(clock, activeTravelLeg(this.ctx.state, j));
          if ((at.x - player.x) ** 2 + (at.z - player.z) ** 2 > 36 ** 2) continue;
        }
        actor = this.preload.take(this.request(j));
        if (!actor) return;
        constructed = true;
        const pack = bedroll(this.material);
        actor.model.getObjectByName('chest')?.add(pack);
        const bed = spreadBed(this.material);
        bed.visible = false;
        this.root.add(bed);
        this.packs.set(j, { pack, bed });
        actor.root.name = '野外旅行者';
        actor.root.userData.trail = j.trail.id;
        this.root.add(actor.root);
        this.actors.set(j, actor);
        const ctx = this.ctx;
        const reply = (topic: 'route' | 'news' | 'memory') => {
          const words = askTraveller(
            ctx.wilderness,
            ctx.state,
            j,
            (e) => ctx.cities.layout(e).name,
            topic,
            this.routine(j).pose(ctx.state.clock, activeTravelLeg(ctx.state, j)),
          );
          ctx.events.emit('traveller:reply', { words });
          ctx.events.emit('toast', {
            text: '旅行者：「' + words + '」',
            seconds: topic === 'route' ? 7 : 10,
          });
        };
        this.removePrompt.set(
          j,
          ctx.interactions.add({
            requiresHuman: true,
            get scene() {
              return sceneKey(ctx.scenes.active.ref);
            },
            pos: actor.root.position,
            radius: 4,
            label: () => (ctx.arena?.inside || npcInfected(ctx.state.infectedPeople, id) ? null : 'E 问旅行者从哪来、到哪去'),
            activate: () => reply('route'),
            alt: { label: () => 'F 打听附近村况', activate: () => reply('news') },
            talk: { label: () => 'T 聊聊去过的村子和路上的见闻', activate: () => reply('memory') },
          }),
        );
      }
      const routine = this.routine(j);
      const p = routine.pose(clock, activeTravelLeg(this.ctx.state, j));
      const w = this.ctx.wilderness;
      const ground = (x: number, z: number) => pathsOf(w).bridgeAt(x, z)?.y ?? w.heightAt(x, z) + 0.04;
      let fighter = this.fighters.get(j);
      if (!fighter) {
        actor.root.position.copy(npcSpawnPosition(this.physics, p, ground));
        fighter = inkFighter(this.ctx, this.physics, actor.root.position, id, undefined, 'rogue-hooded');
        this.fighters.set(j, fighter);
      }
      fighter.update(dt, ground, this.visitors.people);
      if (fighter.busy) {
        routine.attention.hold(clock);
        if ((fighter.target || fighter.approachHeading !== undefined) && !fighter.down && (!fighter.searching || fighter.approachHeading !== undefined))
          actor.root.rotation.y = attentionYaw(
            actor.root.rotation.y,
            fighter.approachHeading ?? Math.atan2(
              fighter.target!.position.x - fighter.position.x,
              fighter.target!.position.z - fighter.position.z,
            ),
            dt,
          );
        actor.combatPose(dt, fighter, fighter.position.distanceToSquared(player));
        continue;
      }
      const camp = this.resting ? campSpot(p) : undefined;
      const heading = routine.attention.target
        ? undefined
        : walkNpc(fighter, camp ?? p, ground, this.visitors.people, dt);
      const kit = this.packs.get(j);
      const camped = !!camp && heading === undefined &&
        Math.hypot(fighter.position.x - camp.x, fighter.position.z - camp.z) < 0.8;
      if (kit) {
        kit.pack.visible = !camped;
        kit.bed.visible = camped;
        if (camped) {
          const bx = camp.x + Math.cos(p.angle) * 1.0, bz = camp.z - Math.sin(p.angle) * 1.0;
          kit.bed.position.set(bx, ground(bx, bz), bz);
          kit.bed.rotation.y = p.angle;
        }
      }
      routine.attention.update(
        clock,
        dt,
        actor.root.position,
        this.visitors.people,
        (visitor) => this.visitors.canSee(actor!.root.position, visitor),
        actor.root.rotation.y,
      );
      const target = routine.attention.target;
      const desired = target
        ? Math.atan2(target.x - fighter.position.x, target.z - fighter.position.z)
        : (heading ?? camp?.facing ?? p.angle);
      actor.root.rotation.y = attentionYaw(actor.root.rotation.y, desired, dt);
      actor.update(
        dt,
        !!target,
        heading !== undefined ? 'walk' : camp || p.motion === 'walk' ? 'idle' : p.motion,
        target ? { x: target.x, y: target.eyeY, z: target.z } : undefined,
        fighter.position.distanceToSquared(player),
      );
    }
  }

  /** After dark, and in rain, snow or a thunderstorm heavy enough to send villagers indoors. */
  private restTime(): boolean {
    const cal = calendarAt(calendarClock(this.ctx.state, !!this.ctx.net));
    if (Math.abs(cal.hour - 12) > dayHours(cal.declination) / 2) return true;
    const weather = this.ctx.renderer?.atmosphere?.weather;
    return !!weather && (weather.rain > 0.28 || weather.snowfall > 0.35 || weather.flash > 0.15);
  }

  private dropPack(j: Journey): void {
    const kit = this.packs.get(j);
    if (!kit) return;
    kit.bed.removeFromParent();
    kit.bed.geometry.dispose();
    kit.pack.removeFromParent();
    (kit.pack as THREE.Mesh).geometry?.dispose();
    this.packs.delete(j);
  }

  private considerNextStop(clock: number): void {
    if (this.resting || !this.plannerAvailable || this.pending || clock < this.nextThink) return;
    const state = this.ctx.state;
    for (const j of this.visible) {
      if (npcInfected(this.ctx.state.infectedPeople, 'traveller:'+hashString(j.trail.id)) || this.routine(j).attention.target || this.fighters.get(j)?.busy) continue;
      const previous = activeTravelLeg(state, j);
      if (clock < (this.attempted.get(j) ?? 0) || !decisionDue(j, clock, previous)) continue;
      this.attempted.set(j, clock + 22);
      this.nextThink = clock + 6;
      if (this.ctx.net) this.ctx.net.requestTravellerPlan(j.trail.id);
      else void this.planLocally(j);
      break;
    }
  }

  private async planLocally(j: Journey): Promise<void> {
    const state = this.ctx.state;
    const previous = activeTravelLeg(state, j);
    const options = travelOptions(this.ctx.wilderness, state, j);
    if (!options.length) return;
    const controller = (this.pending = new AbortController());
    const timer = setTimeout(() => controller.abort(), 12000);
    try {
      const response = await fetch('/api/traveller-plan', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          world: state.id,
          trail: j.trail.id,
          options: options.map(({ kind, place, metres, onward }) => ({ kind, place, metres, onward })),
          memory: rememberedSightings(this.ctx.wilderness, state, j),
        }),
        signal: controller.signal,
      });
      if (
        [204, 404, 405].includes(response.status) ||
        (response.ok && !response.headers.get('content-type')?.includes('application/json'))
      ) {
        this.plannerAvailable = false;
        return;
      }
      if (!response.ok) return;
      const { stop } = await response.json();
      if (
        controller.signal.aborted ||
        activeTravelLeg(state, j) !== previous ||
        !Number.isInteger(stop) ||
        !options[stop]
      )
        return;
      commitTravellerStop(this.ctx.wilderness, state, j, options[stop]!.at);
    } catch {
      // Keep walking the last accepted route while the service is unavailable.
    } finally {
      clearTimeout(timer);
      this.pending = undefined;
    }
  }

  dispose(): void {
    this.stopCounter();
    this.stopSurvey();
    this.preload.dispose();
    for (const fighter of this.fighters.values()) fighter.dispose();
    this.fighters.clear();
    this.pending?.abort();
    for (const off of this.removePrompt.values()) off();
    this.removePrompt.clear();
    for (const actor of this.actors.values()) actor.dispose();
    for (const j of [...this.packs.keys()]) this.dropPack(j);
    this.actors.clear();
    this.journeys.clear();
    this.visible.clear();
  }
}
