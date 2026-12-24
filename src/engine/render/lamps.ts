// Lit windows and smoking chimneys. The house builder marks both in the geometry itself
// (GeometryBuilder.pane and .chimney write the aPane attribute), so they survive merging and
// the trip back from the city worker; a scene hands each mesh's geometry here as it loads and
// the renderer asks every few frames for windows near the camera and chimneys near the player.
import * as THREE from 'three';
import { MEALTIMES } from '@/world/climate/calendar';
import { hashAt, unit } from '@/world/math/hash';

/** Lit windows that shine on their surroundings at once (the nearest). */
export const LAMP_COUNT = 8;
/** A window's lamp is lit when its room number (0..15) is below this (paint-shader.ts agrees). */
export const LIT_ROOMS = 10;
/** Metres a window's light reaches. */
export const LAMP_REACH = 7;
/** Beyond this from the eye a lamp has faded out, so one dropping out of the nearest few is
 * not seen to go. */
const LAMP_FADE = [32, 46] as const;
const SMOKE_FADE = [72, 90] as const;
const MEAL_FADE_HOURS = 0.2;
const ALL_DAY_CHIMNEY_SHARE = 0.18;

function mealSmoke(hour: number): number {
  for (const [start, end] of MEALTIMES) {
    if (hour > start && hour < end) {
      return THREE.MathUtils.smoothstep(hour, start, start + MEAL_FADE_HOURS) *
        (1 - THREE.MathUtils.smoothstep(hour, end - MEAL_FADE_HOURS, end));
    }
  }
  return 0;
}

interface Marks {
  /** x, y, z of each lit window's lamp, a little out from the glass. */
  readonly lamps: Float64Array;
  /** x, y, z of each chimney's top. */
  readonly chimneys: Float64Array;
  readonly allDay: readonly boolean[];
  readonly hearthsLit?: () => boolean;
}

/** The lit windows and chimney tops marked in a geometry (offset by `origin` into world coords). */
function marksOf(
  geometry: THREE.BufferGeometry,
  hearthsLit?: () => boolean,
  origin?: { readonly x: number; readonly y?: number; readonly z: number },
): Marks {
  const pane = geometry.getAttribute('aPane');
  const lamps: number[] = [];
  const chimneys: number[] = [];
  const allDay: boolean[] = [];
  const ox = origin?.x ?? 0;
  const oy = origin?.y ?? 0;
  const oz = origin?.z ?? 0;
  if (pane) {
    const p = geometry.getAttribute('position');
    const n = geometry.getAttribute('normal');
    for (let i = 0; i + 3 < pane.count; i++) {
      const mark = pane.getX(i);
      // GeometryBuilder also packs leaf UVs and paths here. Only -1 marks a chimney.
      if (mark !== -1 && mark < 1) continue;
      // a pane or a chimney mark is one quad: four vertices in a row
      let x = ox,
        y = oy,
        z = oz;
      for (let k = 0; k < 4; k++) {
        x += p.getX(i + k) / 4;
        y += p.getY(i + k) / 4;
        z += p.getZ(i + k) / 4;
      }
      if (mark === -1) {
        chimneys.push(x, y, z);
        const id = hashAt(0, 'chimney-hours', Math.round(x * 4), Math.round(y * 4), Math.round(z * 4));
        allDay.push(unit(id) < ALL_DAY_CHIMNEY_SHARE);
      } else if (Math.floor(pane.getY(i)) < LIT_ROOMS) lamps.push(x + n.getX(i) * 0.6, y, z + n.getZ(i) * 0.6);
      i += 3;
    }
  }
  return { lamps: new Float64Array(lamps), chimneys: new Float64Array(chimneys), allDay, hearthsLit };
}

export class Lamps {
  private readonly sets = new Set<Marks>();
  private readonly near: { d: number; x: number; y: number; z: number; activity: number }[] = [];
  private readonly spare: typeof this.near = [];

  /** Take a loaded mesh's lit windows and chimneys; returns the call that forgets them again. */
  add(
    geometry: THREE.BufferGeometry,
    hearthsLit?: () => boolean,
    origin?: { readonly x: number; readonly y?: number; readonly z: number },
  ): () => void {
    const marks = marksOf(geometry, hearthsLit, origin);
    if (!marks.lamps.length && !marks.chimneys.length) return () => {};
    this.sets.add(marks);
    return () => this.sets.delete(marks);
  }

  private nearest(of: 'lamps' | 'chimneys', origin: THREE.Vector3Like, count: number, reach: number, meals = 0): void {
    const near = this.near;
    while (near.length) this.spare.push(near.pop()!);
    if (count <= 0) return;
    // Only a handful of lights can be used. Keep those sorted as we go, with
    // the same stable tie order as sorting every candidate in the neighbourhood.
    let limit = reach;
    for (const set of this.sets) {
      const a = set[of];
      if (of === 'chimneys' && a.length && set.hearthsLit?.() === false) continue;
      for (let i = 0; i < a.length; i += 3) {
        const activity = of === 'lamps' || set.allDay[i / 3] ? 1 : meals;
        if (activity === 0) continue;
        const x = a[i]!, y = a[i + 1]!, z = a[i + 2]!;
        const dx = x - origin.x, dz = z - origin.z;
        if (Math.abs(dx) >= limit || Math.abs(dz) >= limit) continue;
        const d = Math.hypot(dx, y - origin.y, dz);
        if (d >= limit) continue;
        const entry = (near.length === count ? near.pop() : this.spare.pop()) ?? { d, x, y, z, activity };
        entry.d = d;
        entry.x = x;
        entry.y = y;
        entry.z = z;
        entry.activity = activity;
        let at = near.length;
        while (at && near[at - 1]!.d > d) {
          near[at] = near[at - 1]!;
          at--;
        }
        near[at] = entry;
        if (near.length === count) limit = near[count - 1]!.d;
      }
    }
  }

  /** The lit windows nearest `eye`, into `out` (x, y, z, strength 0..1; strength 0 for none). */
  lampsNear(eye: THREE.Vector3, out: readonly THREE.Vector4[]): void {
    this.nearest('lamps', eye, out.length, LAMP_FADE[1]);
    out.forEach((v, i) => {
      const l = this.near[i];
      if (l) v.set(l.x, l.y, l.z, 1 - THREE.MathUtils.smoothstep(l.d, LAMP_FADE[0], LAMP_FADE[1]));
      else v.set(0, 0, 0, 0);
    });
  }

  private readonly chimneyOut: { x: number; y: number; z: number; r: number; opacity: number }[] = [];

  /** Smoke sources follow the player's location, even when the camera orbits them. */
  chimneysNear(player: THREE.Vector3Like, count: number, hour: number) {
    this.nearest('chimneys', player, count, SMOKE_FADE[1], mealSmoke(hour));
    const out = this.chimneyOut;
    const n = this.near.length;
    out.length = n;
    for (let i = 0; i < n; i++) {
      const { x, y, z, d, activity } = this.near[i]!;
      const opacity = activity * (1 - THREE.MathUtils.smoothstep(d, ...SMOKE_FADE));
      const item = out[i];
      if (item) {
        item.x = x;
        item.y = y;
        item.z = z;
        item.r = 0.3;
        item.opacity = opacity;
      } else {
        out[i] = { x, y, z, r: 0.3, opacity };
      }
    }
    return out;
  }
}
