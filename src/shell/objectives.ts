// The objective line: gathers the facts the rules need a few times a second and keeps the
// current text for the HUD. Lives in shell/ because it only reads the game; the rules
// themselves are in world/objectives.ts.
import { type GameContext, type System, sceneKey } from '@/game/types';
import { CityScene } from '@/systems/city/city-scene';
import type { SceneManager } from '@/systems/scenes/scene-manager';
import { peacefulVillage } from '@/world/state';
import { bearing, objective, unseenSide, villageControl, type ContinentProgress, type Point, type Situation } from '@/world/objectives';
import { TUNING } from '@/content/tuning';
import { CONTINENTS } from '@/world/planet/geography';
import { INFECTION_RADIUS, inInfectionArea } from '@/world/infection';
import { type Entrance, townDistance } from '@/world/wilderness/generator';
import {
  clearTravellerSights,
  lesson,
  loadInkCaptures,
  loadInkOnboardingDone,
  loadRealmProgress,
  loadTravellerSights,
  recordInkCapture,
  removeInkCapture,
  saveInkOnboardingDone,
  saveTravellerSights,
} from './hints';
import { isDeepWell } from '@/world/wilderness/realm-sites';
import { liberation } from '@/world/city/liberation';
import { travelAltar } from '@/world/city/travel-altar';
import type { CityLayout } from '@/world/city/layout';
import { WildScene } from '@/systems/wilderness/wild-scene';
import { strongholdThreats } from '@/systems/combat/stronghold-threats';

/** How many times each lesson is added to the objective before the player is trusted with it. */
const LESSON_TIMES = 2;
/** Metres from an altar, ink pool or well at which a traveller has seen it. */
const SIGHT_RADIUS = 12;

/** Stable per-continent village milestone target (avoids shifting denominator while moving). */
const CONTINENT_GOAL = 3;

export class ObjectiveSystem implements System {
  readonly id = 'objectives';
  /** The line the HUD shows. */
  text = '';
  /** Seconds of play when the objective itself (not its distance) last changed. */
  changedAt = -Infinity;
  private t = 0;
  private last = '';
  /** The lesson to add to the current objective, decided once when it appears. */
  private teach = '';
  private lessonId?: string;
  private lastScene = '';
  /** What this traveller has stood beside, remembered per world across reloads until they choose. */
  private sights?: { altar: boolean; ink: boolean };
  private sightsKey?: string;

  private escapeFrom?: CityScene;
  private firstInkVillage = false;
  private notedFirstBattle = false;
  private notedFirstInkKill = false;
  private readonly releases: (() => void)[] = [];

  constructor(
    private readonly ctx: GameContext,
    private readonly scenes: SceneManager,
  ) {
    const worldKey = `${ctx.state.id}:${ctx.state.seed}`;
    this.firstInkVillage = loadInkOnboardingDone(worldKey) || (ctx.state.infectedAt?.kills ?? 0) >= 6;
    this.notedFirstBattle = ctx.state.growth.xp > 0 || ctx.state.cleansed.size > 0;
    this.notedFirstInkKill = (ctx.state.infectedAt?.kills ?? 0) > 0;
    this.releases.push(
      ctx.events.on('player:joinedFaction', ({ faction }) => {
        const scene = scenes.active;
        if (scene instanceof CityScene && villageControl(scene).owner !== faction) this.escapeFrom = scene;
        this.t = 0;
      }),
      ctx.events.on('city:completed', ({ city, owner, outcome }) => {
        const key = `${this.ctx.state.id}:${this.ctx.state.seed}`;
        if (owner === 'ink' && outcome === 'victory') {
          this.firstInkVillage = true;
          saveInkOnboardingDone(key);
          recordInkCapture(key, city);
        } else if (owner === 'villager') {
          removeInkCapture(key, city);
        }
        this.t = 0;
      }),
    );
  }

  dispose(): void {
    for (const off of this.releases) off();
  }

