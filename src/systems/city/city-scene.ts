// Towns share the wilderness's physics world. Surface effects follow control of the altar.
import * as THREE from 'three';
import { PhysicsWorld } from '@/engine/physics/world';
import { fromGeometryData } from '@/engine/render/geometry-builder';
import { SurfaceStateTexture, makeInkMaterial, shared } from '@/engine/render/ink-material';
import { disposeTree } from '@/engine/resources';
import type { GameContext, GameScene } from '@/game/types';
import { type CityLayout, groundAt } from '@/world/city/layout';
import { cityFlightClearance } from '@/world/city/flight-clearance';
import { MINGLAN_SURFACE, XUANMO_SURFACE } from '@/world/city/surfaces';
import { cityStates } from '@/world/state';
import type { Entrance } from '@/world/wilderness/generator';
import { buildCitySteps, cityGroup } from './build-city';
import { CityDistrict, updateDistricts } from './city-district';
import { WildTrees } from '../wilderness/wild-trees';
import { CityMonsters } from './city-monsters';
import { villageActivitySteps } from '@/world/city/resident-sites';
import { outlineDistance } from '@/world/city/outline';
import type { Homecomings } from '@/world/city/homecoming';
import { Residents, villagePopulation } from './residents';
import { buildWaterwheel } from './waterwheel';
import { WheelWater } from '../effects/wheel-water';
import { TravelAltar } from './travel-altar';
import { mountArenaGate } from '@/systems/arena/arena-gate';
import { arenaGate } from '@/world/city/arena-gate';
import { SettlementLights } from './settlement-lights';
import { npcBattles } from '../combat/npc-combat';
import { travelAltar } from '@/world/city/travel-altar';

/** Radians a second the waterwheel turns. */
const WHEEL_TURN = 0.45;

import { PavingHeight } from '@/world/city/paving-height';
import { worded } from '@/world/wording';

export class CityScene implements GameScene {
  private readonly paving = new PavingHeight();
  readonly ref: { readonly kind: 'city'; readonly id: string };
  readonly name: string;
  /** Above all solid scenery, so flight can safely wait for streamed construction. */
  readonly clearFlightAbove: number;
  readonly root = new THREE.Group();
  private readonly texture: SurfaceStateTexture;
  private readonly material: THREE.ShaderMaterial;
  private readonly lights: SettlementLights;
  private readonly release: (() => void)[] = [];
  private readonly detail: CityDistrict[] = [];
  private readonly trees = new WildTrees(this.root);
  /** The mill's waterwheel, when a river runs through. */
  private wheel: THREE.Mesh | null = null;
  private wheelWater?: WheelWater;
  private underMinglanControl: boolean;
  /** True when the saved states belonged to an older layout and were discarded. */
  readonly wasReset: boolean;
  // set while the town is put together over a few frames (see build); used once it is ready
  private altar: TravelAltar | null = null;
  monsters!: CityMonsters;
  private residents?: Residents;
  /** The rest of putting the town together, a step at a time; null once it stands. */
  private building: Generator<void, void, void> | null;
  private buildStarted = false;

  constructor(
    private readonly ctx: GameContext,
    readonly entrance: Entrance,
    readonly layout: CityLayout,
    /** The wilderness's physics: the town's walls and houses go in it while it stands. */
    readonly physics: PhysicsWorld,
    private readonly homecomings: Homecomings,
  ) {
    this.ref = { kind: 'city', id: layout.id };
    this.name = layout.name;
    this.clearFlightAbove = cityFlightClearance(layout);
    this.root.name = `city:${layout.id}`;
    const { defeated, reset } = cityStates(ctx.state, layout.id, layout);
    this.underMinglanControl = this.peaceful || this.completed;
    this.wasReset = reset;
    if (reset) ctx.events.emit('toast', { text: `${layout.name}的布局已更新`, seconds: 6 });
    // A streamed correction can carry ownership before any legacy surface bytes arrive.
    this.texture = new SurfaceStateTexture(
      layout.surfaces.length,
      this.underMinglanControl ? MINGLAN_SURFACE : XUANMO_SURFACE,
    );
    this.material = makeInkMaterial({
      state: this.texture,
      yardGrid: new THREE.Vector3(layout.ox, layout.oz, layout.cell),
    });
    // the town's ground lies on the land's own triangles: draw it in front of them (towards
    // the eye is up the depth range when depth runs the other way)
    const towards = shared.uReversedDepth.value ? 1 : -1;
    this.material.polygonOffset = true;
    this.material.polygonOffsetFactor = towards;
    this.material.polygonOffsetUnits = 2 * towards;
    this.lights = new SettlementLights(this.material, this.underMinglanControl);
    const gates = this.lights.gates(layout);
    if (gates) this.root.add(gates);
    const battles = npcBattles(ctx);
    for (const b of layout.buildings) {
      const point = (offset: number) => new THREE.Vector3(b.x + Math.sin(b.angle) * (b.hd + offset),
        b.base, b.z + Math.cos(b.angle) * (b.hd + offset));
      this.release.push(battles.addShelter(physics, point(0.85), point(-1.2)));
    }
    this.building = this.steps(defeated);
  }

