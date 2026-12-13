/** Accumulate elapsed time so distant animation keeps its original playback speed. */
export class AnimationCadence {
  private elapsed = 0;
  private phase: number;
  constructor(seed = 0) {
    this.phase = (((seed % 17) + 17) % 17 / 17) * 0.1;
  }
  step(dt: number, distanceSquared = 0): number {
    this.elapsed += dt;
    this.phase += dt;
    const interval = distanceSquared < 20 ** 2 ? 0 : distanceSquared < 45 ** 2 ? 1 / 30 : 1 / 15;
    if (this.phase + 1e-8 < interval) return 0;
    this.phase = interval ? this.phase % interval : 0;
    if (interval - this.phase < 1e-8) this.phase = 0;
    const elapsed = this.elapsed;
    this.elapsed = 0;
    return elapsed;
  }
}
