import { surface } from './motion.mjs';
import { deflateSync, crc32 } from 'node:zlib';
import { dyeSlot } from './wardrobe.mjs';
import { finishFor, sample } from './paint.mjs';
import { clamp } from './forms.mjs';

// Lossless RGB8 with a horizontal differencing pass. Swatch edges are
// extruded into the gutters for filtering on distant meshes.
function png(w, h, rgb) {
  const word = (n) => {
    const b = Buffer.alloc(4);
    b.writeUInt32BE(n);
    return b;
  };
  const chunk = (name, b) => {
    const data = Buffer.concat([Buffer.from(name), b]);
    return Buffer.concat([word(b.length), data, word(crc32(data))]);
  };
  const pitch = w * 3,
    raw = Buffer.alloc((pitch + 1) * h);
  for (let y = 0; y < h; y++) {
    const row = y * (pitch + 1);
    raw[row] = 1;
    for (let i = 0; i < pitch; i++) {
      const j = y * pitch + i;
      raw[row + i + 1] = rgb[j] - (i < 3 ? 0 : rgb[j - 3]);
    }
  }
  return Buffer.concat([
    Buffer.from('89504e470d0a1a0a', 'hex'),
    chunk('IHDR', Buffer.concat([word(w), word(h), Buffer.from([8, 2, 0, 0, 0])])),
    chunk('IDAT', deflateSync(raw, { level: 7 })),
    chunk('IEND', Buffer.alloc(0)),
  ]);
}
const sizes = {
  scrollwork: 256,
  jacquard: 160,
  portrait: 384,
  lagoon: 256,
  citrine: 256,
  spiritEye: 192,
  brocade: 256,
  muzzle: 256,
  pelt: 192,
  hair: 160,
  plume: 128,
  silk: 160,
  sash: 128,
  hide: 128,
  crystal: 128,
  liner: 64,
  skin: 64,
  throat: 64,
  muscle: 96,
  lacquer: 64,
  gilt: 96,
};
const byte = (n) => Math.round(clamp(n / 255) * 255);
export function paintAtlas(mesh, colors, f, ink) {
  const tiles = [],
    unique = new Map(),
    vertex = [];
  for (let i = 0; i < mesh.p.length; i++) {
    const tag = mesh.parts[mesh.regions[i]],
      key = mesh.wash[i];
    const kind = mesh.finish[i] ?? finishFor(tag, key, ink);
    const { zone, variants } = dyeSlot(ink, tag, mesh.dye[i], key);
    mesh.dye[i] = zone;
    const group = kind + '-' + variants.join(',');
    const add = (pigment) => {
      const id = group + '/' + pigment;
      if (!unique.has(id)) {
        unique.set(id, tiles.length);
        tiles.push({ kind, key: pigment, size: sizes[kind] ?? 96, options: [] });
      }
      return unique.get(id);
    };
    const tile = tiles[add(key)];
    if (variants.length && !tile.options.length) {
      const menu = variants.map(add);
      tile.options = menu;
      for (const dst of menu) tiles[dst].options = menu;
    }
    vertex.push(tile);
  }
  const w = 2048;
  // Pack the square swatches on a small skyline. Smaller motifs can
  // fill the open corners beside the larger portrait and embroidery.
  const step = 32,
    columns = new Uint16Array(w / step);
  for (const tile of tiles.slice().sort((a, b) => b.size - a.size)) {
    const span = tile.size / step;
    if (!Number.isInteger(span)) throw Error('Unaligned swatch ' + tile.kind);
    let top = Infinity,
      slot = 0;
    for (let i = 0; i <= columns.length - span; i++) {
      const y = Math.max(...columns.subarray(i, i + span));
      if (y < top) {
        top = y;
        slot = i;
      }
    }
    tile.left = slot * step;
    tile.top = top;
    columns.fill(top + tile.size, slot, slot + span);
  }
  const h = Math.max(...columns);
  if (h > 2048) throw Error('Atlas packing exceeds 2K: ' + h);
  const albedo = Buffer.alloc(w * h * 3),
    mr = Buffer.alloc((w * h * 3) / 16),
    glow = Buffer.alloc(mr.length);
  const soaked = Buffer.alloc(albedo.length),
    wetFinish = Buffer.alloc(mr.length);
  const border = 0.102;
  for (const { key, kind, size, left, top } of tiles) {
    // One four-row accumulator per swatch. Filter each block locally so
    // a subpixel thread cannot leak into a neighbour's material.
    const filter = new Float64Array((5 * size) / 4);
    const [absorb, roughness] = surface(kind);
    const gain = (1 - absorb) ** (1 / 2.2);
    const base = colors[key][0].match(/../g).map((s) => parseInt(s, 16));
    const coord = (i) => clamp(((i + 0.5) / size - border) / (1 - 2 * border));
    for (let j = 0; j < size; j++) {
      const v = coord(j);
      for (let i = 0; i < size; i++) {
        const pixel = sample(kind, base, coord(i), v, f, ink);
        const a = 3 * ((top + j) * w + left + i);
        for (let k = 0; k < 3; k++) {
          albedo[a + k] = byte(pixel[k]);
          soaked[a + k] = byte(albedo[a + k] * gain);
        }
        if (pixel.length !== 6 || !pixel.every(Number.isFinite)) throw Error('Invalid material ' + kind);
        const offset = 5 * (i >> 2);
        // Average microfacet alpha (roughness squared) and emission energy.
        filter[offset] += pixel[3] ** 2;
        filter[offset + 1] += pixel[4];
        for (let k = 0; k < 3; k++) filter[offset + 2 + k] += albedo[a + k] ** 2 * pixel[5];
        if ((i & 3) !== 3 || (j & 3) !== 3) continue;
        const b = 3 * (((top + j) >> 2) * (w >> 2) + ((left + i) >> 2));
        mr[b + 1] = byte(Math.sqrt(filter[offset] / 16) * 255);
        wetFinish[b + 1] = Math.min(mr[b + 1], byte(roughness * 255));
        wetFinish[b + 2] = mr[b + 2] = byte((filter[offset + 1] / 16) * 255);
        for (let k = 0; k < 3; k++) glow[b + k] = byte(Math.sqrt(filter[offset + 2 + k] / 16));
        filter.fill(0, offset, offset + 5);
      }
    }
  }
  const uv = mesh.uv.map((v, i) => {
    const t = vertex[i >> 1],
      local = (border + v * (1 - 2 * border)) * t.size;
    return i % 2 ? (t.top + local) / h : (t.left + local) / w;
  });
  const atlas = tiles.map(({ key, kind, size, left, top, options }) => ({
    key,
    kind,
    x: left / w,
    y: top / h,
    w: size / w,
    h: size / h,
    options,
  }));
  console.log('Painted', tiles.length, 'swatches', w, h);
  return {
    uv,
    atlas,
    finishes: vertex.map((t) => t.kind),
    maps: [
      ['Pigments', png(w, h, albedo)],
      ['Finish', png(w / 4, h / 4, mr)],
      ['Luminescence', png(w / 4, h / 4, glow)],
      ['RainPigments', png(w, h, soaked)],
      ['RainFinish', png(w / 4, h / 4, wetFinish)],
    ],
  };
}
