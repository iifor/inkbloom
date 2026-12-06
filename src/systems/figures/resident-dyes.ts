import { color, type ColorKey } from '@/content/palette';
import { hashAt } from '@/world/math/hash';

// Harmonious painterly garment palettes so every NPC gets a distinct, non-repetitive outfit.
const coatPalette: readonly ColorKey[] = [
  'teal',
  'red',
  'blue',
  'green',
  'purple',
  'orange',
  'sky',
  'pink',
  'cream',
  'charcoal',
  'yellow',
  'brown',
  'sand',
  'glass',
];
const pantsPalette: readonly ColorKey[] = [
  'charcoal',
  'blue',
  'bark',
  'brown',
  'sand',
  'cream',
  'teal',
  'green',
  'purple',
  'red',
  'stone',
];
const hairColors: readonly ColorKey[] = ['charcoal', 'bark', 'brown', 'sand', 'stone', 'cream'];
const bootColors: readonly ColorKey[] = ['bark', 'brown', 'charcoal', 'sand', 'cream', 'teal'];
const skinColors: readonly ColorKey[] = ['skinLight', 'skinWarm', 'skinDeep'];

// Index 0 keeps the original pigment.
// 1 = upper garment (coat/shirt), 2 = lower garment/trim (pants), 3 = hair, 4 = boots, 5 = skin.
export function residentDyes(seed: number): readonly number[] {
  const cloth = coatPalette[hashAt(seed, 'resident-outfit') % coatPalette.length]!;
  let pantsIdx = hashAt(seed, 'resident-pants') % pantsPalette.length;
  if (pantsPalette[pantsIdx] === cloth) pantsIdx = (pantsIdx + 1) % pantsPalette.length;
  const trim = pantsPalette[pantsIdx]!;
  const hair = hairColors[hashAt(seed, 'resident-hair') % hairColors.length]!;
  const boots = bootColors[hashAt(seed, 'resident-boots') % bootColors.length]!;
  const skin = skinColors[hashAt(seed, 'resident-skin') % skinColors.length]!;
  return [0, color(cloth), color(trim), color(hair), color(boots), color(skin)];
}

// KayKit ships separate head, body and equipment meshes plus the original atlas tile IDs.
export function kaykitDyeRole(mesh: string, tile: number): number {
  if (/_Head(?:_Hooded)?$/.test(mesh)) {
    if (tile === 1) return 3;
    return mesh.endsWith('_Hooded') && tile === 9 ? 2 : 0;
  }
  if (mesh.endsWith('_Cape')) return 2;
  if (mesh === 'Mage_Hat' && tile === 9) return 2;
  if (!/_(?:Body|ArmLeft|ArmRight)$/.test(mesh)) return 0;
  return tile === 8 ? 1 : tile === 9 ? 2 : 0;
}
