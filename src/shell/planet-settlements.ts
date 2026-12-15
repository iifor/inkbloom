import type { CityApi } from '@/game/types';
import { hasFootprint } from '@/world/planet/footprints';
import type { Direction, PlanetSurface } from '@/world/planet/surface';
import type { WorldState } from '@/world/state';
import { settlementKind } from '@/world/wilderness/place-names';

const labels = { home: '明澜村落', returned: '明澜村落 · 祭坛修过', ink: '玄墨聚落' };

export interface PlanetSettlement {
  direction: Direction;
  kind: keyof typeof labels;
  name: string;
}

/** World saves are shared, footprints are personal. Opening the atlas must not build town layouts. */
export function knownSettlements(
  planet: PlanetSurface,
  state: Pick<WorldState, 'cities' | 'explored'>,
  registry: Pick<CityApi, 'entranceOf' | 'byId'>,
): PlanetSettlement[] {
  const marks: PlanetSettlement[] = [];
  if (!state.explored.size) return marks;
  for (const [id, town] of state.cities) {
    const point = registry.entranceOf(id);
    if (!point || !hasFootprint(state.explored, planet, point)) continue;
    const kind = settlementKind(town.peaceful, town.completed);
    const name = registry.byId(id)?.name;
    marks.push({
      direction: planet.direction(point.x, point.z),
      kind,
      name: name ? name + '\n' + labels[kind] : labels[kind],
    });
  }
  return marks;
}

export interface LabelBox {
  x: number;
  y: number;
  halfWidth: number;
  halfHeight: number;
}

/** Screen percentages, like the rest of the globe projection. Never move a mark to a different town. */
export function settlementLabelY(
  box: LabelBox,
  occupied: readonly LabelBox[],
  pin?: LabelBox,
): number | undefined {
  const { x, y, halfWidth, halfHeight } = box;
  const clear = (candidate: number, b: LabelBox) =>
    Math.abs(x - b.x) > halfWidth + b.halfWidth + 0.6 ||
    Math.abs(candidate - b.y) > halfHeight + b.halfHeight + 0.6;
  const candidates = pin && !clear(y, pin)
    ? [pin.y - pin.halfHeight - halfHeight - 1, pin.y + pin.halfHeight + halfHeight + 1]
    : [y];
  return candidates.find(candidate =>
    Math.hypot(Math.abs(x - 50) + halfWidth, Math.abs(candidate - 50) + halfHeight) < 49 &&
    occupied.every(b => clear(candidate, b))
  );
}
