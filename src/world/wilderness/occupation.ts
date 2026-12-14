import { TUNING } from '@/content/tuning';
import { WORLD_COORD_LIMIT } from '../planet/surface';

export interface OccupationRules {
  enabled: boolean;
  monsters: number;
  dwellSeconds: number;
  radius: number;
  expandSeconds: number;
  recoverSeconds: number;
}

/** Only established occupations persist. Unobserved time never counts toward a new one. */
export interface WildOccupation {
  x: number;
  z: number;
  radius: number;
  startedAt: number;
  members: string[];
  clearedAt?: number;
}

export interface Occupant {
  id: string;
  x: number;
  z: number;
}

export const wildId = (v: unknown): v is string =>
  typeof v === 'string' && /^-?\d{1,6},-?\d{1,6}:\d{1,4}$/.test(v);

export function validOccupation(v: unknown): v is WildOccupation {
  const a = v as WildOccupation | null;
  return (
    !!a &&
    [a.x, a.z].every((n) => Number.isFinite(n) && Math.abs(n) <= WORLD_COORD_LIMIT) &&
    Number.isFinite(a.radius) &&
    a.radius > 0 &&
    a.radius <= 200 &&
    Number.isFinite(a.startedAt) &&
    a.startedAt >= 0 &&
    Array.isArray(a.members) &&
    a.members.length <= 64 &&
    a.members.every(wildId) &&
    new Set(a.members).size === a.members.length &&
    (a.clearedAt === undefined
      ? a.members.length > 0
      : a.members.length === 0 && Number.isFinite(a.clearedAt) && a.clearedAt >= a.startedAt)
  );
}

export function occupationAmount(
  a: WildOccupation,
  now: number,
  rules: OccupationRules = TUNING.occupation,
): number {
  const established = Math.min(
    1,
    Math.max(0, (Math.min(now, a.clearedAt ?? now) - a.startedAt) / Math.max(0.01, rules.expandSeconds)),
  );
  return Math.max(
    0,
    established - Math.max(0, now - (a.clearedAt ?? now)) / Math.max(0.01, rules.recoverSeconds),
  );
}

export const insideOccupation = (a: { x: number; z: number; radius: number }, p: { x: number; z: number }) =>
  (a.x - p.x) ** 2 + (a.z - p.z) ** 2 <= a.radius ** 2;

interface Watching {
  x: number;
  z: number;
  radius: number;
  seconds: number;
  lastClaim: number;
  /** Intersection of identities present at every observation since this timer began. */
  anchors: Set<string>;
}

export interface OccupationClaim {
  area: string;
  x: number;
  z: number;
  members: string[];
}

export class OccupationWatch {
  private readonly watching = new Map<string, Watching>();

  clear(): void {
    this.watching.clear();
  }

  update(
    dt: number,
    monsters: readonly Occupant[],
    active: ReadonlyMap<string, WildOccupation>,
    now: number,
    rules: OccupationRules = TUNING.occupation,
  ): OccupationClaim[] {
    if (!rules.enabled) {
      this.clear();
      return [];
    }
    const claims: OccupationClaim[] = [];
    const held = [...active].filter(
      ([, a]) => a.clearedAt === undefined || occupationAmount(a, now, rules) > 0,
    );
    const covered = (p: { x: number; z: number }) => held.some(([, a]) => insideOccupation(a, p));

    // New arrivals become part of the cleanup objective, including when only one guard remains.
    for (const [area, a] of held) {
      if (a.clearedAt !== undefined) continue;
      const joining = monsters.filter((m) => insideOccupation(a, m) && !a.members.includes(m.id));
      if (joining.length)
        claims.push({
          area,
          x: a.x,
          z: a.z,
          members: joining.map((m) => m.id).slice(0, Math.max(0, 64 - a.members.length)),
        });
    }

    for (const [area, a] of this.watching) {
      if (covered(a) || a.radius !== rules.radius) {
        this.watching.delete(area);
        continue;
      }
      const here = monsters.filter((m) => insideOccupation(a, m));
      if (here.length < rules.monsters) {
        this.watching.delete(area);
        continue;
      }
      const ids = new Set(here.map((m) => m.id));
      a.anchors = new Set([...a.anchors].filter((id) => ids.has(id)));
      if (!a.anchors.size) {
        a.anchors = ids;
        a.seconds = 0;
      } else a.seconds += Math.max(0, dt);
      if (a.seconds + 1e-6 >= rules.dwellSeconds && now - a.lastClaim >= 1) {
        a.lastClaim = now;
        claims.push({ area: [...a.anchors][0]!, x: a.x, z: a.z, members: [...ids].slice(0, 64) });
        // A refused claim may retry after a second, without flooding the network each frame.
      }
    }
    for (const m of monsters) {
      if (covered(m) || [...this.watching.values()].some((a) => insideOccupation(a, m))) continue;
      const a = {
        x: m.x,
        z: m.z,
        radius: rules.radius,
        seconds: 0,
        lastClaim: -Infinity,
        anchors: new Set<string>(),
      };
      const here = monsters.filter((p) => insideOccupation(a, p));
      if (here.length < rules.monsters) continue;
      a.anchors = new Set(here.map((p) => p.id));
      this.watching.set(m.id, a);
    }
    return claims.filter((c) => c.members.length > 0);
  }
}
