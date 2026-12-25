// A resident's outing is reproducible from home, occupation and the world clock.
// Models can be unloaded or observed by different players without restarting the walk.
import { hashInts } from '../math/hash';
import { MEALTIMES } from '../climate/calendar';
import { TUNING } from '@/content/tuning';
import { findPathSteps, type NavGrid, type Waypoint } from '../nav/path';

export type Occupation = 'guard' | 'woodcutter' | 'mage' | 'villager';
export type ResidentMotion = 'idle' | 'walk' | 'interact' | 'slash';
export interface ResidentHome extends Waypoint {
  angle: number;
  seed: number;
  since?: number;
}
export interface ActivitySite extends Waypoint {
  facing?: number;
  task?: 'farm' | 'fish' | 'chop';
}
export interface Neighbourhood {
  grid: NavGrid;
  ground(x: number, z: number): number;
  sites: Record<Occupation, readonly ActivitySite[]>;
  streets: readonly ActivitySite[];
  roadsNear?(p: Waypoint): readonly (readonly Waypoint[])[];
  fieldwork?: readonly ActivitySite[];
}

const jobs = {
  guard: { range: 255, speed: 2.1, work: 10, motion: 'idle' },
  woodcutter: { range: 245, speed: 1.65, work: 22, motion: 'slash' },
  mage: { range: 195, speed: 1.5, work: 18, motion: 'interact' },
  villager: { range: 220, speed: 1.55, work: 22, motion: 'interact' },
} as const;
export const MAX_ROAM = Math.ceil(1.6 * Math.max(...Object.values(jobs).map((j) => j.range)));
const SHIFT = 360;
type Activity = 'day' | 'meal' | 'sleep' | 'patrol';

/** The worker already has the town layout. Send only the inputs to a single outing. */
export interface OutingRequest {
  home: ResidentHome;
  job: Occupation;
  shift: number;
  duration: number;
  activity: Activity;
  /** Freezing or snow-covered ground: pause outdoor farming and river fishing tasks. */
  coldOutdoors?: boolean;
}

function outingRange(seed: number, job: Occupation, duration: number, activity: Activity): number {
  const spec = jobs[job];
  const reach = activity === 'day' ? spec.range * (seed % 5 === 0 ? 1.6 : 1.15) : spec.range;
  return Math.min(activity === 'meal' ? 16 : reach, (duration - spec.work - 8) * spec.speed / 2);
}

/** Upper bound on displacement this shift, even for a trip repeated several
 * times. Allow for moving the doorstep one cell diagonally on a 2 m town grid. */
export function residentReach(
  seed: number, job: Occupation, time: ReturnType<typeof residentSchedule>, ahead = 0,
): number {
  if (time.activity === 'sleep') return 5;
  const range = outingRange(seed, job, time.duration, time.activity);
  return 5 + Math.max(0, Math.min(range, (time.phase + ahead) * jobs[job].speed));
}

export function residentSchedule(
  seed: number,
  day: number,
  hour: number,
  daylight: number,
  patrol: boolean,
  sheltering = false,
  coldOutdoors = false,
) {
  const dawn = 12 - daylight / 2, dusk = 12 + daylight / 2;
  let start = dawn, end = dusk, activity: Activity = 'day';
  if (hour < dawn || hour >= dusk) {
    activity = patrol ? 'patrol' : 'sleep';
    if (hour < dawn) { hour += 24; day--; }
    start = dusk; end = dawn + 24;
  } else if (sheltering && !patrol) {
    // Villagers shelter indoors during rainstorms, thunderstorms and heavy snow.
    activity = 'sleep';
  } else if (seed % 5 !== 0) {
    for (const [a, b] of MEALTIMES) {
      if (hour < a) { end = Math.min(end, a); break; }
      if (hour < b) { start = Math.max(start, a); end = Math.min(end, b); activity = 'meal'; break; }
      start = Math.max(start, b);
    }
  }
  const seconds = TUNING.day.length / 24;
  const span = (end - start) * seconds;
  const duration = span / Math.max(1, Math.ceil(span / (activity === 'day' && seed % 5 === 0 ? 600 : SHIFT)));
  const elapsed = (hour - start) * seconds;
  const slot = Math.floor(elapsed / duration);
  const weatherMode = (sheltering && !patrol ? 1 : 0) | (coldOutdoors ? 2 : 0);
  const shift = weatherMode
    ? hashInts(day, Math.round(start * 60), slot, weatherMode)
    : hashInts(day, Math.round(start * 60), slot);
  return { activity, shift, duration, phase: elapsed % duration };
}

