// Ink wells (world/wilderness/ink-wells.ts) in loaded chunks. A seeping well is a pool of
// glossy black ink in a ring of dark stones, its stain creeping out over the grass; its guards
// are among the chunk's monsters (WildMonsterCamps). With them down, "E 净化墨泉" cleanses it: it
// runs clear, flowers come up round the rim, and the colour comes back round it (the drain
// shader's uWells, set here for the cleansed wells near the player). A well whose town has its
// colour back is dry: a ring of stones round cracked ground.
import * as THREE from 'three';
import { color } from '@/content/palette';
import { TUNING } from '@/content/tuning';
import { ALWAYS_COLOR, GeometryBuilder } from '@/engine/render/geometry-builder';
import { MAX_WELLS, shared } from '@/engine/render/ink-material';
import type { GameContext } from '@/game/types';
import { wildMonsterBack } from '@/world/state';
import type { WildChunk } from '@/world/wilderness/chunk';
import {
  type InkWell,
  inkWellInChunk,
  inkWellsNearSteps,
  cachedInkWellsNear,
  wellGuards,
  inWellPool,
  WELL_POOL_RADIUS,
  wellSeeping,
} from '@/world/wilderness/ink-wells';
import { chunkSaturation } from '@/world/wilderness/wild-monsters';
import { WellGarrison } from './well-garrison';
import { BOULDER } from './stone-shape';
import { LandmarkBeacon } from '@/systems/landmark-beacon';
import { strongholdThreats } from '@/systems/combat/stronghold-threats';
import { defenceLabel } from '@/world/stronghold-status';

type Look = 'seeping' | 'clear' | 'dry';

const ROCK = BOULDER;
const DISC = new THREE.CircleGeometry(1, 18).rotateX(-Math.PI / 2);
const BALL = new THREE.SphereGeometry(1, 6, 4);
/** The pool's radius, metres. */
const POOL = WELL_POOL_RADIUS;
const BLOOMS = [color('pink'), color('yellow'), color('sky'), color('cream'), color('red')];

const roll = (seed: number, k: number): number => {
  const v = Math.sin(seed * 0.0001 + k * 12.9898) * 43758.5453;
  return v - Math.floor(v);
};

