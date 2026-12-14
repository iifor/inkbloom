// Every colour the renderer can draw. Indices are stored in saves and geometry, so append
// new colours at the end and never reorder. The accent palette is available to every player.

export interface ColorDef {
  readonly key: string;
  readonly name: string;
  readonly rgb: readonly [number, number, number];
  readonly accent: boolean;
  /** Drawn as solid wet ink instead of paint (the ink tide). */
  readonly solid?: boolean;
  /** How strongly brush texture shows in it, 0..1: leaves and grass are dappled and uneven,
   * plaster walls are smooth. Default 0.25. */
  readonly texture?: number;
  /** Changes with the seasons (see content/seasons.ts): ground and grass, or broadleaf crowns. */
  readonly season?: 'meadow' | 'leaf';
}

export const PALETTE = [
  { key: 'blue', name: '宝蓝', rgb: [0.27, 0.43, 0.74], accent: true },
  { key: 'red', name: '朱红', rgb: [0.84, 0.34, 0.33], accent: true },
  { key: 'orange', name: '橙', rgb: [0.94, 0.6, 0.27], accent: true },
  { key: 'yellow', name: '鹅黄', rgb: [0.96, 0.84, 0.43], accent: true },
  { key: 'green', name: '翠绿', rgb: [0.36, 0.64, 0.37], accent: true, texture: 0.4 },
  { key: 'teal', name: '青', rgb: [0.2, 0.55, 0.54], accent: true },
  { key: 'sky', name: '天蓝', rgb: [0.48, 0.73, 0.88], accent: true },
  { key: 'purple', name: '紫罗兰', rgb: [0.56, 0.44, 0.71], accent: true },
  { key: 'pink', name: '玫粉', rgb: [0.92, 0.6, 0.66], accent: true },
  { key: 'brown', name: '栗棕', rgb: [0.58, 0.39, 0.25], accent: true },
  { key: 'cream', name: '米白', rgb: [0.97, 0.93, 0.81], accent: true },
  { key: 'charcoal', name: '炭灰', rgb: [0.34, 0.35, 0.39], accent: true },
  // Natural colours outside the character accent palette.
  { key: 'grass', name: '草地', rgb: [0.47, 0.74, 0.3], accent: false, texture: 1, season: 'meadow' },
  { key: 'forest', name: '林地', rgb: [0.2, 0.45, 0.26], accent: false, texture: 1, season: 'meadow' },
  { key: 'rock', name: '岩石', rgb: [0.62, 0.58, 0.52], accent: false, texture: 0.7 },
  { key: 'water', name: '水面', rgb: [0.36, 0.7, 0.78], accent: false, texture: 0.35 },
  { key: 'sand', name: '沙土', rgb: [0.86, 0.78, 0.6], accent: false, texture: 0.5 },
  { key: 'stone', name: '石板路', rgb: [0.77, 0.75, 0.71], accent: false, texture: 0.45 },
  { key: 'bark', name: '树皮', rgb: [0.4, 0.3, 0.22], accent: false, texture: 0.6 },
  { key: 'snow', name: '雪', rgb: [0.96, 0.97, 1.0], accent: false, texture: 0.3 },
  // the ink tide's own black, darker than any paint
  { key: 'ink', name: '墨', rgb: [0.06, 0.06, 0.09], accent: false, solid: true },
  // window glass: blue-grey with the sky in it
  { key: 'glass', name: '玻璃', rgb: [0.33, 0.46, 0.56], accent: false, texture: 0.05 },
  // Seasonal plants change independently from architectural colours.
  { key: 'leaf', name: '阔叶', rgb: [0.36, 0.64, 0.37], accent: false, texture: 0.4, season: 'leaf' },
  { key: 'canopy', name: '林冠', rgb: [0.2, 0.45, 0.26], accent: false, texture: 1, season: 'leaf' },
  { key: 'cedar', name: '杉', rgb: [0.18, 0.42, 0.29], accent: false, texture: 1 },
  { key: 'sprout', name: '嫩草', rgb: [0.36, 0.64, 0.37], accent: false, texture: 0.4, season: 'meadow' },
  // player characters' skin, smooth: content/characters.ts
  { key: 'skinLight', name: '浅肤', rgb: [0.96, 0.82, 0.71], accent: false, texture: 0.1 },
  { key: 'skinWarm', name: '暖肤', rgb: [0.87, 0.67, 0.51], accent: false, texture: 0.1 },
  { key: 'skinDeep', name: '深肤', rgb: [0.55, 0.36, 0.27], accent: false, texture: 0.1 },
  { key: 'clayTile', name: '陶瓦', rgb: [0.68, 0.36, 0.26], accent: false, texture: 0.38 },
  { key: 'slateTile', name: '青瓦', rgb: [0.32, 0.43, 0.45], accent: false, texture: 0.35 },
  { key: 'limewash', name: '灰泥', rgb: [0.9, 0.82, 0.66], accent: false, texture: 0.26 },
] as const satisfies readonly ColorDef[];

export type ColorKey = (typeof PALETTE)[number]['key'];

const INDEX = new Map<string, number>(PALETTE.map((c, i) => [c.key, i]));

/** Palette index of a colour key. Throws on typos so content errors surface at load. */
export function color(key: ColorKey): number {
  const i = INDEX.get(key);
  if (i === undefined) throw new Error(`Unknown colour: ${key}`);
  return i;
}

export const ACCENT_COLORS: readonly number[] = PALETTE.flatMap((c, i) => (c.accent ? [i] : []));

/** The shader has a fixed-size palette array; keep the palette under this. */
export const MAX_COLORS = 32;
if (PALETTE.length > MAX_COLORS) throw new Error('Palette exceeds shader capacity');

// Render-only tags above both bands reserved for petals. Never stored in a save.
export const LANTERN_BASE = 3 * MAX_COLORS;
