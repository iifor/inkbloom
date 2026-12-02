/** A fixed terrain grid, split from the east to the south corner like the rendered mesh.
 * Nearby foot vertices usually share a cell. Reuse that cell's immutable samples while
 * retaining the original arithmetic and lazily querying only the corners actually needed.
 * Each terrain/road surface owns its own sampler; no state is shared between worlds. */
export function heightInterpolator(
  cell: number,
  sample: (ix: number, iz: number) => number,
): (x: number, z: number) => number {
  let lastX = NaN,
    lastZ = NaN,
    known = 0;
  let northWest = 0,
    east = 0,
    south = 0,
    southEast = 0;
  return (x, z) => {
    const gx = x / cell,
      gz = z / cell;
    const ix = Math.floor(gx),
      iz = Math.floor(gz);
    const u = gx - ix,
      v = gz - iz;
    if (ix !== lastX || iz !== lastZ) {
      lastX = ix;
      lastZ = iz;
      known = 0;
    }
    if (u === 0 && v === 0) {
      if (!(known & 1)) {
        northWest = sample(ix, iz);
        known |= 1;
      }
      return northWest;
    }
    if (!(known & 2)) {
      east = sample(ix + 1, iz);
      known |= 2;
    }
    if (!(known & 4)) {
      south = sample(ix, iz + 1);
      known |= 4;
    }
    if (u + v <= 1) {
      if (!(known & 1)) {
        northWest = sample(ix, iz);
        known |= 1;
      }
      return (1 - u - v) * northWest + u * east + v * south;
    }
    if (!(known & 8)) {
      southEast = sample(ix + 1, iz + 1);
      known |= 8;
    }
    return (u + v - 1) * southEast + (1 - v) * east + (1 - u) * south;
  };
}
