// Wilderness pigment sources as data. Each chunk rolls once per kind (`perChunk` is the
// chance) and places it on a cell that matches `biomes` and `placement`. Harvesting gives
// `amount` of one of `colors` (picked per source) plus `ink`, and unlocks that colour.
import type { BiomeKey } from './biomes';
import { color } from './palette';

export type Placement = 'land' | 'shore' | 'high' | 'shallows';

export interface PigmentSourceDef {
  readonly key: string;
  readonly name: string;
  readonly biomes: readonly BiomeKey[];
  readonly placement: Placement;
  readonly colors: readonly number[];
  readonly amount: number;
  readonly ink: number;
  /** Chance per chunk that this kind appears (0..1). */
  readonly perChunk: number;
  /** Natural colour of the plant/rock the pigment grows on. */
  readonly base: number;
  /** Optional continent restriction (e.g. ['赭泉']) for regional specialty pigment sources. */
  readonly continents?: readonly string[];
}

export const PIGMENT_SOURCES = [
  {
    key: 'flowers',
    name: '花田',
    biomes: ['grassland'],
    placement: 'land',
    colors: [color('yellow'), color('orange'), color('pink'), color('red')],
    amount: 3,
    ink: 2,
    perChunk: 0.9,
    base: color('grass'),
  },
  {
    key: 'berries',
    name: '浆果丛',
    biomes: ['forest'],
    placement: 'land',
    colors: [color('purple'), color('red'), color('blue')],
    amount: 3,
    ink: 3,
    perChunk: 0.8,
    base: color('forest'),
  },
  {
    key: 'ore',
    name: '矿脉',
    biomes: ['mountain'],
    placement: 'high',
    colors: [color('teal'), color('brown'), color('sky'), color('charcoal')],
    amount: 4,
    ink: 4,
    perChunk: 0.8,
    base: color('rock'),
  },
  {
    key: 'reeds',
    name: '芦苇丛',
    biomes: ['grassland', 'forest', 'water'],
    placement: 'shore',
    colors: [color('green'), color('teal'), color('sky')],
    amount: 3,
    ink: 2,
    perChunk: 0.6,
    base: color('sand'),
  },
  {
    key: 'shells',
    name: '扇贝滩',
    biomes: ['grassland', 'forest', 'water'],
    placement: 'shallows',
    colors: [color('cream')],
    amount: 2,
    ink: 1,
    perChunk: 0.38,
    base: color('sand'),
  },
  // Continent-specific specialty sources (appended to preserve existing kind indices).
  {
    key: 'ochre',
    name: '赭石岩',
    biomes: ['grassland', 'forest', 'mountain'],
    placement: 'land',
    colors: [color('orange'), color('brown'), color('yellow'), color('red')],
    amount: 5,
    ink: 4,
    perChunk: 0.72,
    base: color('sand'),
    continents: ['赭泉'],
  },
  {
    key: 'snowlotus',
    name: '高山雪莲',
    biomes: ['mountain', 'grassland'],
    placement: 'high',
    colors: [color('sky'), color('cream'), color('purple')],
    amount: 5,
    ink: 4,
    perChunk: 0.65,
    base: color('rock'),
    continents: ['枕岚'],
  },
  {
    key: 'coral',
    name: '珊瑚滩',
    biomes: ['grassland', 'forest', 'water'],
    placement: 'shallows',
    colors: [color('pink'), color('teal'), color('orange'), color('red')],
    amount: 5,
    ink: 3,
    perChunk: 0.65,
    base: color('sand'),
    continents: ['落灯'],
  },
] as const satisfies readonly PigmentSourceDef[];
