// The objective line: gathers the facts the rules need a few times a second and keeps the
// current text for the HUD. Lives in shell/ because it only reads the game; the rules
// themselves are in world/objectives.ts.
import { type GameContext, type System, sceneKey } from '@/game/types';
import { CityScene } from '@/systems/city/city-scene';
import type { SceneManager } from '@/systems/scenes/scene-manager';
import { peacefulVillage } from '@/world/state';
import { bearing, objective, villageControl, type Point, type Situation } from '@/world/objectives';
import { INFECTION_RADIUS, inInfectionArea } from '@/world/infection';
import { type Entrance, townDistance } from '@/world/wilderness/generator';
import { lesson } from './hints';
import { liberation } from '@/world/city/liberation';
import { travelAltar } from '@/world/city/travel-altar';
import { WildScene } from '@/systems/wilderness/wild-scene';
import { strongholdThreats } from '@/systems/combat/stronghold-threats';

/** How many times each lesson is added to the objective before the player is trusted with it. */
const LESSON_TIMES = 2;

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

  constructor(
    private readonly ctx: GameContext,
    private readonly scenes: SceneManager,
  ) {}

  update(dt: number): void {
    this.t -= dt;
    if (this.t > 0) return;
    this.t = 0.25;
    const o = this.ctx.state.observing
      ? { text: '', target: null, teach: undefined }
      : objective(this.situation());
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
    const { state, player, wilderness, cities } = this.ctx;
    const p = player.position;
    const drop =
      state.drop && sceneKey(state.drop.scene) === sceneKey(this.scenes.active.ref)
        ? { x: state.drop.x, z: state.drop.z, ink: state.drop.ink }
        : null;
    const base = {
      faction: state.infectedAt ? 'ink' as const : 'villager' as const,
      drop,
      visitedCity: state.cities.size > 0,
    };
    const scene = this.scenes.active;
    if (scene instanceof CityScene) {
      const l = scene.layout;
      const gate = l.gates[0]!;
      const altar = travelAltar(l);
      const saved = state.cities.get(l.id)!;
      const control = villageControl(scene);
      const defending = control.owner === base.faction;
      const assault = !defending && base.faction === 'ink';
      const progress = altar && !defending && !assault ? liberation(l, saved) : undefined;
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
          atCentre: !!altar && assault && inInfectionArea(altar, p),
          threat: altar && (defending || assault)
            ? strongholdThreats(this.ctx, scene.physics, altar, !!state.infectedAt, assault ? INFECTION_RADIUS : undefined)
            : undefined,
          name: l.name,
          completed: scene.completed,
          peaceful: scene.peaceful,
          gate: { x: l.ox + (gate.ix + 0.5) * l.cell, z: l.oz + (gate.iz + 0.5) * l.cell },
          nearestGuard,
          liberation: altar && progress ? { altar, ...progress } : undefined,
        },
      };
    }
    let e: Entrance | undefined;
    let best = Infinity;
    let peaceful = false;
    for (const candidate of wilderness.entrancesNear(p.x, p.z, 2)) {
      const d = townDistance(candidate, p.x, p.z);
      if (d >= best) continue;
      const completed = !!state.cities.get(candidate.cityId)?.completed;
      const safe = peacefulVillage(state, candidate.cityId);
      if (state.infectedAt ? !completed && !safe : completed || (base.visitedCity && safe)) continue;
      const layout = cities.byId(candidate.cityId);
      if (layout && !travelAltar(layout)) continue;
      e = candidate;
      peaceful = safe;
      best = d;
    }
    // the name and the gate come with the city's layout, worked out in the background; until
    // then, a temporary name and the middle of the wall the main gate is in
    const name = e ? (cities.nameOf(e) ?? '一座村庄') : '';
    const well = state.infectedAt && scene instanceof WildScene ? scene.nearbyInkWell() : null;
    return { ...base, scene: 'wild', nextCity: e ? { ...this.mainGate(e), name, peaceful } : null,
      nearbyWell: well ? { ...well, threat: strongholdThreats(this.ctx, scene.physics, well, true) } : undefined };
  }

  private mainGate(e: Entrance): { x: number; z: number } {
    const l = this.ctx.cities.byId(e.cityId);
    const g = l?.gates[0];
    if (l && g) return { x: l.ox + (g.ix + 0.5) * l.cell, z: l.oz + (g.iz + 0.5) * l.cell };
    const h = e.size / 2;
    const [dx, dz] = { px: [h, 0], nx: [-h, 0], pz: [0, h], nz: [0, -h] }[e.gate];
    return { x: e.x + dx!, z: e.z + dz! };
  }
}
