// Footsteps that tell you what you are walking on: soft grass, hard paving, hissing sand, clicky
// rock, splashing shallows, and on top of that the season and weather underfoot: a squeaky
// crunch in snow, a wet slap after rain, a rustle through autumn leaves. `groundUnder` reads the
// world where the player stands; `stepRecording` picks a recorded step for it (CC0 takes, see
// content/sounds.ts) with synthesised layers on top, and `stepLayers` is the all-synthesised
// step played when the recording is missing. Both are pure, so they can be tested.
import { climateBiome } from '@/content/biomes';
import type { SoundKey } from '@/content/sounds';
import { footContact, snowAtFeet } from '@/systems/player/footfall';
import { rainPool } from '@/world/climate/puddles';
import type { NoiseOptions } from '@/engine/audio/synth';
import type { GameContext } from '@/game/types';
import { seasonBlend } from '@/world/climate/calendar';
import { springSurfaceAt } from '@/systems/player/surface-contact';
import { smoothstep } from '@/world/math/noise';
import { WATER_LEVEL } from '@/world/wilderness/water-level';
import { pathsOf } from '@/world/wilderness/paths';
import { spawnStoneDistance } from '@/world/wilderness/spawn-circle';

export type Footing = 'grass' | 'stone' | 'sand' | 'rock' | 'trail' | 'wood' | 'shallows';

export interface Ground {
  readonly footing: Footing;
  readonly sandKind?: 'dune' | 'beach';
  readonly spring?: boolean;
  /** Water retained in the band above the shoreline, independent of rain. */
  readonly dampSand?: number;
  /** Depth of the rain film at the planted foot, separate from damp soil. */
  readonly puddle?: number;
  /** Snow lying underfoot, 0..1. */
  readonly snow: number;
  /** Wet ground after rain, 0..1. */
  readonly wet: number;
  /** Fallen leaves underfoot (autumn, under trees), 0..1. */
  readonly leaves: number;
}

/** Ground steeper than this (rise over run) is bare rock underfoot. */
const ROCKY = 0.75;

export function groundUnder(ctx: GameContext, side?: number): Ground {
  const { player, scenes, wilderness, renderer } = ctx;
  const a = renderer.atmosphere;
  const w = a.weather;
  const { x, y, z } = player.position;
  const wild = scenes.active.ref.kind === 'wild';
  if (player.waterMode === 'wading') return { footing: 'shallows', snow: 0, wet: 0, leaves: 0 };
  if (springSurfaceAt(ctx, x, y, z) !== undefined)
    return { footing: 'shallows', spring: true, snow: 0, wet: 0, leaves: 0 };
  const snow = snowAtFeet(ctx);
  if (!wild || spawnStoneDistance(x, z) <= 0) return { footing: 'stone', snow, wet: w.wet, leaves: 0 };
  // on a footpath's bridge (on the deck, not swimming under it), or on the path itself
  const paths = pathsOf(wilderness);
  const bridge = paths.bridgeAt(x, z);
  if (bridge && y > bridge.y - 0.3) return { footing: 'wood', snow, wet: w.wet, leaves: 0 };
  const trail = paths.edgeDistance(x, z) < 0;
  const pos = side === undefined ? player.position : footContact(player.position, player.walkYaw, side);
  const poolAtFoot = () => {
    if (w.wet <= 0.14 || snow >= 0.18 || player.flying || player.pilotBoat) return 0;
    const q = rainPool(pos.x, pos.z, w.wet);
    if (!q) return 0;
    const h = wilderness.heightAt(pos.x, pos.z);
    if (Math.abs(h - y) > 0.28 || h < WATER_LEVEL + 0.22) return 0;
    const dry = wilderness.planet?.dryClimate(pos.x, pos.z) ?? 0;
    return q * smoothstep(0.22, 0.46, h - WATER_LEVEL) * (1 - smoothstep(0.32, 0.55, dry))
      * smoothstep(0.956, 0.996, 1 / Math.sqrt(1 + slope * slope)) * (1 - smoothstep(0.04, 0.18, snow));
  };
  const slope =
    Math.hypot(
      wilderness.heightAt(x + 1, z) - wilderness.heightAt(x - 1, z),
      wilderness.heightAt(x, z + 1) - wilderness.heightAt(x, z - 1),
    ) / 2;
  if (trail) return { footing: 'trail', snow, wet: w.wet, leaves: 0, puddle: poolAtFoot() };
  if (slope > ROCKY) return { footing: 'rock', snow, wet: w.wet, leaves: 0 };
  // The underlying biome can be forest or mountain even on a bare dune.
  // Read the same sand cover as the terrain, keeping the grassy oasis fringe.
  const climate = wilderness.climate(x, z);
  const bank = wilderness.terrainHeightAt(x, z) - WATER_LEVEL;
  const beach = (climate.beachCover ?? 0) >= 0.5 || bank <= 0.2;
  const dune = (climate.aridity ?? 0) > 0.52 && bank > 0.8;
  if (beach || dune) {
    return {
      footing: 'sand', sandKind: beach ? 'beach' : 'dune',
      dampSand: beach ? 1 - smoothstep(-0.04, 0.32, bank) : 0,
      snow, wet: w.wet, leaves: 0,
    };
  }
  const biome = climateBiome(climate);
  if (biome === 'water') return { footing: 'sand', snow, wet: w.wet, leaves: 0 };
  const sb = seasonBlend(a.year);
  const autumn = (sb.from === 2 ? 1 - sb.t : 0) + (sb.to === 2 ? sb.t : 0);
  const trees = autumn > 0 ? scenes.active.leafCoverAt?.(pos.x, pos.z) ?? 0 : 0;
  return { footing: 'grass', snow, wet: w.wet, leaves: autumn * trees, puddle: poolAtFoot() };
}

