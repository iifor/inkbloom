/** Models face local -Z. Keep the last planted heading when movement settles. */
export function walkHeading(yaw: number, vx: number, vz: number, dt: number): number {
  if (vx * vx + vz * vz < 0.12 ** 2) return yaw;
  const delta = Math.atan2(-vx, -vz) - yaw;
  return yaw + Math.atan2(Math.sin(delta), Math.cos(delta)) * -Math.expm1(-16 * dt);
}
