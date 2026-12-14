// Decorative wilderness plants and mineral deposits. Each kind rolls once per chunk.
import type { BiomeKey } from './biomes';
import { color } from './palette';

export type Placement = 'land' | 'shore' | 'high' | 'shallows';

export interface SceneryType {
  readonly key: string;
  readonly name: string;
  readonly biomes: readonly BiomeKey[];
  readonly placement: Placement;
  readonly colors: readonly number[];
  /** Chance per chunk that this kind appears (0..1). */
  readonly perChunk: number;
  /** Natural colour of the underlying plant or rock. */
  readonly base: number;
  /** Optional continent restriction for regional plants and minerals. */
  readonly continents?: readonly string[];
}

export const SCENERY_TYPES = [
  {
    key: 'flowers',
    name: '花田',
    biomes: ['grassland'],
    placement: 'land',
    colors: [color('yellow'), color('orange'), color('pink'), color('red')],
    perChunk: 0.9,
    base: color('grass'),
  },
  {
    key: 'berries',
    name: '浆果丛',
    biomes: ['forest'],
    placement: 'land',
    colors: [color('purple'), color('red'), color('blue')],
    perChunk: 0.8,
    base: color('forest'),
  },
  {
    key: 'ore',
    name: '矿脉',
    biomes: ['mountain'],
    placement: 'high',
    colors: [color('teal'), color('brown'), color('sky'), color('charcoal')],
    perChunk: 0.8,
    base: color('rock'),
  },
  {
    key: 'reeds',
    name: '芦苇丛',
    biomes: ['grassland', 'forest', 'water'],
    placement: 'shore',
    colors: [color('green'), color('teal'), color('sky')],
    perChunk: 0.6,
    base: color('sand'),
  },
  {
    key: 'shells',
    name: '扇贝滩',
    biomes: ['grassland', 'forest', 'water'],
    placement: 'shallows',
    colors: [color('cream')],
    perChunk: 0.38,
    base: color('sand'),
  },
  // Keep regional scenery at the end. Kind indices are part of the stable site IDs.
  {
    key: 'ochre',
    name: '赭石岩',
    biomes: ['grassland', 'forest', 'mountain'],
    placement: 'land',
    colors: [color('orange'), color('brown'), color('yellow'), color('red')],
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
    perChunk: 0.65,
    base: color('sand'),
    continents: ['落灯'],
  },
] as const satisfies readonly SceneryType[];
