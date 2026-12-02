/** A GPU may be at idle clocks after a hidden tab or a paused loop. Start with a
 * small frame, then restore the requested resolution instead of queueing full-size
 * frames before it has woken up. This does not change the quality governor. */
export class ResumeResolution {
  pixelBudget = Infinity;
  private resumedAt = -Infinity;

  /** True when resize must apply a new temporary limit. Times are milliseconds. */
  update(now: number, gap: number): boolean {
    if (gap > 500) this.resumedAt = now;
    const elapsed = now - this.resumedAt;
    const budget = elapsed < 160 ? 960 * 540 : elapsed < 320 ? 1920 * 1080 : Infinity;
    if (budget === this.pixelBudget) return false;
    this.pixelBudget = budget;
    return true;
  }
}