function buildWell(
  well: InkWell,
  look: Look,
  heightAt: (x: number, z: number) => number,
): THREE.BufferGeometry {
  const g = new GeometryBuilder();
  const m = new THREE.Matrix4();
  const q = new THREE.Quaternion();
  const level =
    Math.max(
      ...[0, 1, 2, 3, 4, 5].map((k) => heightAt(well.x + Math.cos(k) * POOL, well.z + Math.sin(k) * POOL)),
    ) + 0.06;
  // the pool: ink, clear water, or bare cracked earth
  const surface = look === 'seeping' ? color('ink') : look === 'clear' ? color('water') : color('rock');
  g.meshSmooth(
    DISC,
    m.compose(new THREE.Vector3(well.x, level, well.z), q.identity(), new THREE.Vector3(POOL, 1, POOL)),
    surface,
    look === 'seeping' ? ALWAYS_COLOR : undefined,
  );
  // a ring of stones, black with ink while it seeps
  const stones = 11;
  for (let i = 0; i < stones; i++) {
    const a = (i / stones) * Math.PI * 2 + roll(well.seed, i) * 0.3;
    const size = 0.22 + roll(well.seed, i + 20) * 0.28;
    const x = well.x + Math.cos(a) * (POOL + size * 0.3);
    const z = well.z + Math.sin(a) * (POOL + size * 0.3);
    q.setFromEuler(new THREE.Euler(roll(well.seed, i + 40), roll(well.seed, i + 60) * 6, 0));
    m.compose(
      new THREE.Vector3(x, heightAt(x, z) + size * 0.2, z),
      q,
      new THREE.Vector3(size * 1.2, size * 0.8, size),
    );
    g.meshSmooth(ROCK, m, look === 'seeping' ? color('charcoal') : color('rock'));
  }
  if (look === 'seeping') {
    // the stain creeping out from the pool in long tongues
    for (let i = 0; i < 7; i++) {
      const a = roll(well.seed, i + 80) * Math.PI * 2;
      const reach = 2.5 + roll(well.seed, i + 90) * 4;
      for (let k = 0; k < 3; k++) {
        const d = POOL + (reach * (k + 0.5)) / 3;
        const x = well.x + Math.cos(a) * d;
        const z = well.z + Math.sin(a) * d;
        const w = (1 - k / 3) * 0.9 + 0.3;
        q.setFromAxisAngle(new THREE.Vector3(0, 1, 0), -a);
        m.compose(
          new THREE.Vector3(x, heightAt(x, z) + 0.04, z),
          q,
          new THREE.Vector3(reach / 3 + 0.4, 1, w),
        );
        g.meshSmooth(DISC, m, color('ink'), ALWAYS_COLOR);
      }
    }
  } else if (look === 'clear') {
    // flowers come up round the rim
    for (let i = 0; i < 26; i++) {
      const a = roll(well.seed, i + 120) * Math.PI * 2;
      const d = POOL + 0.6 + roll(well.seed, i + 140) * 3.5;
      const x = well.x + Math.cos(a) * d;
      const z = well.z + Math.sin(a) * d;
      const y = heightAt(x, z);
      m.compose(new THREE.Vector3(x, y + 0.2, z), q.identity(), new THREE.Vector3(0.012, 0.2, 0.012));
      g.meshSmooth(BALL, m, color('green'));
      m.compose(new THREE.Vector3(x, y + 0.42, z), q.identity(), new THREE.Vector3(0.1, 0.06, 0.1));
      g.meshSmooth(BALL, m, BLOOMS[i % BLOOMS.length]!);
    }
  }
  return g.build();
}

interface Shown {
  readonly beacon: LandmarkBeacon;
  readonly well: InkWell;
  readonly mesh: THREE.Mesh;
  look: Look;
  garrison?: WellGarrison;
}

export class WildInkWells {
  private readonly shown = new Map<string, Shown>();
  private readonly release: () => void;
  private checkT = 0;
  private survey: Generator<void, InkWell[]> | null = null;
  private surveyNeeded = false;
  private surveyX = 0;
  private surveyZ = 0;

  constructor(
    private readonly ctx: GameContext,
    private readonly material: THREE.Material,
    private readonly root: THREE.Object3D,
  ) {
    // a well someone (here or elsewhere) cleansed runs clear at once
    this.release = ctx.events.on('patch:applied', ({ patch }) => {
      if (patch.kind === 'cleanse') this.refresh();
    });
  }

  /** How the land around a well is now. */
  private saturation(well: InkWell): number {
    return chunkSaturation(this.ctx.wilderness, well.cx, well.cz, (c) => this.ctx.cities.progress(c));
  }

  private lookOf(well: InkWell): Look {
    if (this.ctx.state.cleansed.has(well.id)) return 'clear';
    return wellSeeping(this.saturation(well)) ? 'seeping' : 'dry';
  }

  /** Guards still standing over a well. */
  private standing(well: InkWell): number {
    return wellGuards(this.ctx.wilderness, well, this.saturation(well)).filter((g) =>
      wildMonsterBack(this.ctx.state, g.id),
    ).length;
  }

