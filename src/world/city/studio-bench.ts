import { groundAt, type Building, type CityLayout, ROAD_NONE } from './layout';

/** A waist-high mixing bench beside the entrance, on the same ground as its operator. */
export function studioBench(layout: CityLayout, b: Building) {
  const halfWidth = 0.77,
    halfDepth = 0.31;
  if (b.hw < 3 || (b.garden > 0 && b.garden < 3.2)) return;
  const c = Math.cos(b.angle),
    s = Math.sin(b.angle);
  const point = (u: number, out: number) => ({
    x: b.x + c * u + s * (b.hd + out),
    z: b.z - s * u + c * (b.hd + out),
  });
  for (const sign of [1, -1]) {
    const u = sign * Math.min(2.65, b.hw - halfWidth - 0.18);
    const center = point(u, 1.24),
      stand = point(u, 2.52);
    const corners = [-halfWidth, halfWidth].flatMap((side) =>
      [-halfDepth, halfDepth].map((end) => point(u + side, 1.24 + end)),
    );
    const heights = corners.map((p) => groundAt(layout, p.x, p.z));
    const top = Math.max(...heights) + 0.85;
    if (
      Math.max(...heights) - Math.min(...heights) > 0.28 ||
      Math.abs(top - groundAt(layout, stand.x, stand.z) - 0.85) > 0.25
    )
      continue;
    if (
      [...corners, stand].some((p) => {
        const ix = Math.floor((p.x - layout.ox) / layout.cell),
          iz = Math.floor((p.z - layout.oz) / layout.cell);
        if (ix < 0 || iz < 0 || ix >= layout.n || iz >= layout.n) return true;
        const i = iz * layout.n + ix;
        return (
          layout.water[i] ||
          (p !== stand && layout.roads[i] !== ROAD_NONE) ||
          (layout.buildingOf[i] && layout.buildingOf[i] !== b.id + 1) ||
          layout.trees.some((t) => Math.hypot(t.x - p.x, t.z - p.z) < 1.1)
        );
      })
    )
      continue;
    return {
      ...center,
      stand: { ...stand, facing: b.angle + Math.PI },
      top,
      floor: Math.min(...heights),
      halfWidth,
      halfDepth,
    };
  }
}
