/** Saved separately from the save schema: changing terrain must never move an existing world. */
/** 9: ruins fit their site (a bridge by water, a shrine on a rise, a waystation near a town);
 * farm buildings are mirrored and set a little off the plan. */
export type TerrainVersion = 1 | 2 | 3 | 4 | 5 | 6 | 7 | 8 | 9;
export const TERRAIN_VERSION: TerrainVersion = 9;