  /** Show a loaded chunk's well, if it has one. Returns a function that removes it again. */
  add(chunk: WildChunk): () => void {
    const well = inkWellInChunk(this.ctx.wilderness, chunk.cx, chunk.cz);
    if (!well) return () => {};
    // none in or right by the arena: its guards are never put out there (wild-monster-camps.ts),
    // so it could never be cleansed
    const arena = this.ctx.arena?.site;
    if (arena && Math.hypot(well.x - arena.x, well.z - arena.z) < arena.radius + 35) return () => {};
    const look = this.lookOf(well);
    const mesh = new THREE.Mesh(buildWell(well, look, this.ctx.wilderness.heightAt), this.material);
    mesh.name = `ink-well:${well.id}`;
    const beacon = new LandmarkBeacon();
    beacon.root.position.set(well.x, well.y, well.z);
    beacon.setInk(true);
    beacon.root.visible = look === 'seeping';
    this.root.add(beacon.root);
    this.root.add(mesh);
    this.shown.set(well.id, { well, mesh, look, beacon });
    const off = this.ctx.interactions.add({
      availableToObserver: true,
      scene: 'wild',
      pos: new THREE.Vector3(well.x, well.y + 0.5, well.z),
      radius: TUNING.combat.wells.reach,
      label: () => this.label(well),
      activate: () => this.cleanse(well),
    });
    this.updateShader();
    return () => {
      off();
      beacon.dispose();
      this.shown.get(well.id)?.garrison?.dispose();
      mesh.geometry.dispose();
      mesh.removeFromParent();
      this.shown.delete(well.id);
      this.updateShader();
    };
  }

  /** HUD queries only loaded wells; never performs a new terrain survey. */
  nearby(): InkWell | null {
    const p = this.ctx.player.position;
    let best: InkWell | null = null, distance = 30;
    for (const { well, look } of this.shown.values()) {
      if (look !== 'seeping' || this.ctx.state.heldWells.has(well.id)) continue;
      const d = Math.hypot(well.x - p.x, well.z - p.z);
      if (d < distance) { best = well; distance = d; }
    }
    return best;
  }

  private guardLabel(well: InkWell): string {
    return defenceLabel('墨泉', strongholdThreats(this.ctx, this.ctx.scenes.active.physics, well, true));
  }

  private label(well: InkWell): string {
    const look = this.lookOf(well);
    if (this.ctx.state.heldWells.has(well.id)) return this.ctx.state.infectedAt ? '墨泉已被明澜封锁' : '明澜驻防 · 墨泉已封锁';
    if (look === 'seeping' && this.ctx.state.infectedAt) return this.guardLabel(well);
    if (look === 'clear') return '清泉：颜色回来了';
    if (look === 'dry') return '干涸的墨泉';
    const p = this.ctx.player.position;
    if (inWellPool(well, p.x, p.y, p.z)) return this.ctx.state.infectedAt ? '你已化为墨怪' : 'E 接受泉墨，化为墨怪';
    if (this.ctx.state.observing) return '进入泉心按 E，归入玄墨阵营';
    const n = this.standing(well);
    const W = TUNING.combat.wells;
    return n ? `墨泉：还有 ${n} 只墨怪守着` : `E 净化墨泉（墨 +${W.ink}，颜料 +${W.pigment}）`;
  }

  private cleanse(well: InkWell): void {
    if (this.ctx.state.infectedAt) return;
    if (this.lookOf(well) !== 'seeping') return;
    if (this.ctx.player.flying || !this.ctx.combat.alive || this.ctx.arena?.inside) return;
    const p = this.ctx.player.position;
    if (inWellPool(well, p.x, p.y, p.z)) {
      const result = this.ctx.apply({ kind: 'enterInkWell', well: well.id });
      this.ctx.events.emit('toast', { text: result.ok ? '泉墨漫过身体，你化为了墨怪' : result.reason });
      return;
    }
    if (this.ctx.state.observing) return;
    const r = this.ctx.apply({ kind: 'cleanse', well: well.id });
    if (!r.ok) {
      this.ctx.events.emit('toast', { text: r.reason });
      return;
    }
    for (let k = 0; k < 6; k++) {
      const a = (k / 6) * Math.PI * 2;
      this.ctx.events.emit('paint:bloom', {
        at: { x: well.x + Math.cos(a) * 2.5, y: well.y + 0.6, z: well.z + Math.sin(a) * 2.5 },
        color: BLOOMS[k % BLOOMS.length]!,
      });
    }
    this.ctx.events.emit('toast', { text: '墨泉净化了，颜色回到了这片土地', seconds: 5 });
  }

