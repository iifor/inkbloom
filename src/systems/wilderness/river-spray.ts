import type { GameContext } from '@/game/types';
import { footContact } from '@/systems/player/footfall';
import { springSurfaceAt } from '@/systems/player/surface-contact';
import { TUNING } from '@/content/tuning';
import { pathsOf } from '@/world/wilderness/paths';
import { hashAt, unit } from '@/world/math/hash';
import { smoothstep } from '@/world/math/noise';
import { waterCurrentsOf } from '@/world/wilderness/water-current';
import { WATER_LEVEL } from '@/world/wilderness/water-level';
import { BANK_CREST_PHASE, BANK_LAP_RATE, bankWavePhase } from '@/world/wilderness/water-waves';

interface Breaker {
  x: number;
  z: number;
  dx: number;
  dz: number;
  strength: number;
  phaseOffset: number;
  bankNormal?: { x: number; z: number };
}

type SpraySite = Breaker & { phase: number };
type SurveyTile = { bank: Breaker[]; channel?: Breaker };

const STEP = 4;
const RANGE = 22;
const SURVEY_RADIUS = RANGE + 6;
const GRID_EDGES = [[STEP, 0], [0, STEP]] as const;
const CACHE_LIMIT = 2048;

function phaseAt(site: Breaker, clock: number): number {
  const phase = clock + site.phaseOffset;
  return phase - Math.floor(phase);
}

/** Keep the shoreline's own emitters even when the middle of the river is faster. */
function nearestBreakers(sites: Breaker[], x: number, z: number, limit: number): Breaker[] {
  const ranked = sites.map((site) => ({ site, score: site.strength - Math.hypot(site.x - x, site.z - z) * 0.025 }));
  const selected: Breaker[] = [];
  for (const { site } of ranked.sort((a, b) => b.score - a.score)) {
    if (selected.some((other) => Math.hypot(other.x - site.x, other.z - site.z) < 3.0)) continue;
    selected.push(site);
    if (selected.length === limit) break;
  }
  return selected;
}

/** Local breaking crests, with the same survey and clock as the moving water. */
export class RiverSpray {
  private ringIn = 0;
  private kickIn = 0;
  private kickSide = 1;
  private sites: SpraySite[] = [];
  private readonly heights = new Map<string, number>();
  private readonly tiles = new Map<string, SurveyTile>();
  private cellX = NaN;
  private cellZ = NaN;
  private surveying: Generator<void, void> | null = null;

  constructor(private readonly ctx: GameContext) {}

  private bankSite(wetX: number, wetZ: number, dryX: number, dryZ: number): Breaker | undefined {
    const world = this.ctx.wilderness;
    const field = waterCurrentsOf(world);
    // Follow the terrain between the wet and dry samples to put the burst at their boundary.
    let wet = 0, dry = 1;
    const ax = dryX - wetX, az = dryZ - wetZ;
    for (let i = 0; i < 5; i++) {
      const mid = (wet + dry) * 0.5;
      if (world.heightAt(wetX + ax * mid, wetZ + az * mid) < WATER_LEVEL) wet = mid;
      else dry = mid;
    }
    let launch = Math.max(0, wet - 0.065);
    if (world.heightAt(wetX + ax * launch, wetZ + az * launch) >= WATER_LEVEL) launch = wet;
    const x = wetX + ax * launch;
    const z = wetZ + az * launch;
    const bx = world.heightAt(x + 0.6, z) - world.heightAt(x - 0.6, z);
    const bz = world.heightAt(x, z + 0.6) - world.heightAt(x, z - 0.6);
    const slope = Math.hypot(bx, bz);
    const bankNormal = slope > 0.025 && bx * ax + bz * az > 0
      ? { x: bx / slope, z: bz / slope }
      : { x: ax / STEP, z: az / STEP };
    const v = field.surfaceAt(wetX, wetZ);
    const inward = field.surfaceAt(x - bankNormal.x * 3.2, z - bankNormal.z * 3.2);
    const flow = Math.hypot(v.x, v.z) > Math.hypot(inward.x, inward.z) ? v : inward;
    const speed = Math.hypot(flow.x, flow.z);
    if (speed < 0.07) return undefined;
    const strength = 0.28 + smoothstep(0.07, 1.35, speed) * 0.60;
    return { x, z, dx: flow.x, dz: flow.z, strength, bankNormal, phaseOffset: bankWavePhase(x, z, 0) };
  }

