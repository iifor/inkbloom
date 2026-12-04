import type { PlanetGeography } from '@/world/planet/geography';
import { WATER_LEVEL } from '@/world/wilderness/water-level';

export const CRUISE_SAMPLES = 65;
const STEP = 2048;
export const CRUISE_SPAN = CRUISE_SAMPLES * STEP;
type Coast = Pick<PlanetGeography, 'coast'>;
type Height = ((x: number, z: number) => number) | undefined;
interface Survey {
  readonly x: number;
  readonly z: number;
  readonly data: Uint8Array;
  readonly planet: Coast;
  readonly heightAt: Height;
}

/** Build aerial coast coverage across frames, publishing only complete grids. */
export class CruiseCoastSurvey {
  private published?: Survey;
  private pending?: { survey: Survey; previous?: Survey; index: number };

  update(planet: Coast, x: number, z: number, heightAt: Height, budgetMs = 1): Survey | undefined {
    const cx = Math.round(x / STEP) * STEP,
      cz = Math.round(z / STEP) * STEP;
    const same = (s: Survey | undefined) =>
      s?.planet === planet && s.heightAt === heightAt && s.x === cx && s.z === cz;
    if (same(this.published)) {
      this.pending = undefined;
      return;
    }
    if (!same(this.pending?.survey)) {
      const previous = this.published;
      this.pending = {
        survey: { x: cx, z: cz, data: new Uint8Array(CRUISE_SAMPLES ** 2 * 2), planet, heightAt },
        previous: previous?.planet === planet && previous.heightAt === heightAt ? previous : undefined,
        index: 0,
      };
    }
    const job = this.pending!,
      { survey, previous } = job;
    const dx = previous ? (cx - previous.x) / STEP : 0,
      dz = previous ? (cz - previous.z) / STEP : 0;
    const until = performance.now() + budgetMs;
    const byte = (value: number) => Math.round(255 * Math.max(0, Math.min(1, value)));
    while (job.index < CRUISE_SAMPLES ** 2 && performance.now() < until) {
      const row = Math.floor(job.index / CRUISE_SAMPLES),
        col = job.index % CRUISE_SAMPLES;
      const i = job.index++ * 2;
      if (
        previous &&
        col + dx >= 0 &&
        col + dx < CRUISE_SAMPLES &&
        row + dz >= 0 &&
        row + dz < CRUISE_SAMPLES
      ) {
        const j = ((row + dz) * CRUISE_SAMPLES + col + dx) * 2;
        survey.data[i] = previous.data[j]!;
        survey.data[i + 1] = previous.data[j + 1]!;
      } else {
        const wx = cx + (col - (CRUISE_SAMPLES - 1) / 2) * STEP;
        const wz = cz + (row - (CRUISE_SAMPLES - 1) / 2) * STEP;
        const coast = planet.coast(wx, wz);
        const height = coast > 0 ? (heightAt?.(wx, wz) ?? 10) : WATER_LEVEL - 32;
        survey.data[i] = byte(0.5 + coast / (8 * STEP));
        survey.data[i + 1] = byte((height - WATER_LEVEL + 32) / 128);
      }
    }
    if (job.index < CRUISE_SAMPLES ** 2) return;
    this.pending = undefined;
    this.published = survey;
    return survey;
  }
}