  /** Rebuild any well whose look has changed (cleansed, or dried up as its town got colour). */
  private refresh(): void {
    for (const s of this.shown.values()) {
      const look = this.lookOf(s.well);
      if (look === s.look) continue;
      s.look = look;
      s.beacon.root.visible = look === 'seeping';
      s.mesh.geometry.dispose();
      s.mesh.geometry = buildWell(s.well, look, this.ctx.wilderness.heightAt);
    }
    this.updateShader();
  }

  /** Tell the drain shader where the cleansed wells near the player are. */
  private updateShader(): void {
    this.surveyNeeded = true;
    this.writeShader();
  }

  private writeShader(): void {
    const p = this.ctx.player.position;
    const clear = cachedInkWellsNear(this.ctx.wilderness, p.x, p.z, 500, this.ctx.state.cleansed)
      .sort((a, b) => Math.hypot(a.x - p.x, a.z - p.z) - Math.hypot(b.x - p.x, b.z - p.z))
      .slice(0, MAX_WELLS);
    clear.forEach((w, i) => shared.uWells.value[i]!.set(w.x, w.z, TUNING.combat.wells.bloom, 0));
    shared.uWellCount.value = clear.length;
  }

  /** Saved colour must be ready before leaving the initial loading screen. */
  *prepare(at: THREE.Vector3Like): Generator<void, void> {
    yield* inkWellsNearSteps(this.ctx.wilderness, at.x, at.z, 500, this.ctx.state.cleansed);
    this.writeShader();
  }

  private advanceSurvey(): void {
    const p = this.ctx.player.position;
    if (this.survey && Math.hypot(p.x - this.surveyX, p.z - this.surveyZ) > 250) {
      this.survey.return([]);
      this.survey = null;
      this.surveyNeeded = true;
    }
    if (!this.survey && this.surveyNeeded) {
      this.surveyNeeded = false;
      this.surveyX = p.x;
      this.surveyZ = p.z;
      this.survey = inkWellsNearSteps(this.ctx.wilderness, p.x, p.z, 500, this.ctx.state.cleansed);
    }
    const until = performance.now() + 2;
    while (this.survey) {
      if (this.survey.next().done) {
        this.survey = null;
        this.writeShader();
      }
      if (performance.now() >= until) break;
    }
  }

  update(dt: number): void {
    this.advanceSurvey();
    const player = this.ctx.player.position;
    for (const s of this.shown.values()) {
      const nearby = Math.hypot(player.x - s.well.x, player.z - s.well.z) < 100;
      s.beacon.root.visible = s.look === 'seeping';
      if (nearby && this.ctx.state.heldWells.has(s.well.id)) {
        s.garrison ??= new WellGarrison(this.ctx, this.root, s.well);
        s.garrison.update(dt);
      } else if (s.garrison) {
        s.garrison.dispose();
        s.garrison = undefined;
      }
    }
    this.checkT -= dt;
    if (this.checkT > 0) return;
    this.checkT = 1;
    this.refresh();
    // the first time one comes into view, say what it is
    const p = this.ctx.player.position;
    for (const s of this.shown.values())
      if (!this.ctx.state.heldWells.has(s.well.id) && s.look === 'seeping' && Math.hypot(s.well.x - p.x, s.well.z - p.z) < 30)
        this.ctx.events.emit('toast', {
          text: this.ctx.state.infectedAt ? this.guardLabel(s.well) : '进入泉心按 E 可化为墨怪。想让土地恢复颜色，可以击败守泉墨怪后在岸边按 E 净化。',
          seconds: 7,
          once: this.ctx.state.infectedAt ? 'ink-well:defend' : 'ink-well:visitor',
        });
  }

  dispose(): void {
    this.survey?.return([]);
    this.survey = null;
    this.surveyNeeded = false;
    this.release();
    for (const s of this.shown.values()) {
      s.mesh.geometry.dispose();
      s.garrison?.dispose();
      s.beacon.dispose();
      s.mesh.removeFromParent();
    }
    this.shown.clear();
    shared.uWellCount.value = 0;
  }
}
