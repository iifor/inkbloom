/** Saved separately from the save schema: changing terrain must never move an existing world. */
/** 9: ruins fit their site (a bridge by water, a shrine on a rise, a waystation near a town);
 * farm buildings are mirrored and set a little off the plan. */
/** 10: land is damp near any fresh water (lakes and side streams too), so desert rivers carry a
 * green, farmed corridor and desert towns line them; trees gather along banks and thin out
 * gradually at a wood's edge; every link between towns is routed (and lonely towns join their
 * nearest neighbour); roads avoid steep grades; fewer ruins get a track. */
/** 11: desert settlements hard-bind to raised riverbanks or straddle both banks while avoiding
 * low swampy floodplains and steep slopes; towns take organic non-square or twin-bank riverside
 * shapes; desert/coastal towns drop Gothic cathedrals and desert towns use flat adobe roofs;
 * town waterwheels require flowing freshwater; wilderness paths can bridge north-south too. */
export type TerrainVersion = 1 | 2 | 3 | 4 | 5 | 6 | 7 | 8 | 9 | 10 | 11;
export const TERRAIN_VERSION: TerrainVersion = 11;