  /** Whether the town is all there: enterable, its systems running. */
  get ready(): boolean {
    return this.building === null;
  }

  /** Put more of the town together, for about `ms` milliseconds. Returns whether it is done. */
  build(ms: number): boolean {
    if (!this.building) return true;
    // A nearby town may be shown before the worker finishes. Reuse that work instead
    // of generating the same houses on both threads. Immediate entry uses finish().
    if (!this.buildStarted && this.ctx.cities.isPending(this.layout.id)) return false;
    const until = performance.now() + ms;
    while (this.building && performance.now() < until) {
      this.buildStarted = true;
      if (this.building.next().done) this.building = null;
    }
    return this.ready;
  }

  /** Put the rest of the town together now (the player is about to stand in it). */
  finish(): void {
    this.buildStarted = true;
    while (this.building) if (this.building.next().done) this.building = null;
  }

  /** Everything after the town's own state: its districts' geometry one at a time, then each
   * of its systems, so standing a town up never stalls a frame for long. */
  private *steps(defeated: Uint8Array): Generator<void, void, void> {
    const { ctx, layout } = this;
    // geometry and colliders worked out ahead of time in the city worker, when they are ready
    const built = ctx.cities.takeBuilt(layout.id);
    if (built) {
      let added = 0;
      for (const b of built.boxes) {
        this.physics.addBox(b.group, b.min, b.max, b.data, b.yaw);
        if (++added % 128 === 0) yield;
      }
    }
    const local = built ? null : yield* buildCitySteps(layout, this.physics, true);
    yield;
    // a district at a time, so what is out of view (or out of the sun's shadow square) is not
    // drawn; its houses as shells once the district is far off
    const per = layout.size / layout.chunks;
    const groups = Array.from({ length: layout.chunks ** 2 }, () => ({
      houses: [] as CityLayout['buildings'][number][],
      trees: [] as CityLayout['trees'][number][],
    }));
    for (const house of layout.buildings) groups[this.chunkAt(house)]!.houses.push(house);
    for (const tree of layout.trees) groups[this.chunkAt(tree)]!.trees.push(tree);
    for (let i = 0; i < layout.chunks * layout.chunks; i++) {
      const hearthsLit = () => this.peaceful || this.completed;
      this.paving.add(built ? built.tiles[i]!.paving : local![i]!.paving);
      const x = layout.ox + ((i % layout.chunks) + 0.5) * per;
      const z = layout.oz + (Math.floor(i / layout.chunks) + 0.5) * per;
      const origin = { x, z };
      const full = built ? fromGeometryData(built.tiles[i]!.full) : local![i]!.full.build(origin);
      const far = built ? fromGeometryData(built.tiles[i]!.far) : local![i]!.far.build(origin);
      const { houses, trees } = groups[i]!;
      const district = new CityDistrict(
        layout, houses, new THREE.Vector3(x, groundAt(layout, x, z), z),
        this.material, full, far, (geometry) => ctx.renderer.lamps.add(geometry, hearthsLit, origin),
      );
      if (houses.length) district.addDetail(this.lights.street(houses, origin));
      this.detail.push(district);
      this.root.add(district.root);
      if (trees.length) this.trees.add({ trees, x0: x, z0: z }, ctx.renderer.camera.position);
      // a district a frame at most: its first draw also uploads it to the GPU
      yield;
    }
    if (layout.wheel) {
      const mill = buildWaterwheel(layout)!;
      this.wheel = new THREE.Mesh(mill.rotor, this.material);
      this.wheel.name = 'waterwheel:rotor';
      this.wheel.position.set(layout.wheel.x, layout.wheel.y, layout.wheel.z);
      const support = new THREE.Mesh(mill.frame, this.material);
      support.name = 'waterwheel:fixed-support';
      support.position.copy(this.wheel.position);
      this.wheelWater = new WheelWater(this.wheel.position, 0, layout.wheel.r - 0.2, 1.4);
      this.root.add(this.wheel, support, this.wheelWater.mesh);
      for (const b of mill.boxes) this.physics.addBox(cityGroup(layout.id), b.min, b.max);
    }
    yield;
    this.monsters = new CityMonsters(ctx, layout, defeated, this.physics, this.root, this.material);
    this.release.push(
      ctx.events.on('patch:applied', ({ patch }) => {
        if (!('city' in patch) || patch.city !== layout.id) return;
        const restored = patch.kind === 'restoreAltar' && this.completed;
        if (!restored && patch.kind !== 'captureVillage') return;
        const changed = this.syncControl();
        if (restored) this.claimReward();
        if (changed && ctx.scenes.active === this) this.announceControl();
      }),
    );
    if (travelAltar(layout)) this.altar = new TravelAltar(ctx, layout, this.physics, this.root);
    const gate = arenaGate(layout);
    if (gate)
      this.release.push(
        mountArenaGate(ctx, gate, `city:${layout.id}`, this.physics, cityGroup(layout.id), this.root),
      );
    if (ctx.dungeons) {
      const { x, z } = layout.square;
      this.release.push(ctx.dungeons.mount(this.root, this.ref, layout.seed,
        new THREE.Vector3(x, groundAt(layout, x, z), z)));
    }
  }