  update(dt: number): void {
    if (this.escapeFrom && (this.scenes.active !== this.escapeFrom || !this.ctx.combat.alive)) {
      this.escapeFrom = undefined;
      this.t = 0;
    }
    this.t -= dt;
    if (this.t > 0) return;
    this.t = 0.25;
    const o = objective(this.situation());
    const location = sceneKey(this.scenes.active.ref);
    if (o.text !== this.last || location !== this.lastScene) {
      this.last = o.text;
      this.lastScene = location;
      this.changedAt = this.ctx.state.clock;
    }
    // Progress counters can change several times during a single lesson.
    if (o.teach?.id !== this.lessonId) {
      this.lessonId = o.teach?.id;
      this.teach = o.teach && lesson(`goal:${o.teach.id}`, LESSON_TIMES) ? o.teach.text : '';
    }
    const line = this.teach ? `${o.text}（${this.teach}）` : o.text;
    if (!o.target) {
      this.text = line;
      return;
    }
    const { player } = this.ctx;
    const b = bearing({ x: player.position.x, z: player.position.z }, player.yaw, o.target);
    this.text = b.metres < 6 ? line : `${line}　${b.arrow} ${b.metres} 米`;
  }

  private situation(): Situation {
    const { state, player, cities } = this.ctx;
    const p = player.position;
    const drop =
      state.drop && sceneKey(state.drop.scene) === sceneKey(this.scenes.active.ref)
        ? { x: state.drop.x, z: state.drop.z, ink: state.drop.ink }
        : null;
    const scene = this.scenes.active;
    const sightsKey = `${state.id}:${state.seed}`;
    let traveller: { altar: boolean; ink: boolean } | undefined;
    if (state.observing) {
      traveller = this.look(scene, sightsKey);
    } else if (this.sights) {
      this.sights = undefined;
      this.sightsKey = undefined;
      clearTravellerSights(sightsKey);
    }
    const wanted = traveller && unseenSide(traveller);
    const firstBattle = state.growth.xp > 0 || state.cleansed.size > 0;
    const firstVillage =
      state.inventory.glider ||
      state.growth.milestones.some((m) => m.startsWith('city:') && m.endsWith(':restored'));
    const firstInkKill = (state.infectedAt?.kills ?? 0) > 0;
    if (!state.observing && !state.infectedAt && firstBattle && !this.notedFirstBattle) {
      this.notedFirstBattle = true;
      if (!firstVillage)
        this.ctx.events.emit('toast', {
          text: '初试身手完成 · 前往附近被墨漫过的村子修好祭坛，可解锁纸飞机滑翔',
          seconds: 5,
        });
    }
    if (!state.observing && state.infectedAt && firstInkKill && !this.notedFirstInkKill) {
      this.notedFirstInkKill = true;
      if (!this.firstInkVillage)
        this.ctx.events.emit('toast', {
          text: '初试身手完成 · 前往明澜村落击倒祭坛守卫，夺下第一座墨池',
          seconds: 5,
        });
    }
    let nearestMonster: Point | null = null;
    if (!state.observing && !state.infectedAt && !firstBattle && scene instanceof WildScene) {
      let best = 120 * 120;
      for (const m of scene.monsters.group.living()) {
        const d = (m.x - p.x) ** 2 + (m.z - p.z) ** 2;
        if (d < best) {
          best = d;
          nearestMonster = m;
        }
      }
    }
    const realms = loadRealmProgress(sightsKey);
    const clearedAnyRealm = Object.values(realms).some((r) => r.cleared);
    const firstDone = state.infectedAt ? this.firstInkVillage : firstVillage;
    const continent = !state.observing ? this.continentProgress(p.x, p.z, sightsKey) : undefined;
    const trackingRealm = this.ctx.dungeons?.tracking === true;
    const base = {
      faction: state.infectedAt ? 'ink' as const : 'villager' as const,
      traveller,
      continent,
      wellEchoHint: !state.observing && firstDone && !clearedAnyRealm && !trackingRealm,
      onboarding: state.observing
        ? undefined
        : {
            firstBattle,
            firstVillage,
            unspentPoints: state.growth.points > 0,
            nearestMonster,
            firstInkKill,
            firstInkVillage: this.firstInkVillage,
          },
      drop: traveller ? null : drop,
      visitedCity: state.cities.size > 0,
    };
    if (scene instanceof CityScene) {
      const l = scene.layout;
      const altar = travelAltar(l);
      const saved = state.cities.get(l.id)!;
      const control = villageControl(scene);
      const defending = control.owner === base.faction;
      if (defending) this.escapeFrom = undefined;
      const escaping = this.escapeFrom === scene;
      const assault = !defending && base.faction === 'ink';
      const progress = altar && !defending && !assault ? liberation(l, saved) : undefined;
      const outside =
        !escaping && l.gates.length > 1
          ? this.nextVillage(p.x, p.z, traveller, wanted, base.visitedCity || !firstVillage, l.id)
          : null;
      let nearestGuard: Point | null = null;
      if (progress && !progress.unlocked) {
        let best = Infinity;
        for (const guard of scene.monsters.group.living('stronghold')) {
          const d = (guard.x - p.x) ** 2 + (guard.z - p.z) ** 2;
          if (d < best) {
            nearestGuard = guard;
            best = d;
          }
        }
      }
      return {
        ...base,
        scene: 'city',
        nextCity: null,
        city: {
          altar,
          well: l.square,
          deepWell: isDeepWell(l.seed),
          atCentre: !!altar && assault && inInfectionArea(altar, p),
          threat: altar && (defending || assault)
            ? strongholdThreats(this.ctx, scene.physics, altar, !!state.infectedAt, assault ? INFECTION_RADIUS : undefined)
            : undefined,
          name: l.name,
          completed: scene.completed,
          peaceful: scene.peaceful,
          escaping,
          gate: this.exitGate(l, p, outside?.entrance),
          nearestGuard,
          liberation: altar && progress ? { altar, ...progress } : undefined,
        },
      };
    }
    const next = this.nextVillage(p.x, p.z, traveller, wanted, base.visitedCity || (!state.observing && !firstVillage));
    // the name and the gates come with the city's layout, worked out in the background; until
    // then, fall back to the middle of the main-gate wall
    const name = next ? (cities.nameOf(next.entrance) ?? (traveller ? '' : '一座村庄')) : '';
    const well = state.infectedAt && scene instanceof WildScene ? scene.nearbyInkWell() : null;
    return {
      ...base,
      scene: 'wild',
      nextCity: next ? { ...this.entryGate(next.entrance, p), name, peaceful: next.peaceful } : null,
      nearbyWell: well ? { ...well, threat: strongholdThreats(this.ctx, scene.physics, well, true) } : undefined,
    };
  }