/** Loose grains slide after the sole touches down. Packed wet sand gives a
 * shorter, lower slap, with a little suction on release. */
export function sandScuff(g: Ground, side: number, impact = 0): NoiseOptions {
  const damp = Math.max(g.dampSand ?? 0, g.wet);
  return {
    type: 'bandpass', delay: 0.012, attack: 0.008,
    freq: 2900 + side * 170 - damp * 1790,
    freqEnd: 1320 - damp * 920,
    q: 0.62 + damp * 0.82, dur: 0.16 - damp * 0.063 + impact * 0.1,
    gain: (0.047 + damp * 0.02 + impact * 0.1) * (1 - g.snow),
  };
}

/** Layer the short water slap or two-stage leaf crackle over the original shoe sound. */
export function surfaceNoise(g: Ground, side: number, impact = 0): NoiseOptions[] {
  if (g.snow > 0.15) return [];
  const water = g.puddle ?? 0;
  if (water > 0.12) {
    const gain = water * (0.11 + 0.16 * impact);
    return [
      { dur: 0.14 + 0.12 * impact, gain, type: 'bandpass', freq: 2450 + side * 180, freqEnd: 510, q: 0.82 },
      { delay: 0.088, dur: 0.086, gain: gain * 0.45, type: 'bandpass', freq: 940, freqEnd: 2090, q: 2.8 },
    ];
  }
  const out: NoiseOptions[] = [];
  if (g.wet > 0.2) out.push({ dur: 0.08, gain: 0.06 * g.wet, type: 'bandpass', freq: 1100, freqEnd: 500, q: 2 });
  if (g.leaves > 0.2) {
    const gain = (0.071 + 0.052 * impact) * g.leaves * (1 - 0.72 * g.wet);
    out.push({ dur: 0.105, gain, type: 'highpass', freq: 2500 + side * 300 });
    out.push({ delay: 0.065, dur: 0.18, gain: gain * 0.56, type: 'bandpass', freq: 4600, freqEnd: 1900, q: 0.9 });
  }
  return out;
}

