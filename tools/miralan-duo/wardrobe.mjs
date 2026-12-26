// Keep the cut, palette and bind pose independent. GLB attributes live on
// vertices split along region boundaries. No texture canvas/readback needed.
export const humanLayers = [
  ['HairUp', '束发'],
  ['Locks', '长发'],
  ['Ornaments', '发饰'],
  ['Mantle', '披肩'],
  ['Scroll|Pigments', '随身物'],
  ['Embroidery', '刺绣'],
  ['Bracers', '护腕'],
  ['Coattails', '衣尾'],
  ['Overpanel', '垂裳'],
  ['Sash', '织带'],
  ['Epaulet', '肩饰'],
];
export const spiritLayers = [
  ['Crown', '角 / 花饰'],
  ['Seal', '颈饰'],
  ['Markings', '身纹'],
  ['Ruff', '鬃毛'],
  ['TwinPlumes', '侧尾'],
];
const schemes = {
  肤色: [['skin'], ['tan'], ['honey'], ['sienna'], ['umberSkin']],
  发色: [
    ['hair', 'lock', 'shine'],
    ['plum', 'cherry', 'berry'],
    ['bronze', 'russet', 'saffron'],
    ['slate', 'pearl', 'white'],
    ['tide', 'teal', 'jade'],
  ],
  上衣: [
    ['teal', 'jade', 'tide'],
    ['coral', 'peach', 'wine'],
    ['midnight', 'trouser', 'hair'],
    ['leaf', 'mint', 'tide'],
    ['ivory', 'white', 'cream'],
  ],
  下装: [
    ['skirt', 'hem'],
    ['midnight', 'trouser'],
    ['wine', 'coral'],
    ['leather', 'russet'],
    ['cream', 'ivory'],
  ],
  鞋靴: [
    ['boot', 'cuff'],
    ['leather', 'russet'],
    ['tide', 'teal'],
    ['midnight', 'trouser'],
    ['wine', 'coral'],
  ],
  墨纹: [
    ['deep', 'ocean', 'wave', 'foam', 'ice'],
    ['mulberry', 'damson', 'rose', 'flame', 'dew'],
    ['ink', 'indigo', 'iris', 'pearl', 'light'],
    ['leather', 'bronze', 'saffron', 'sun', 'cream'],
    ['deep', 'tide', 'jade', 'mint', 'ice'],
  ],
};
// Every destination uses the same local UV interval and finish as the
// original, even when the hair and the trousers are dyed the same colour.
export const zones = ['', '上衣', '下装', '发色', '鞋靴', '肤色', '墨纹'];
export function dyeSlot(ink, tag, zone, key) {
  let property = zones[zone];
  if (ink) property = schemes.墨纹.slice(0, 2).some((a) => a.includes(key)) ? '墨纹' : '';
  else if (tag === 'Features' && zone !== 3) property = '';
  else if (tag === 'Boots' && zone !== 4) property = '';
  else if (['Ornaments', 'Pigments', 'Embroidery'].includes(tag)) property = '';
  else if (tag === 'Overpanel' && !['gold', 'sun', 'mint', 'jade', 'rose', 'peach'].includes(key))
    property = '下装';
  else if (tag === 'Mantle' && ['saffron', 'gold', 'red', 'wine', 'coral', 'peach'].includes(key))
    property = '上衣';
  const rank = schemes[property]?.find((a) => a.includes(key))?.indexOf(key) ?? { gold: 1, red: 2 }[key] ?? 0;
  return {
    zone: zones.indexOf(property),
    variants: schemes[property]?.map((set) => set[rank % set.length]) ?? [],
  };
}
export function style(mesh) {
  const g = mesh.geometry,
    { washes, parts, palette, atlas } = mesh.userData;
  const m = g.getAttribute('_inkpart'),
    pigment = g.getAttribute('_inkcolor'),
    zone = g.getAttribute('_inkdye'),
    uv = g.getAttribute('uv');
  const original = { uv: uv.array.slice(), index: g.index.array.slice(), pigment: pigment.array.slice() };
  const src = Array.from({ length: uv.count }, (_, i) => {
    const x = uv.getX(i),
      y = uv.getY(i);
    const tile = atlas.find((t) => x >= t.x && x < t.x + t.w && y >= t.y && y < t.y + t.h);
    if (!tile) throw Error(mesh.name + ' missing swatch at ' + i);
    return { tag: parts[m.getX(i)], tile, property: zones[zone.getX(i)] };
  });
  return {
    mesh,
    original,
    schemes,
    apply({ hide, choice }) {
      const ix = g.index.array;
      let count = 0;
      for (let i = 0; i < original.index.length; i += 3) {
        if (hide.has(src[original.index[i]].tag)) continue;
        for (let k = 0; k < 3; k++) ix[count++] = original.index[i + k];
      }
      ix.fill(0, count);
      g.setDrawRange(0, count);
      g.index.needsUpdate = true;
      uv.array.set(original.uv);
      pigment.array.set(original.pigment);
      for (let i = 0; i < src.length; i++) {
        const { property, tile } = src[i];
        if (choice[property] === undefined) continue;
        const dest = atlas[tile.options[choice[property]]];
        uv.array[2 * i] += dest.x - tile.x;
        uv.array[2 * i + 1] += dest.y - tile.y;
        pigment.setX(i, palette[washes.indexOf(dest.key)][1]);
      }
      uv.needsUpdate = pigment.needsUpdate = true;
    },
  };
}
export function dressedFile(source, styles, wet = false, expression = 'Auto') {
  const out = source.slice(0),
    v = new DataView(out),
    size = v.getUint32(12, true);
  const root = JSON.parse(new TextDecoder().decode(new Uint8Array(out, 20, size)));
  for (const { mesh } of styles) {
    const model = root.nodes.find((n) => n.mesh != null && n.name === (mesh.userData.name ?? mesh.name));
    const asset = root.meshes[model.mesh];
    asset.weights = asset.extras.targetNames.map((key) => Number(key === expression));
    const primitive = asset.primitives[0];
    const mappings = primitive.extensions.KHR_materials_variants.mappings;
    primitive.material = mappings.find((m) => m.variants.includes(Number(wet))).material;
    const g = mesh.geometry;
    const replace = (id, array) => {
      const a = root.accessors[id],
        view = root.bufferViews[a.bufferView];
      new Uint8Array(out, 28 + size + (view.byteOffset || 0) + (a.byteOffset || 0), array.byteLength).set(
        new Uint8Array(array.buffer, array.byteOffset, array.byteLength),
      );
    };
    replace(primitive.attributes.TEXCOORD_0, g.attributes.uv.array);
    replace(primitive.attributes._INKCOLOR, g.attributes._inkcolor.array);
    replace(primitive.indices, g.index.array);
  }
  // The binary chunk remains byte-aligned. This exporter also works if the
  // material index grows past one digit in a larger wardrobe.
  const data = new TextEncoder().encode(JSON.stringify(root)),
    length = (data.length + 3) & ~3;
  const result = new Uint8Array(out.byteLength - size + length);
  result.set(new Uint8Array(out, 0, 20));
  result.fill(32, 20, 20 + length);
  result.set(data, 20);
  result.set(new Uint8Array(out, 20 + size), 20 + length);
  const header = new DataView(result.buffer);
  header.setUint32(8, result.length, true);
  header.setUint32(12, length, true);
  return result.buffer;
}