  private continentProgress(x: number, z: number, worldKey: string): ContinentProgress | undefined {
    const { state, wilderness } = this.ctx;
    const planet = wilderness.planet;
    if (!planet) return undefined;
    const current = planet.region(x, z);
    if (!current) return undefined;
    // Count only villages genuinely restored (villager) or captured by the player (ink),
    // never unvisited or naturally occupied villages.
    const cellSize = TUNING.world.chunkSize;
    let owned = 0;
    if (state.infectedAt) {
      for (const id of loadInkCaptures(worldKey)) {
        const saved = state.cities.get(id);
        if (saved && (saved.completed || saved.peaceful)) continue;
        const m = /^c(-?\d+)_(-?\d+)$/.exec(id);
        if (!m) continue;
        const cx = (Number(m[1]) + 0.5) * cellSize;
        const cz = (Number(m[2]) + 0.5) * cellSize;
        if (planet.region(cx, cz)?.name === current.name) owned++;
      }
    } else {
      for (const [id, saved] of state.cities) {
        if (!saved.completed) continue;
        const m = /^c(-?\d+)_(-?\d+)$/.exec(id);
        if (!m) continue;
        const cx = (Number(m[1]) + 0.5) * cellSize;
        const cz = (Number(m[2]) + 0.5) * cellSize;
        if (planet.region(cx, cz)?.name === current.name) owned++;
      }
    }
    const idx = CONTINENTS.findIndex((c) => c.name === current.name);
    const nextContinent = idx >= 0 ? CONTINENTS[(idx + 1) % CONTINENTS.length]?.name : undefined;
    return { name: current.name, owned, goal: CONTINENT_GOAL, nextContinent };
  }

