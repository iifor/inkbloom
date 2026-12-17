// The arena's layout: a flat round court in coordinates of its own, centred on (0, 0). It is the
// same in every world and has nothing to do with the open world's terrain; the server judges
// hits on it and every client builds the same one (systems/arena/arena-scene.ts).
import { ARENA, ARENA_COVER, ARENA_POSTS, ARENA_STAGE, type ArenaBlock } from '@/content/arena';
import type { Box } from './hits';

export interface ArenaSite {
  readonly x: number;
  readonly z: number;
  /** Height of the paving. */
  readonly ground: number;
  readonly radius: number;
  /** Everything that stands on the paving and stops bodies and shots. */
  readonly stage: readonly Box[];
  readonly posts: readonly Box[];
  readonly cover: readonly Box[];
  /** Where players stand up, facing the middle. */
  readonly spawns: readonly { x: number; y: number; z: number; yaw: number }[];
}

/** Boxes reach a little under the paving so no gap shows. */
const SUNK = 0.4;

const box = (b: ArenaBlock): Box => ({
  min: { x: b.dx - b.w / 2, y: ARENA.floor - SUNK, z: b.dz - b.d / 2 },
  max: { x: b.dx + b.w / 2, y: ARENA.floor + b.h, z: b.dz + b.d / 2 },
});

export const ARENA_SITE: ArenaSite = {
  x: 0,
  z: 0,
  ground: ARENA.floor,
  radius: ARENA.radius,
  stage: ARENA_STAGE.map(box),
  posts: ARENA_POSTS.map(box),
  cover: ARENA_COVER.map(box),
  spawns: Array.from({ length: ARENA.spawns }, (_, i) => {
    const a = ((i + 0.5) / ARENA.spawns) * Math.PI * 2;
    const x = Math.cos(a) * ARENA.spawnRing;
    const z = Math.sin(a) * ARENA.spawnRing;
    // facing the middle (the game's yaw: 0 looks down -z)
    return { x, y: ARENA.floor, z, yaw: Math.atan2(x, z) };
  }),
};

/** Every box that stops a body or a shot inside the walls. */
export const arenaBoxes = (site: ArenaSite): Box[] => [...site.stage, ...site.posts, ...site.cover];