  private gridHeight(x: number, z: number): number {
    const key = `${x},${z}`;
    const cached = this.heights.get(key);
    if (cached !== undefined) return cached;
    const height = this.ctx.wilderness.heightAt(x, z);
    this.heights.set(key, height);
    return height;
  }

  private surveyTile(gx: number, gz: number): SurveyTile {
    const key = `${gx},${gz}`;
    const cached = this.tiles.get(key);
    if (cached) return cached;
    const world = this.ctx.wilderness;
    const tile: SurveyTile = { bank: [] };
    const wet = this.gridHeight(gx, gz) < WATER_LEVEL;
    for (const [offsetX, offsetZ] of GRID_EDGES) {
      const x = gx + offsetX, z = gz + offsetZ;
      if (wet === (this.gridHeight(x, z) < WATER_LEVEL)) continue;
      const site = wet ? this.bankSite(gx, gz, x, z) : this.bankSite(x, z, gx, gz);
      if (site) tile.bank.push(site);
    }
    const x = gx + (unit(hashAt(world.seed, 'spray-x', gx, gz)) - 0.5) * STEP;
    const z = gz + (unit(hashAt(world.seed, 'spray-z', gx, gz)) - 0.5) * STEP;
    const depth = WATER_LEVEL - world.heightAt(x, z);
    if (depth >= 0.58 && depth <= 2.1) {
      const v = waterCurrentsOf(world).at(x, z);
      const strength = smoothstep(1.25, 2.7, Math.hypot(v.x, v.z)) * 0.73;
      if (strength >= 0.16) tile.channel = { x, z, dx: v.x, dz: v.z, strength, phaseOffset: bankWavePhase(x, z, 0) };
    }
    this.tiles.set(key, tile);
    return tile;
  }

  private *survey(cx: number, cz: number): Generator<void, void> {
    // Shoreline heights can trigger road earthworks too. Include jittered sites,
    // bank normals and their interpolation corners in the cooperative survey.
    const pad = SURVEY_RADIUS + STEP + TUNING.world.cellSize;
    yield* pathsOf(this.ctx.wilderness).prepareGround(cx - pad, cz - pad, cx + pad, cz + pad);
    const bank: Breaker[] = [];
    const channel: Breaker[] = [];
    for (let z = cz - SURVEY_RADIUS; z < cz + SURVEY_RADIUS; z += STEP) {
      for (let x = cx - SURVEY_RADIUS; x < cx + SURVEY_RADIUS; x += STEP) {
        const tile = this.surveyTile(x, z);
        bank.push(...tile.bank);
        if (tile.channel) channel.push(tile.channel);
      }
      yield;
    }
    // Evict old cells incrementally so long walks do not invalidate the current survey.
    while (this.tiles.size > CACHE_LIMIT) this.tiles.delete(this.tiles.keys().next().value!);
    while (this.heights.size > CACHE_LIMIT) this.heights.delete(this.heights.keys().next().value!);
    const clock = performance.now() / 1000 * BANK_LAP_RATE;
    this.sites = [...nearestBreakers(bank, cx, cz, 6), ...nearestBreakers(channel, cx, cz, 4)]
      .map((site) => ({ ...site, phase: phaseAt(site, clock) }));
  }

  update(): void {
    const { x, z } = this.ctx.player.position;
    const cx = Math.round(x / 8) * 8, cz = Math.round(z / 8) * 8;
    if (this.surveying && Math.hypot(cx - this.cellX, cz - this.cellZ) > SURVEY_RADIUS) {
      this.surveying.return();
      this.surveying = null;
    }
    if (!this.surveying && (cx !== this.cellX || cz !== this.cellZ)) {
      this.cellX = cx;
      this.cellZ = cz;
      this.surveying = this.survey(cx, cz);
    }
    const until = performance.now() + 1;
    while (this.surveying) {
      if (this.surveying.next().done) this.surveying = null;
      if (performance.now() >= until) break;
    }
    const clock = performance.now() / 1000 * BANK_LAP_RATE;
    for (const site of this.sites) {
      const phase = phaseAt(site, clock);
      const trigger = site.bankNormal ? BANK_CREST_PHASE - 0.08 : 0.68;
      if (site.phase < trigger && phase >= trigger && Math.hypot(x - site.x, z - site.z) < RANGE)
        this.ctx.renderer.waterSplash(site.x, site.z, site.strength, site.dx, site.dz, site.bankNormal);
      site.phase = phase;
    }
  }