export interface Outing {
  task?: ActivitySite['task'];
  points: Waypoint[];
  lengths: number[];
  distance: number;
  facing: number;
  working: boolean;
}

function cellCentre(grid: NavGrid, p: Waypoint) {
  const ox = grid.ox ?? 0,
    oz = grid.oz ?? 0;
  const ix = Math.floor((p.x - ox) / grid.cell),
    iz = Math.floor((p.z - oz) / grid.cell);
  return { ix, iz, x: ox + (ix + 0.5) * grid.cell, z: oz + (iz + 0.5) * grid.cell };
}

// A doorway on a rotated fence can share its raster cell with the fence.
function doorstep(grid: NavGrid, home: ResidentHome): Waypoint | undefined {
  const c = cellCentre(grid, home);
  if (grid.walkable(c.ix, c.iz)) return home;
  let nearest: Waypoint | undefined;
  let best = Infinity;
  for (let dx = -1; dx <= 1; dx++)
    for (let dz = -1; dz <= 1; dz++) {
      if (!grid.walkable(c.ix + dx, c.iz + dz)) continue;
      const x = c.x + dx * grid.cell,
        z = c.z + dz * grid.cell;
      const distance = Math.hypot(x - home.x, z - home.z);
      if (distance < best) {
        best = distance;
        nearest = { x, z };
      }
    }
  return nearest;
}

export function planOuting(
  area: Neighbourhood,
  home: ResidentHome,
  job: Occupation,
  shift: number,
  duration = SHIFT,
  activity: Activity = 'day',
  coldOutdoors = false,
): Outing {
  const planning = planOutingSteps(area, home, job, shift, duration, activity, coldOutdoors);
  let result = planning.next();
  while (!result.done) result = planning.next();
  return result.value;
}

export function* planOutingSteps(
  area: Neighbourhood,
  home: ResidentHome,
  job: Occupation,
  shift: number,
  duration = SHIFT,
  activity: Activity = 'day',
  coldOutdoors = false,
): Generator<void, Outing> {
  const { grid } = area;
  const startPoint = doorstep(grid, home);
  const resting = {
    points: [startPoint ?? home],
    lengths: [0],
    distance: 0,
    facing: home.angle,
    working: false,
  };
  if (!startPoint || activity === 'sleep') return resting;
  const range = outingRange(home.seed, job, duration, activity);
  const seasonalOk = (p: ActivitySite) => !coldOutdoors || (p.task !== 'farm' && p.task !== 'fish');
  // Rotate through nearby destinations; a resident without a reachable workplace takes a street walk.
  const fields =
    activity === 'day' && (home.seed % 5 !== 0 || job === 'woodcutter')
      ? (area.fieldwork ?? []).filter(seasonalOk)
      : [];
  const preferred = job === 'woodcutter' ? 'chop' : (['farm', 'chop', 'fish'] as const)[home.seed % 3];
  const jobSites = activity === 'meal' ? [] : area.sites[job].filter(seasonalOk);
  const passes = [fields.filter(p => p.task === preferred), fields, jobSites, area.streets];
  // A workplace may occur in several passes. Reuse both successful and failed searches
  // within this outing, without caching across changes to the neighbourhood.
  const paths = new Map<string, Waypoint[] | null>();
  for (const [pass, sites] of passes.entries()) {
    let choices = sites.filter((p) => {
      const d = Math.hypot(p.x - home.x, p.z - home.z);
      return d >= 3 && d <= range;
    });
    if (!choices.length) continue;
    // Give civilian outings a recurring work shift; leave every fourth shift for visiting.
    if (job === 'villager' && pass === 2 && (home.seed + shift) % 4 !== 0) {
      const work = choices.filter(p => p.task);
      if (work.length) choices = work;
    }
    if (activity === 'day' && (home.seed + shift) % 3 !== 0) {
      const further = choices.filter(p => Math.hypot(p.x - home.x, p.z - home.z) > range * 0.45);
      if (further.length >= 4) choices = further;
    }
    const start = hashInts(home.seed, shift, pass - 2) % choices.length;
    for (let i = 0; i < Math.min(choices.length, 4); i++) {
      const goal = choices[(start + i) % choices.length]!;
      const target = cellCentre(grid, goal);
      const key = `${target.ix},${target.iz}`;
      if (!paths.has(key)) paths.set(key, yield* findPathSteps(grid, startPoint, { x: target.x, z: target.z }, 4500));
      const path = paths.get(key);
      yield;
      const end = path?.at(-1);
      if (!path || !end || Math.hypot(end.x - goal.x, end.z - goal.z) > 3) continue;
      if (goal.task && (end.x !== target.x || end.z !== target.z)) continue;
      // Path smoothing tests lines between cell centres. Stay on those lines except
      // for the short stretches inside the doorway and destination cells.
      const origin = cellCentre(grid, startPoint);
      const points: Waypoint[] = [startPoint];
      if (origin.x !== startPoint.x || origin.z !== startPoint.z) points.push(origin);
      points.push(...path);
      if (end.x === target.x && end.z === target.z && (end.x !== goal.x || end.z !== goal.z))
        points.push(goal);
      const lengths = [0];
      for (let k = 1; k < points.length; k++)
        lengths.push(
          lengths[k - 1]! + Math.hypot(points[k]!.x - points[k - 1]!.x, points[k]!.z - points[k - 1]!.z),
        );
      const distance = lengths[lengths.length - 1]!;
      if (distance < 2 || distance > range)
        continue;
      return { points, lengths, distance, facing: goal.facing ?? home.angle, working: pass < 3,
        task: pass < 3 ? goal.task : undefined };
    }
  }
  return resting;
}

