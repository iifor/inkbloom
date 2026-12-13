// A town standing in the wilderness. Built from its deterministic layout where the wilderness
// put it; colour comes from the saved per-surface states via a GPU state texture kept in sync
// with accepted patches. It shares the wilderness's physics world: the player walks in through
// a gate and the scene manager makes it the active scene while they are inside.
import * as THREE from 'three';
import { TUNING } from '@/content/tuning';
import { PhysicsWorld } from '@/engine/physics/world';
import { fromGeometryData } from '@/engine/render/geometry-builder';
import { SurfaceStateTexture, makeInkMaterial, shared } from '@/engine/render/ink-material';
import { disposeTree } from '@/engine/resources';
import type { GameContext, GameScene } from '@/game/types';
import { type CityLayout, groundAt } from '@/world/city/layout';
import { cityFlightClearance } from '@/world/city/flight-clearance';
import { isColored } from '@/world/paint/surfaces';
import { blockState, type BlockState } from '@/world/city/blocks';
import { type TideSave, cityStates } from '@/world/state';
import type { Entrance } from '@/world/wilderness/generator';
import { buildCitySteps, cityGroup } from './build-city';
import { CityDistrict, updateDistricts } from './city-district';
import { WildTrees } from '../wilderness/wild-trees';
import { Erosion } from './erosion';
import { InkStains } from './ink-stains';
import { InkTide } from './ink-tide';
import { CityMonsters } from './city-monsters';
import { villageActivitySteps } from '@/world/city/resident-sites';
import { outlineDistance } from '@/world/city/outline';
import type { Homecomings } from '@/world/city/homecoming';
import { Residents, villagePopulation } from './residents';
import { Studios } from './studios';
import { buildWaterwheel } from './waterwheel';
import { WheelWater } from '../effects/wheel-water';
import { TravelAltar } from './travel-altar';
import { npcBattles } from '../combat/npc-combat';
import { travelAltar } from '@/world/city/travel-altar';

/** Radians a second the waterwheel turns. */
const WHEEL_TURN = 0.45;

import { PavingHeight } from '@/world/city/paving-height';