  /** A single moving foot sends out one ring and a short fan of droplets. */
  footstep(side: number): void {
    const { player, renderer, wilderness } = this.ctx;
    if (player.waterMode === 'swimming' || player.flying || player.pilotBoat) return;
    const p = player.position;
    const yaw = player.walkYaw;
    const point = footContact(p, yaw, side);
    const pool = player.waterMode === 'dry' ? springSurfaceAt(this.ctx, p.x, p.y, p.z) : undefined;
    if (player.waterMode !== 'wading' && pool === undefined) return;
    // At the rim a foot may fall outside the pool. Keep the ring on the wet side.
    const outside = pool === undefined
      ? wilderness.heightAt(point.x, point.z) >= WATER_LEVEL
      : springSurfaceAt(this.ctx, point.x, p.y, point.z) === undefined;
    const { x, z } = outside ? p : point;
    const flow = pool === undefined ? waterCurrentsOf(wilderness).at(x, z) : undefined;
    const speed = Math.min(1, player.speed / 4.5);
    const sideKick = (side ? 1 : -1) * 0.36;
    const kick = 0.24 + 0.36 * speed;
    const vx = (flow?.x ?? 0) + Math.sin(yaw) * kick + Math.cos(yaw) * sideKick;
    const vz = (flow?.z ?? 0) + Math.cos(yaw) * kick - Math.sin(yaw) * sideKick;
    renderer.ripple(x, z, true, 0.49 + speed * 0.34, pool);
    const splash = pool === undefined ? 0.31 + speed * 0.36 : 0.20 + speed * 0.34;
    renderer.waterSplash(x, z, splash, vx, vz, undefined, pool);
    this.ringIn = 1.1;
  }

  /** Continuous displacement is independent of hand splashes and model loading. */
  playerWake(dt: number, dx: number, dz: number): void {
    const { player, renderer, wilderness } = this.ctx;
    const { x, z } = player.position;
    if (player.waterMode === 'dry' || !this.ctx.combat.alive) {
      this.ringIn = this.kickIn = 0;
      return;
    }
    const swim = player.waterMode === 'swimming';
    const moving = player.speed > 0.25;
    // Walking rings are emitted by footstep(), never by a second timer.
    if (!swim && moving) {
      this.ringIn = 1.1;
      return;
    }
    this.ringIn -= dt;
    if (this.ringIn <= 0) {
      renderer.ripple(x, z, true, moving ? 0.32 : 0.36);
      this.ringIn = moving ? 0.72 : 1.1;
    }
    if (!swim) return;
    const flow = waterCurrentsOf(wilderness).at(x, z);
    const distance = Math.hypot(dx, dz);
    const valid = distance > 0.0001 && distance < 2;
    const fx = valid ? dx / distance : -Math.sin(player.walkYaw);
    const fz = valid ? dz / distance : -Math.cos(player.walkYaw);
    renderer.swimmerWake(x, z, fx * player.speed, fz * player.speed, flow.x, flow.z);
    // A small alternating kick behind the hips, drifting with the water.
    this.kickIn -= dt;
    if (moving && this.kickIn <= 0) {
      const power = Math.min(1, player.speed / TUNING.player.swimSpeed);
      const side = (this.kickSide *= -1) * 0.13;
      const px = x - 0.48 * fx - side * fz, pz = z - 0.48 * fz + side * fx;
      if (wilderness.heightAt(px, pz) < WATER_LEVEL - 0.04)
        renderer.waterSplash(px, pz, 0.19 + power * 0.22, flow.x - fx * 0.65, flow.z - fz * 0.65);
      this.kickIn = 0.48 - 0.23 * power;
    }
  }

  land(x: number, z: number, strength: number, surfaceY?: number): void {
    this.ringIn = 1.1;
    if (surfaceY === undefined) return this.impact(x, z, strength);
    this.ctx.renderer.ripple(x, z, true, strength, surfaceY);
    this.ctx.renderer.waterSplash(x, z, strength, 0, 0, undefined, surfaceY);
  }

  impact(x: number, z: number, strength: number): void {
    if (this.ctx.wilderness.heightAt(x, z) >= WATER_LEVEL - 0.04) return;
    const v = waterCurrentsOf(this.ctx.wilderness).at(x, z);
    this.ctx.renderer.ripple(x, z, true, Math.min(1, strength));
    this.ctx.renderer.waterSplash(x, z, strength, v.x, v.z);
  }

  dispose(): void {
    this.surveying?.return();
    this.surveying = null;
    this.sites = [];
    this.heights.clear();
    this.tiles.clear();
  }
}