  get startupCharactersReady(): boolean {
    return this.ready && (!this.residents || this.residents.startupReady);
  }

  updateResidents(dt: number): void {
    if (!this.ready) return;
    if (this.peaceful || this.completed || this.ctx.state.rescueHomes.size || this.ctx.state.infectedPeople.size) {
      this.residents ??= new Residents(
        this.ctx,
        villagePopulation(this.ctx, this.layout, this.entrance, this.homecomings),
        this.root,
        () => villageActivitySteps(this.layout, this.ctx.wilderness),
        this.physics,
        { id: this.layout.id, altar: travelAltar(this.layout),
          contains: p => outlineDistance(this.layout, p.x, p.z) <= 0,
          outsideDistance: p => outlineDistance(this.layout, p.x, p.z) },
        (x, z) => this.paving.height(x, z, this.physics.ground?.(x, z) ?? groundAt(this.layout, x, z)),
      );
      this.residents.update(dt);
    } else if (this.residents) {
      this.residents.dispose();
      this.residents = undefined;
    }
  }

  spawn(): { pos: THREE.Vector3; yaw: number } {
    return {
      pos: new THREE.Vector3(
        this.layout.spawn.x,
        groundAt(this.layout, this.layout.spawn.x, this.layout.spawn.z) + 0.05,
        this.layout.spawn.z,
      ),
      yaw: this.layout.spawn.yaw,
    };
  }

  get completed(): boolean {
    return this.ctx.state.cities.get(this.layout.id)?.completed ?? false;
  }

  get peaceful(): boolean {
    return this.ctx.state.cities.get(this.layout.id)?.peaceful ?? false;
  }

  /** The altar decides control. Its visual wave never advances the objective. */
  private syncControl(): boolean {
    const minglan = this.peaceful || this.completed;
    if (this.underMinglanControl === minglan) return false;
    this.underMinglanControl = minglan;
    this.lights.setControl(minglan);
    this.altar?.syncControl();
    const origin = travelAltar(this.layout) ?? this.layout.square;
    const state = minglan ? MINGLAN_SURFACE : XUANMO_SURFACE;
    for (let i = 0; i < this.layout.surfaces.length; i++) {
      const s = this.layout.surfaces[i]!;
      this.texture.set(i, state, Math.min(6, Math.hypot(s.x - origin.x, s.z - origin.z) / 20));
    }
    return true;
  }

