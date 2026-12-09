/** The body volume used by ranged faction attacks. Distances are measured from
 * the eye along a unit direction; the caller supplies the wall or range limit. */
export const ROLE_BODY_HEIGHT = 1.1;
export function bodyRayDistance(distanceSquared: number, ahead: number, limit: number): number | null {
  const chord = 0.8 ** 2 - Math.max(0, distanceSquared - ahead * ahead);
  if (chord < 0) return null;
  const half = Math.sqrt(chord);
  if (ahead + half <= 0) return null;
  const entry = Math.max(0, ahead - half);
  return entry < limit ? entry : null;
}