export function residentPose(home: ResidentHome, job: Occupation, outing: Outing, phase: number, duration = SHIFT):
  Waypoint & { angle: number; motion: ResidentMotion; task?: ActivitySite['task'] } {
  const spec = jobs[job];
  const trip = outing.distance / spec.speed;
  // A short outing can be repeated; each shift ends at home before the next destination is chosen.
  const work = outing.task ? Math.max(spec.work, duration - 2 * trip - 8) : spec.work;
  const period = 2 * trip + work + 8;
  const local = phase % period;
  const start = outing.points[0]!;
  const homePose = { x: start.x, z: start.z, angle: home.angle, motion: 'idle' as ResidentMotion };
  if (!trip || phase - local + period > duration + 1e-8 || local < 4 || local >= 4 + 2 * trip + work)
    return homePose;
  if (local >= 4 + trip && local < 4 + trip + work) {
    const at = outing.points[outing.points.length - 1]!;
    const workTime = local - 4 - trip;
    return {
      x: at.x,
      z: at.z,
      angle: outing.facing + (job === 'guard' ? Math.sin(workTime * 0.5) * 0.8 : 0),
      task: outing.task,
      motion: outing.task === 'farm' ? 'idle' as const : outing.task === 'chop'
        ? (workTime % 3 < 1.7 ? 'slash' as const : 'idle' as const)
        : outing.working && workTime % (outing.task === 'fish' ? 8 : 5) < 2 ? (outing.task === 'fish' ? 'interact' : spec.motion) : ('idle' as const),
    };
  }
  const back = local >= 4 + trip + work;
  const distance = (back ? 4 + 2 * trip + work - local : local - 4) * spec.speed;
  let k = 1;
  while (k < outing.lengths.length - 1 && outing.lengths[k]! < distance) k++;
  const a = outing.points[k - 1]!,
    b = outing.points[k]!;
  const t =
    (distance - outing.lengths[k - 1]!) / Math.max(0.000001, outing.lengths[k]! - outing.lengths[k - 1]!);
  return {
    x: a.x + (b.x - a.x) * t,
    z: a.z + (b.z - a.z) * t,
    angle: Math.atan2(b.x - a.x, b.z - a.z) + (back ? Math.PI : 0),
    motion: 'walk' as const,
  };
}
