// Each wall face, roof, door or patch of ground has a fixed architectural
// material. The byte per surface mirrors village control for rendering.
import { hashInts } from '../math/hash';

export const XUANMO_SURFACE = 0;
export const MINGLAN_SURFACE = 1;
export type SurfaceKind = 'wall' | 'roof' | 'door' | 'ground';

export interface SurfaceInfo {
  readonly kind: SurfaceKind;
  /** City chunk containing this surface. */
  readonly chunk: number;
  /** Original colour (palette index). */
  readonly color: number;
  /** Area in square metres. */
  readonly area: number;
  /** Centre in city-local metres, for effects that sweep across a chunk. */
  readonly x: number;
  readonly z: number;
}

const KIND_CODE: Record<SurfaceKind, number> = { wall: 1, roof: 2, door: 3, ground: 4 };
const fingerprints = new WeakMap<readonly SurfaceInfo[], number>();

/**
 * Identifies a skeleton's surface list. Saved states are only valid against the skeleton
 * they were made for: if generator code or content changes the list, the fingerprint
 * changes and the visual state is reconstructed from the controlling faction.
 */
export function surfaceFingerprint(infos: readonly SurfaceInfo[]): number {
  let f = fingerprints.get(infos);
  if (f !== undefined) return f;
  f = hashInts(0x5eed, infos.length);
  for (const s of infos) f = hashInts(f, KIND_CODE[s.kind], s.chunk, Math.round(s.area * 10));
  fingerprints.set(infos, f);
  return f;
}
