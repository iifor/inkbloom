import { hashAt, unit } from '../math/hash';
import type { Square } from './gates';
import type { Site } from './site';

export type SettlementFormKind = 'riverside' | 'ribbon' | 'crescent' | 'cluster';

export interface SettlementForm {
  readonly kind: SettlementFormKind;
  /** Whether a grid cell lies inside this settlement's organic built footprint. */
  allowCell(ix: number, iz: number): boolean;
  /** Optional street targets along both riverbanks (for twin-bank riverside towns). */
  readonly bankTargets: readonly number[];
}

/**
 * Derive an organic, non-square settlement footprint inside the n×n storage raster (terrain v11).
 * - If a real river crosses the town, lay a twin-bank corridor hugging both banks of the water.
 * - Otherwise pick a deterministic non-square form: linear ribbon, curved crescent, or organic cluster.
 */
export function createSettlementForm(site: Site, square: Square): SettlementForm {
  const { n, cell, water, slope, idx } = site;
  const total = n * n;
  let waterCount = 0;
  for (let i = 0; i < total; i++) if (water[i]) waterCount++;

  const sqx = square.x / cell;
  const sqz = square.z / cell;
  const cx = n / 2;
  const cz = n / 2;

  if (waterCount >= Math.max(24, Math.floor(n * 1.4))) {
    // Multi-source BFS for exact grid distance to river cells in O(n^2).
    const dist = new Uint16Array(total).fill(0xffff);
    const queue = new Int32Array(total);
    let head = 0,
      tail = 0;
    for (let i = 0; i < total; i++) {
      if (water[i]) {
        dist[i] = 0;
        queue[tail++] = i;
      }
    }
    while (head < tail) {
      const i = queue[head++]!;
      const x = i % n;
      const z = (i - x) / n;
      const next = dist[i]! + 1;
      if (x > 0 && dist[i - 1]! > next) {
        dist[i - 1] = next;
        queue[tail++] = i - 1;
      }
      if (x + 1 < n && dist[i + 1]! > next) {
        dist[i + 1] = next;
        queue[tail++] = i + 1;
      }
      if (z > 0 && dist[i - n]! > next) {
        dist[i - n] = next;
        queue[tail++] = i - n;
      }
      if (z + 1 < n && dist[i + n]! > next) {
        dist[i + n] = next;
        queue[tail++] = i + n;
      }
    }

    // Twin-bank ribbon hugging both sides of the river (about 36-68 m back from each bank).
    const bankReach = Math.max(9, Math.min(17, Math.round(n * 0.23)));
    const bankTargets: number[] = [];
    const stride = Math.max(5, Math.round(n / 6));
    for (let iz = 4; iz < n - 4; iz += stride) {
      let westBest = -1;
      let eastBest = -1;
      for (let ix = 4; ix < n - 4; ix++) {
        const i = idx(ix, iz);
        if (water[i] || slope[i]! > 0.36) continue;
        const d = dist[i]!;
        if (d < 3 || d > 5) continue;
        // Distinguish west bank (water to +x) vs east bank (water to -x) so both sides develop streets.
        const waterEast = ix + d < n && water[idx(ix + d, iz)];
        const waterWest = ix - d >= 0 && water[idx(ix - d, iz)];
        if (waterEast && westBest < 0) westBest = i;
        if (waterWest) eastBest = i;
      }
      if (westBest >= 0) bankTargets.push(westBest);
      if (eastBest >= 0 && eastBest !== westBest) bankTargets.push(eastBest);
    }

    return {
      kind: 'riverside',
      bankTargets,
      allowCell(ix, iz) {
        if (ix < 2 || iz < 2 || ix >= n - 2 || iz >= n - 2) return false;
        if (Math.hypot(ix + 0.5 - sqx, iz + 0.5 - sqz) <= 6.5) return true;
        return dist[idx(ix, iz)]! <= bankReach;
      },
    };
  }

  const forms: readonly Exclude<SettlementFormKind, 'riverside'>[] = ['ribbon', 'crescent', 'cluster'];
  const kind = forms[hashAt(site.seed, 'settlement-form') % forms.length]!;
  const angle = unit(hashAt(site.seed, 'settlement-axis')) * Math.PI;
  const ca = Math.cos(angle);
  const sa = Math.sin(angle);
  const bend = unit(hashAt(site.seed, 'settlement-bend')) < 0.5 ? 1 : -1;
  const half = n / 2;

  return {
    kind,
    bankTargets: [],
    allowCell(ix, iz) {
      if (ix < 2 || iz < 2 || ix >= n - 2 || iz >= n - 2) return false;
      const dx = ix + 0.5 - cx;
      const dz = iz + 0.5 - cz;
      if (Math.hypot(ix + 0.5 - sqx, iz + 0.5 - sqz) <= 6) return true;
      const u = dx * ca + dz * sa;
      const v = -dx * sa + dz * ca;
      if (kind === 'ribbon') {
        // Elongated corridor with a slight natural curve (~2:1 aspect, non-square).
        const wave = bend * half * 0.1 * Math.sin((u / (half * 0.72)) * Math.PI);
        return Math.abs(u) <= half * 0.86 && Math.abs(v - wave) <= half * 0.42;
      }
      if (kind === 'crescent') {
        // Curved arc / L-shaped hamlet wrapping around an open edge.
        const r = Math.hypot(u, v - bend * half * 0.28);
        return r >= half * 0.24 && r <= half * 0.86 && v * bend <= half * 0.36;
      }
      // Organic two-lobe cluster: main hamlet + off-axis satellite wing.
      const mainLobe = Math.hypot((u + half * 0.1) / (half * 0.68), v / (half * 0.5)) <= 1;
      const sideLobe = Math.hypot((u - half * 0.36) / (half * 0.4), (v - bend * half * 0.28) / (half * 0.36)) <= 1;
      return mainLobe || sideLobe;
    },
  };
}
