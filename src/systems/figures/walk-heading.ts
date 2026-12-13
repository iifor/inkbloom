/** Models face local -Z. Keep the last planted heading when movement settles. */
export function walkHeading(yaw: number, vx: number, vz: number, dt: number): number {
  if (vx * vx + vz * vz < 0.12 ** 2) return yaw;
  const delta = Math.atan2(-vx, -vz) - yaw;
  return yaw + Math.atan2(Math.sin(delta), Math.cos(delta)) * -Math.expm1(-16 * dt);
}

/** Include diagonal backsteps, but leave strafing and tiny lateral drift alone. */
export function backpedaling(yaw: number, vx: number, vz: number): boolean {
  const speed = Math.hypot(vx, vz);
  return speed > 0.12 && vx * Math.sin(yaw) + vz * Math.cos(yaw) > 0.1 * speed;
}