export class CityScene implements GameScene {
  private readonly paving = new PavingHeight();
  readonly ref: { readonly kind: 'city'; readonly id: string };
  readonly name: string;
  /** Above all solid scenery, so flight can safely wait for streamed construction. */
  readonly clearFlightAbove: number;
  readonly root = new THREE.Group();
  readonly states: Uint8Array;
  private readonly texture: SurfaceStateTexture;
  private readonly material: THREE.ShaderMaterial;
  private readonly release: (() => void)[] = [];
  private readonly detail: CityDistrict[] = [];
  private readonly trees = new WildTrees(this.root);
  /** The mill's waterwheel, when a river runs through. */
  private wheel: THREE.Mesh | null = null;
  private wheelWater?: WheelWater;
  /** Coloured / total surfaces per city chunk, kept current from patches. */
  private readonly colored: number[];
  private readonly totals: number[];
  private coloredAll = 0;
  private celebrated = false;
  /** True when the saved states belonged to an older layout and were discarded. */
  readonly wasReset: boolean;
  // set while the town is put together over a few frames (see build); used once it is ready
  stains!: InkStains;
  tide!: InkTide;
  private studios!: Studios;
  private altar: TravelAltar | null = null;
  private erosion!: Erosion;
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
    const { states, stains, defeated, tide, reset } = cityStates(ctx.state, layout.id, layout);
    this.states = states;
    this.celebrated = ctx.state.cities.get(layout.id)?.completed ?? false;
    this.wasReset = reset;
    if (reset) ctx.events.emit('toast', { text: `${layout.name}的布局已更新，颜色进度已重置`, seconds: 6 });
    const chunks = layout.chunks * layout.chunks;
    this.colored = new Array<number>(chunks).fill(0);
    this.totals = new Array<number>(chunks).fill(0);
    layout.surfaces.forEach((info, i) => {
      this.totals[info.chunk]!++;
      if (isColored(states[i]!)) {
        this.colored[info.chunk]!++;
        this.coloredAll++;
      }
    });
    this.texture = new SurfaceStateTexture(this.states);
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
    const battles = npcBattles(ctx);
    for (const b of layout.buildings) {
      const point = (offset: number) => new THREE.Vector3(b.x + Math.sin(b.angle) * (b.hd + offset),
        b.base, b.z + Math.cos(b.angle) * (b.hd + offset));
      this.release.push(battles.addShelter(physics, point(0.85), point(-1.2)));
    }
    this.building = this.steps(stains, defeated, tide);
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
  private *steps(stains: Uint8Array, defeated: Uint8Array, tide: TideSave): Generator<void, void, void> {
    const { ctx, layout, states } = this;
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
      // Occupied or drained districts stay cold and dark: no chimney smoke until restored.
      const hearthsLit = () => (this.peaceful || this.completed) && this.progress(i) > 0.65;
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
    this.stains = new InkStains(ctx, layout, stains, this.material, this.root);
    yield;
    this.studios = new Studios(ctx, layout, states, (c) => this.progress(c), this.material, this.root, this.physics);
    this.erosion = new Erosion(ctx, layout, states, this);
    yield;
    this.monsters = new CityMonsters(ctx, layout, defeated, this.physics, this.root, this.material);
    yield;
    this.tide = new InkTide(ctx, layout, states, this, tide, this.root);

    this.release.push(
      ctx.events.on('patch:applied', ({ patch }) => {
        if (!('city' in patch) || patch.city !== layout.id) return;
        if (patch.kind === 'captureVillage') {
          this.celebrated = false;
          for (let i = 0; i < this.states.length; i++) this.sync(i, layout.square, i % 24 === 0, 6);
          if (ctx.scenes.active === this) ctx.events.emit('title', { text: `${layout.name}归入玄墨`,
            sub: ctx.state.infectedAt ? '祭坛化为墨池 · 留意附近的明澜守卫' : '祭坛已被占领 · 可清剿守军后修复' });
          return;
        }
        if (patch.kind === 'restoreAltar') {
          const origin = travelAltar(layout) ?? layout.square;
          for (let i = 0; i < this.states.length; i++) this.sync(i, origin, i % 12 === 0, 6);
          this.tide.clear();
          this.checkComplete();
          this.celebrate();
          return;
        }
        if (patch.kind === 'complete') { this.celebrate(); return; }
        let gained = false;
        if (patch.kind === 'restore' || patch.kind === 'paint' || patch.kind === 'drain')
          gained = this.sync(patch.surface);
        else if (patch.kind === 'defeat') {
          const origin = layout.monsters[patch.monster];
          for (let i = 0; i < this.states.length; i++) gained = this.sync(i, origin) || gained;
        } else return;
        if (gained) this.checkComplete();
      }),
    );
    if (travelAltar(layout)) this.altar = new TravelAltar(ctx, layout, this.physics, this.root);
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

  /** Overall coloured share; also tints roads and walls, which have no surface of their own. */
  progress(chunk?: number): number {
    if (chunk === undefined) return this.states.length ? this.coloredAll / this.states.length : 0;
    const total = this.totals[chunk] ?? 0;
    return total ? this.colored[chunk]! / total : 0;
  }

  get completed(): boolean {
    return this.ctx.state.cities.get(this.layout.id)?.completed ?? false;
  }

  get peaceful(): boolean {
    return this.ctx.state.cities.get(this.layout.id)?.peaceful ?? false;
  }

  /** Once every block has colour, the city is restored for good. */
  /** Bring one surface's counts and texture up to its saved state. Returns whether it gained
   * colour. A defeated guard starts a wash that reaches nearby surfaces first. */
  private sync(i: number, origin?: { x: number; z: number }, bloom = true, maxDelay = Infinity): boolean {
    if (this.texture.get(i) === this.states[i]) return false;
    const before = isColored(this.texture.get(i));
    const after = isColored(this.states[i]!);
    const s = this.layout.surfaces[i]!;
    if (before !== after) {
      const d = after ? 1 : -1;
      this.colored[s.chunk]! += d;
      this.coloredAll += d;
    }
    const y = groundAt(this.layout, s.x, s.z) + 2;
    if (before && !after && bloom) this.ctx.events.emit('paint:drained', { at: { x: s.x, y, z: s.z } });
    const delay = origin && before !== after ? Math.min(maxDelay, Math.hypot(s.x - origin.x, s.z - origin.z) / 20) : undefined;
    if (after && delay !== undefined && bloom)
      this.ctx.events.emit('paint:bloom', { at: { x: s.x, y, z: s.z }, color: s.color });
    this.texture.set(i, this.states[i]!, delay);
    return !before && after;
  }

  private checkComplete(): void {
    if (this.ctx.state.observing || this.peaceful) return;
    // this player's own restore: in a server world someone else may have finished the town
    if (this.completed && this.ctx.state.growth.milestones.includes(`city:${this.layout.id}:restored`)) return;
    if (!this.completed && !this.blocks().every((b) => b === 'colored' || b === 'thriving')) return;
    const hadGlider = this.ctx.state.inventory.glider;
    if (!this.ctx.apply({ kind: 'complete', city: this.layout.id }).ok) return;
    if (!hadGlider) this.ctx.events.emit('toast', { text: '得到纸飞机：在空中按住空格滑翔', seconds: 6 });
    this.celebrate();
  }

  private celebrate(): void {
    if (this.celebrated || !this.completed) return;
    this.celebrated = true;
    this.ctx.events.emit('title', { text: `${this.layout.name}归入明澜`,
      sub: this.ctx.state.infectedAt ? '墨池化为祭坛 · 明澜重新守护这里' : '祭坛恢复 · 留意附近的玄墨来袭' });
    this.ctx.events.emit('city:completed', { city: this.layout.id, name: this.layout.name });
  }

  spawnTideMonsters(chunk: number, from: number, onDefeat: () => void): void {
    this.monsters.spawnTide(chunk, from, onDefeat);
  }

  clearTideMonsters(): void {
    this.monsters.clearTide();
  }

  surfaceCount(chunk: number): number {
    return this.totals[chunk] ?? 0;
  }

  /** Every block's state, read from its share of colour. */
  blocks(): BlockState[] {
    const stockFrom = this.ctx.state.cities.get(this.layout.id)!.stockFrom;
    return this.totals.map((_, c) => blockState(this.progress(c), stockFrom[c]));
  }

  /** Which city chunk (0..chunks²-1) a position is in. */
  chunkAt(pos: Pick<THREE.Vector3, 'x' | 'z'>): number {
    const side = this.layout.chunks;
    const per = this.layout.size / side;
    const cx = Math.min(side - 1, Math.max(0, Math.floor((pos.x - this.layout.ox) / per)));
    const cz = Math.min(side - 1, Math.max(0, Math.floor((pos.z - this.layout.oz) / per)));
    return cz * side + cx;
  }

  pushInkCurtain(dt: number): void { this.tide.push(dt); }

  brushStop(eye: THREE.Vector3, forward: THREE.Vector3): number | null {
    return this.tide.curtainDistance(eye, forward);
  }

  /** Pick each district's level of detail by its distance from the camera. */
  updateDetail(camera: THREE.PerspectiveCamera, dt: number, arrival?: THREE.Vector3): boolean {
    this.texture.update(dt);
    // Cloth follows the rendered view even outside the guards' simulation radius.
    this.studios?.update(dt, camera);
    this.trees.update(arrival ?? camera.position);
    const detailed = updateDistricts(this.detail, arrival ?? camera.position, arrival ? 1 : camera.zoom);
    // the river turns the mill's wheel, downstream (the rivers run along z)
    if (this.wheel) {
      this.wheel.rotation.x = this.ctx.state.clock * WHEEL_TURN;
      this.wheelWater?.update(this.wheel.rotation.x, WHEEL_TURN, camera.position);
    }
    return detailed;
  }

  /** While the player is inside. In a server world only the town's keeper runs its erosion and
   * tide (everyone else sees their drains arrive as patches), so more players inside do not
   * drain it faster. */
  update(dt: number): void {
    this.stains.update();
    this.altar?.update(dt);
    const keeper = !this.ctx.net || this.ctx.net.keeps(this.layout.id);
    if (keeper && !this.peaceful && !this.completed) this.erosion.update(dt);
    this.monsters.update(dt);
    if (keeper && !this.peaceful) this.tide.update(dt);
  }

  /** While the player is just outside the wall: the guards stay awake; everything else (the
   * tide's timers, erosion) waits for them to come in. */
  updateOutside(dt: number): void {
    if (this.ready) {
      this.monsters.update(dt);
    }
  }

  dispose(): void {
    // A town left behind during flight must not finish building just to be destroyed.
    this.building?.return();
    this.building = null;
    this.stains?.dispose();
    this.studios?.dispose();
    this.altar?.dispose();
    this.tide?.dispose();
    this.monsters?.dispose();
    this.residents?.dispose();
    for (const r of this.release) r();
    this.physics.removeGroup(cityGroup(this.layout.id));
    for (const district of this.detail) district.dispose();
    this.trees.dispose();
    this.texture.dispose();
    this.material.dispose();
    disposeTree(this.root);
  }
}
