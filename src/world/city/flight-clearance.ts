import type { CityLayout } from './layout';

/** A conservative height above the town's solid scenery, including roofs and tree crowns.
 * Construction can keep yielding while the player flies above this height.
 * The geometry regression tests check the bound against generated towns. */
export function cityFlightClearance(city: CityLayout): number {
  let ground = 0;
  for (const height of city.heights) ground = Math.max(ground, height);
  // Boundaries, bridges, wells and the altar are all below this allowance.
  let top = ground + 12;
  if (city.cathedral) top = Math.max(top, city.cathedral.base + 29 * city.cathedral.scale);
  for (const b of city.buildings) top = Math.max(top, b.base + b.height + 2 * Math.max(b.hw, b.hd) + 4);
  for (const tree of city.trees) top = Math.max(top, tree.y + tree.height * 2);
  if (city.wheel) top = Math.max(top, city.wheel.y + city.wheel.r * 2 + 4);
  return top + 4;
}
