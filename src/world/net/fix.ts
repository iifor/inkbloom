// A player can finish a local action while the server is already resolving
// a takeover in the same village. Reconcile everyone, including the sender,
// with the authoritative state in server order.
import { GARRISON_POST, type CitySave, type RescueHome, type WorldState } from '../state';
import { validInkPool, type InkSite, type InkPool, type InfectedPerson } from '../infection';
import { type WildOccupation, validOccupation, wildId } from '../wilderness/occupation';
import { validCounterattack, type Counterattack } from '../counterattack';

/** Index -> value pairs. */
type Pairs = [number, number][];

export interface CityFix {
  readonly counterattack?: Counterattack | null;
  readonly id: string;
  readonly states?: Pairs;
  readonly defeated?: Pairs;
  readonly completed?: boolean;
  readonly restoredAt?: number | null;
  readonly peaceful?: boolean;
  readonly altarGuards?: number;
}

export interface Fix {
  readonly inkPool?: [string, InkPool | null];
  readonly rescueHome?: [string, RescueHome | null];
  readonly wildOccupations?: [string, WildOccupation | null][];
  readonly infectedPerson?: [string, InfectedPerson | null];
  readonly inkArea?: [string, InkSite | null];
  readonly city?: CityFix;
  /** Monster id -> time hunted, or null when rolling a kill back. */
  readonly hunted?: [string, number | null][];
  /** Ink well id -> clock time it was cleansed, or null: not cleansed (a refused cleanse is
   * taken back). Wells, unlike sources and monsters, never come back by themselves. */
  readonly heldWell?: [string, boolean];
  /** Well guard posts (`garrisonPost`) -> clock time the guard fell, or null: standing. */
  readonly garrisonLosses?: [string, number | null][];
  readonly cleansed?: [string, number | null][];
}

const ARRAYS = ['states', 'defeated'] as const;

function diff(before: ArrayLike<number> | undefined, after: ArrayLike<number>): Pairs | undefined {
  const out: Pairs = [];
  for (let i = 0; i < after.length; i++) if (!before || before[i] !== after[i]) out.push([i, after[i]!]);
  return out.length ? out : undefined;
}

/** What changed in a town between two of its saves (everything, with no `before`). */
export function cityFix(id: string, before: CitySave | undefined, after: CitySave): CityFix | undefined {
  const fix: Record<string, unknown> = { id };
  if (!before || JSON.stringify(before.counterattack) !== JSON.stringify(after.counterattack))
    fix.counterattack = after.counterattack ? { ...after.counterattack } : null;
  for (const k of ARRAYS) {
    const d = diff(before?.[k], after[k]);
    if (d) fix[k] = d;
  }
  if (!before || before.completed !== after.completed) fix.completed = after.completed;
  if (!before || before.restoredAt !== after.restoredAt) fix.restoredAt = after.restoredAt;
  if (!before || before.peaceful !== after.peaceful) fix.peaceful = after.peaceful;
  if (!before || (before.altarGuards ?? 0) !== (after.altarGuards ?? 0))
    fix.altarGuards = after.altarGuards ?? 0;
  return Object.keys(fix).length > 1 ? (fix as unknown as CityFix) : undefined;
}

/** What a fix changed on this client, so the town on screen can catch up. */
export interface Changed {
  readonly city: string | null;
  /** Surfaces whose state changed. */
  readonly surfaces: number[];
  /** Guards newly defeated. */
  readonly defeated: number[];
}

/** Set the server's values. A town this client has no save for yet is left alone (its save
 * arrives with the patch that creates it). Malformed parts are skipped. */
export function applyFix(state: WorldState, fix: Fix | null | undefined): Changed {
  const changed: Changed = { city: null, surfaces: [], defeated: [] };
  if (!fix) return changed;
  if (fix.inkPool) {
    const [id, pool] = fix.inkPool;
    if (validInkPool(pool)) state.inkPools.set(id, pool);
    else if (pool === null) state.inkPools.delete(id);
  }
  if (fix.rescueHome) {
    const [id, home] = fix.rescueHome;
    if (home) state.rescueHomes.set(id, home);
    else state.rescueHomes.delete(id);
  }
  for (const [id, area] of fix.wildOccupations ?? []) {
    if (!wildId(id)) continue;
    if (area === null) state.wildOccupations.delete(id);
    else if (validOccupation(area)) state.wildOccupations.set(id, { ...area, members: [...area.members] });
  }
  for (const [map, entry] of [
    [state.infectedPeople, fix.infectedPerson],
    [state.inkAreas, fix.inkArea],
  ] as const) {
    if (!entry) continue;
    if (entry[1]) map.set(entry[0], entry[1]);
    else map.delete(entry[0]);
  }
  const c = fix.city;
  const saved = c ? state.cities.get(c.id) : undefined;
  if (c && saved) {
    if (c.counterattack === null) delete saved.counterattack;
    else if (validCounterattack(c.counterattack)) saved.counterattack = { ...c.counterattack };
    const set = (arr: Uint8Array | number[], pairs: Pairs | undefined, out?: number[]): void => {
      for (const [i, v] of pairs ?? []) {
        if (!Number.isInteger(i) || i < 0 || i >= arr.length || !Number.isFinite(v)) continue;
        if (arr[i] === v) continue;
        arr[i] = v;
        out?.push(i);
      }
    };
    (changed as { city: string | null }).city = c.id;
    set(saved.states, c.states, changed.surfaces);
    set(
      saved.defeated,
      c.defeated?.filter(([, v]) => v === 1),
      changed.defeated,
    );
    set(
      saved.defeated,
      c.defeated?.filter(([, v]) => v !== 1),
    );
    if (typeof c.completed === 'boolean') saved.completed = c.completed;
    if (
      c.restoredAt === null ||
      (typeof c.restoredAt === 'number' && Number.isFinite(c.restoredAt) && c.restoredAt >= 0)
    )
      saved.restoredAt = c.restoredAt;
    if (typeof c.peaceful === 'boolean') saved.peaceful = c.peaceful;
    if (Number.isInteger(c.altarGuards) && c.altarGuards! >= 0 && c.altarGuards! <= 7)
      saved.altarGuards = c.altarGuards;
  }
  for (const [k, t] of fix.hunted ?? [])
    if (typeof k !== 'string') continue;
    else if (t === null) state.hunted.delete(k);
    else if (Number.isFinite(t)) state.hunted.set(k, t);
  if (fix.heldWell) {
    const [id, held] = fix.heldWell;
    if (held) state.heldWells.add(id);
    else state.heldWells.delete(id);
  }
  for (const [k, t] of fix.garrisonLosses ?? [])
    if (typeof k !== 'string' || !GARRISON_POST.test(k)) continue;
    else if (t === null) state.garrisonLosses.delete(k);
    else if (Number.isFinite(t)) state.garrisonLosses.set(k, t);
  for (const [k, t] of fix.cleansed ?? [])
    if (typeof k !== 'string') continue;
    else if (t === null) state.cleansed.delete(k);
    else if (Number.isFinite(t)) state.cleansed.set(k, t);
  return changed;
}
