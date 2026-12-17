// The world's calendar: a pure function of environment time. A day lasts `TUNING.day.length`
// seconds, a season `TUNING.season.days` days, and the year starts on the first day of spring.
// As in the traditional calendar, the equinoxes and solstices fall in the middle of their
// seasons, so midsummer is the longest day. Everything that changes with the time of day or the
// time of year reads it from here.
import { TUNING } from '@/content/tuning';
import { smoothstep } from '../math/noise';
import type { WorldState } from '../state';

/** Local accelerated seasons persist per world; multiplayer keeps the server's shared date. */
export function calendarClock(state: Pick<WorldState, 'clock' | 'calendarOffset'>, online = false): number {
  return state.clock + (online ? 0 : state.calendarOffset);
}

export const MEALTIMES = [[7.5, 9], [11.5, 13.5], [17.5, 19.5]] as const;

export function yearDuration(scale: number): string {
  const seconds = Math.round((TUNING.day.length * TUNING.season.days * 4) / scale);
  if (seconds < 60) return `一年约 ${seconds} 秒`;
  const minutes = Math.floor(seconds / 60),
    rest = seconds % 60;
  if (minutes < 60) return `一年约 ${minutes} 分${rest ? ` ${rest} 秒` : ''}`;
  return `一年约 ${Math.floor(minutes / 60)} 小时${minutes % 60 ? ` ${minutes % 60} 分` : ''}`;
}

/** Earth's axial tilt, radians: how far the sun's path moves north and south over a year. */
const TILT = (23.44 * Math.PI) / 180;

export interface Calendar {
  /** Whole days since the year the world started in began (startDay counts). */
  readonly day: number;
  /** Hour of the day, 0..24. */
  readonly hour: number;
  /** How far through the year, 0..1: 0 the first day of spring, 0.125 the spring equinox,
   * 0.375 midsummer, 0.625 the autumn equinox, 0.875 midwinter. */
  readonly yearPhase: number;
  /** 0 spring, 1 summer, 2 autumn, 3 winter (an index into `SEASONS`). */
  readonly season: number;
  /** Day within the season, from 1. */
  readonly seasonDay: number;
  /** The sun's declination, radians: positive in summer, when it stands higher and sets later. */
  readonly declination: number;
}

/**
 * Which two season looks are showing at `yearPhase`, and how far from the first to the second
 * (0..1). Each look is held in the middle of its season; the change happens around the turn.
 * The renderer does the same in GLSL, shifted a little per place (`TUNING.season.stagger`).
 */
export function seasonBlend(yearPhase: number): { from: number; to: number; t: number } {
  const p = ((((yearPhase - 0.125) % 1) + 1) % 1) * 4;
  const from = Math.floor(p) % 4;
  const f = p - Math.floor(p);
  return { from, to: (from + 1) % 4, t: f * f * (3 - 2 * f) };
}

/** Meadow tufts return through the first half of spring and die back through late autumn.
 * The ground stays bare for the entire calendar winter, including days without snow. */
export function grassCoverAt(yearPhase: number, evergreen = 0): number {
  const seasonal = smoothstep(0, 0.125, yearPhase) * (1 - smoothstep(0.625, 0.75, yearPhase));
  return seasonal + (1 - seasonal) * evergreen;
}

/** 0..1: how little the plants here follow the temperate year. A warm tropical coast has no
 * winter to die back in; a desert's plants keep the water's green all year. The paint shader
 * reads the same mix from its climate uniforms. */
export function evergreenness(coastWarmth: number, dryClimate: number): number {
  return Math.max(coastWarmth, 0.8 * dryClimate);
}

export function calendarAt(clock: number): Calendar {
  const S = TUNING.season;
  const days = S.startDay + (TUNING.day.startHour + (clock / TUNING.day.length) * 24) / 24;
  const day = Math.floor(days);
  const year = S.days * 4;
  const yearPhase = (((days / year) % 1) + 1) % 1;
  const dayOfYear = ((day % year) + year) % year;
  return {
    day,
    hour: (days - day) * 24,
    yearPhase,
    season: Math.floor(dayOfYear / S.days),
    seasonDay: (dayOfYear % S.days) + 1,
    declination: TILT * Math.sin(2 * Math.PI * (yearPhase - 0.125)),
  };
}