  /** A teammate may have restored the altar on the server before we received our reward. */
  private claimReward(): void {
    const state = this.ctx.state;
    if (state.observing || state.infectedAt || this.peaceful || !this.completed) return;
    if (state.growth.milestones.includes(`city:${this.layout.id}:restored`)) return;
    const hadGlider = this.ctx.state.inventory.glider;
    if (!this.ctx.apply({ kind: 'complete', city: this.layout.id }).ok) return;
    if (!hadGlider) this.ctx.events.emit('toast', { text: '得到纸飞机：在空中按住空格滑翔', seconds: 6 });
  }

  private announceControl(): void {
    const { state, events } = this.ctx;
    const { id: city, name, square } = this.layout;
    const minglan = this.underMinglanControl;
    const owner = minglan ? 'villager' : 'ink';
    const outcome = state.observing ? 'observed' : minglan === !state.infectedAt ? 'victory' : 'loss';
    const at = travelAltar(this.layout) ?? { ...square, y: groundAt(this.layout, square.x, square.z) };
    // One event, three readings: what a traveller can see, what a villager's home went
    // through, and what an ink body feels where the altar stands.
    const card = worded(state, {
      traveller: minglan
        ? { text: `${name} · 祭坛亮了`, sub: '祭坛重新立起，巷里有了人声' }
        : { text: `${name} · 祭坛成了墨池`, sub: '墨莲盛开，祭坛化为墨池' },
      villager: minglan
        ? { text: `${name}的祭坛修好了`, sub: '灶火重新生起 · 守好回家的村民' }
        : { text: `${name}被墨漫过了`, sub: '祭坛沉进了墨池 · 打退守在那里的墨怪，还能修好' },
      ink: minglan
        ? { text: `${name}失去了回应`, sub: '墨池干了 · 击倒祭坛边的人，这里还能再相连' }
        : { text: `${name}重新相连`, sub: '墨莲盛开 · 留在墨池边，别让这里再断开' },
    });
    events.emit('title', card);
    events.emit('city:completed', { city, name, owner, outcome, at });
  }

  /** Which city chunk (0..chunks²-1) a position is in. */
  private chunkAt(pos: Pick<THREE.Vector3, 'x' | 'z'>): number {
    const side = this.layout.chunks;
    const per = this.layout.size / side;
    const cx = Math.min(side - 1, Math.max(0, Math.floor((pos.x - this.layout.ox) / per)));
    const cz = Math.min(side - 1, Math.max(0, Math.floor((pos.z - this.layout.oz) / per)));
    return cz * side + cx;
  }

  /** Pick each district's level of detail by its distance from the camera. */
  updateDetail(camera: THREE.PerspectiveCamera, dt: number, arrival?: THREE.Vector3): boolean {
    // Corrections can arrive without a local capture or restoration action.
    this.syncControl();
    this.texture.update(dt);
    this.trees.update(arrival ?? camera.position);
    const detailed = updateDistricts(this.detail, arrival ?? camera.position, arrival ? 1 : camera.zoom);
    // the river turns the mill's wheel, downstream (the rivers run along z)
    if (this.wheel) {
      this.wheel.rotation.x = this.ctx.state.clock * WHEEL_TURN;
      this.wheelWater?.update(this.wheel.rotation.x, WHEEL_TURN, camera.position);
    }
    return detailed;
  }

  update(dt: number): void {
    this.altar?.update(dt);
    this.monsters.update(dt);
  }

  /** The guards stay awake while the player is just outside the wall. */
  updateOutside(dt: number): void {
    if (this.ready) {
      this.monsters.update(dt);
    }
  }

  dispose(): void {
    // A town left behind during flight must not finish building just to be destroyed.
    this.building?.return();
    this.building = null;
    this.altar?.dispose();
    this.monsters?.dispose();
    this.residents?.dispose();
    for (const r of this.release) r();
    this.physics.removeGroup(cityGroup(this.layout.id));
    this.lights.dispose();
    for (const district of this.detail) district.dispose();
    this.trees.dispose();
    this.texture.dispose();
    this.material.dispose();
    disposeTree(this.root);
  }
}