  private nextVillage(
    x: number,
    z: number,
    traveller: { altar: boolean; ink: boolean } | undefined,
    wanted: 'villager' | 'ink' | null | undefined,
    visitedCity: boolean,
    excludeId?: string,
  ): { entrance: Entrance; peaceful: boolean } | null {
    if (traveller && !wanted) return null;
    const { state, wilderness, cities } = this.ctx;
    let e: Entrance | undefined;
    let best = Infinity;
    let peaceful = false;
    // A traveller is shown further afield: the nearest village of the other side can be a long walk.
    for (const candidate of wilderness.entrancesNear(x, z, wanted ? 3 : 2)) {
      if (candidate.cityId === excludeId) continue;
      const d = townDistance(candidate, x, z);
      if (d >= best) continue;
      const completed = !!state.cities.get(candidate.cityId)?.completed;
      const safe = peacefulVillage(state, candidate.cityId);
      if (wanted) {
        if ((completed || safe) !== (wanted === 'villager')) continue;
      } else if (state.infectedAt ? !completed && !safe : completed || (visitedCity && safe)) continue;
      const layout = cities.byId(candidate.cityId);
      if (layout && !travelAltar(layout)) continue;
      e = candidate;
      peaceful = safe;
      best = d;
    }
    return e ? { entrance: e, peaceful } : null;
  }

  /** Notes what the traveller is standing beside, and returns everything seen so far. */
  private look(scene: SceneManager['active'], key: string): { altar: boolean; ink: boolean } {
    if (!this.sights || this.sightsKey !== key) {
      this.sights = loadTravellerSights(key);
      this.sightsKey = key;
    }
    const beforeAltar = this.sights.altar;
    const beforeInk = this.sights.ink;
    const p = this.ctx.player.position;
    if (scene instanceof CityScene) {
      const altar = travelAltar(scene.layout);
      if (altar && Math.hypot(altar.x - p.x, altar.z - p.z) <= SIGHT_RADIUS) {
        if (villageControl(scene).owner === 'ink') this.sights.ink = true;
        else this.sights.altar = true;
      }
    } else if (scene instanceof WildScene) {
      const well = scene.nearbyInkWell();
      if (well && Math.hypot(well.x - p.x, well.z - p.z) <= SIGHT_RADIUS) this.sights.ink = true;
    }
    if (this.sights.altar !== beforeAltar || this.sights.ink !== beforeInk)
      saveTravellerSights(key, this.sights);
    return this.sights;
  }

  /** Gate of `layout` that gives the shortest walk out toward `toward`, or nearest to `from`. */
  private exitGate(layout: CityLayout, from: Point, toward?: Point): Point {
    let best = layout.gates[0]!;
    let cost = Infinity;
    for (const g of layout.gates) {
      const gx = layout.ox + (g.ix + 0.5) * layout.cell;
      const gz = layout.oz + (g.iz + 0.5) * layout.cell;
      const c = Math.hypot(gx - from.x, gz - from.z) + (toward ? Math.hypot(gx - toward.x, gz - toward.z) : 0);
      if (c < cost) {
        best = g;
        cost = c;
      }
    }
    return { x: layout.ox + (best.ix + 0.5) * layout.cell, z: layout.oz + (best.iz + 0.5) * layout.cell };
  }

  /** Nearest loaded gate of `e` from `from`, or the middle of its main-gate wall before layout arrives. */
  private entryGate(e: Entrance, from: Point): Point {
    const l = this.ctx.cities.byId(e.cityId);
    if (l && l.gates.length) return this.exitGate(l, from);
    const h = e.size / 2;
    const [dx, dz] = { px: [h, 0], nx: [-h, 0], pz: [0, h], nz: [0, -h] }[e.gate];
    return { x: e.x + dx!, z: e.z + dz! };
  }
}