/** The noise bursts of one step. `side` alternates 0/1 so left and right feet differ a little. */
export function stepLayers(g: Ground, side: number): NoiseOptions[] {
  if (g.spring) {
    // A muted wash and the small delayed drop from lifting a foot out of the still pool.
    return [
      { dur: 0.19, gain: 0.082, type: 'bandpass', freq: 1770 + side * 130, freqEnd: 420, q: 0.9 },
      { dur: 0.075, delay: 0.13, gain: 0.034, type: 'bandpass', freq: 960, freqEnd: 1660 + side * 145, q: 3 },
    ];
  }
  const out: NoiseOptions[] = [];
  // snow muffles whatever is under it
  const under = 1 - Math.min(1, g.snow * 1.2);
  const base: Record<Footing, NoiseOptions> = {
    grass: { dur: 0.07, gain: 0.09, type: 'lowpass', freq: 420 + side * 60 },
    stone: { dur: 0.07, gain: 0.09, type: 'bandpass', freq: 900 + side * 120, q: 2 },
    sand: { dur: 0.12, gain: 0.07, type: 'bandpass', freq: 1600 + side * 150, q: 0.7 },
    rock: { dur: 0.05, gain: 0.1, type: 'bandpass', freq: 1200 + side * 160, q: 3 },
    trail: { dur: 0.09, gain: 0.08, type: 'bandpass', freq: 700 + side * 90, q: 0.9 },
    wood: { dur: 0.08, gain: 0.1, type: 'bandpass', freq: 520 + side * 60, q: 2.5 },
    shallows: { dur: 0.22, gain: 0.1, type: 'bandpass', freq: 2170 + side * 190, freqEnd: 490 + side * 40, q: 1 },
  };
  const b = base[g.footing];
  if (under > 0.05) out.push({ ...b, gain: b.gain! * under });
  if (g.footing === 'shallows') return out;
  if (g.sandKind && g.snow <= 0.15) return [...out, sandScuff(g, side)];
  if (g.snow > 0.15) {
    // a squeaky crunch on top, a soft thud beneath
    out.push({
      dur: 0.16,
      gain: 0.1 * g.snow,
      type: 'bandpass',
      freq: 2400 + side * 200,
      freqEnd: 800,
      q: 1.5,
    });
    out.push({ dur: 0.08, gain: 0.06 * g.snow, type: 'lowpass', freq: 300 });
  } else out.push(...surfaceNoise(g, side));
  return out;
}

/** A recorded step: which recording, how loud and fast, and synthesised layers to add on top. */
export interface RecordedStep {
  readonly key: SoundKey;
  readonly gain: number;
  readonly rate: number;
  readonly extra: NoiseOptions[];
}

const RECORDED: Record<Exclude<Footing, 'shallows'>, { key: SoundKey; rate: number }> = {
  grass: { key: 'stepGrass', rate: 1 },
  stone: { key: 'stepStone', rate: 1 },
  // no sand or rock takes: a soft step for sand, a quicker, harder one for rock
  sand: { key: 'stepSoft', rate: 0.9 },
  rock: { key: 'stepStone', rate: 1.2 },
  // a trodden earth path: the soft step, a little firmer
  trail: { key: 'stepSoft', rate: 1.05 },
  wood: { key: 'stepWood', rate: 1 },
};

/**
 * The same step with a recording for the ground, when there is one: null in the shallows (the
 * synthesised splash is better). Deep snow is all crunch; thin snow, wet ground and leaves are
 * synthesised layers over the recording of what is beneath.
 */
export function stepRecording(g: Ground, side: number): RecordedStep | null {
  if (g.footing === 'shallows') return null;
  const rate = 1 + (side ? 0.04 : -0.04);
  if (g.snow > 0.5) return { key: 'stepSnow', gain: 0.35 + 0.15 * g.snow, rate, extra: [] };
  const r = RECORDED[g.footing];
  if (g.sandKind && g.snow <= 0.15) {
    const damp = Math.max(g.dampSand ?? 0, g.wet);
    return { key: r.key, gain: 0.3 * (1 - g.snow), rate: rate * (r.rate + 0.11 * damp), extra: [sandScuff(g, side)] };
  }
  const extra: NoiseOptions[] = [];
  if (g.snow > 0.15) {
    extra.push({
      dur: 0.16,
      gain: 0.1 * g.snow,
      type: 'bandpass',
      freq: 2400 + side * 200,
      freqEnd: 800,
      q: 1.5,
    });
  } else extra.push(...surfaceNoise(g, side));
  return { key: r.key, gain: 0.35 * (1 - g.snow), rate: r.rate * rate, extra };
}
