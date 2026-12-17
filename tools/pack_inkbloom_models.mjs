// Pack the four InkBloom heroes (two people, two ink beasts) for release, without changing what
// they look like: vertices, skin and clips through the meshopt codec with no filter or
// quantisation, textures as lossless WebP. The `Rain` material variant, which the game never
// shows, is left out. Every buffer is decoded again and compared before a file is written.
//
//   node tools/pack_inkbloom_models.mjs <folder whose node_modules has meshoptimizer and sharp>
//
// Run after copying fresh exports into public/models/inkbloom (art/models/inkbloom/README.md).
// Running it twice is harmless.
import { readFileSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { resolve } from 'node:path';
import { gzipSync } from 'node:zlib';
import { MeshoptDecoder } from 'three/examples/jsm/libs/meshopt_decoder.module.js';

if (!process.argv[2]) throw new Error('usage: pack_inkbloom_models.mjs <folder with meshoptimizer and sharp>');
const require = createRequire(resolve(process.argv[2], 'package.json'));
const { MeshoptEncoder } = require('meshoptimizer');
const sharp = require('sharp');
await Promise.all([MeshoptDecoder.ready, MeshoptEncoder.ready]);

const CODEC = 'EXT_meshopt_compression';
const BYTES = { 5120: 1, 5121: 1, 5122: 2, 5123: 2, 5125: 4, 5126: 4 };
const PARTS = { SCALAR: 1, VEC2: 2, VEC3: 3, VEC4: 4, MAT4: 16 };
const folder = new URL('../public/models/inkbloom/', import.meta.url);
const size = (bytes) => gzipSync(bytes, { level: 9 }).length;

/** Keep the default material of each primitive, and only the textures those use. */
function dropVariants(json) {
  const primitives = json.meshes.flatMap((m) => m.primitives);
  for (const p of primitives) {
    delete p.extensions?.KHR_materials_variants;
    if (p.extensions && !Object.keys(p.extensions).length) delete p.extensions;
  }
  delete json.extensions?.KHR_materials_variants;
  if (json.extensions && !Object.keys(json.extensions).length) delete json.extensions;
  json.extensionsUsed = (json.extensionsUsed ?? []).filter((e) => e !== 'KHR_materials_variants');
  const keep = (list, used) => {
    const order = [...new Set(used)].sort((a, b) => a - b);
    return [order.map((i) => list[i]), new Map(order.map((from, to) => [from, to]))];
  };
  const [materials, material] = keep(json.materials, primitives.map((p) => p.material));
  for (const p of primitives) p.material = material.get(p.material);
  const slots = materials.flatMap((m) =>
    [m.pbrMetallicRoughness?.baseColorTexture, m.pbrMetallicRoughness?.metallicRoughnessTexture,
      m.emissiveTexture, m.normalTexture, m.occlusionTexture].filter(Boolean));
  const [textures, texture] = keep(json.textures, slots.map((s) => s.index));
  for (const s of slots) s.index = texture.get(s.index);
  const [images, image] = keep(json.images, textures.map((t) => t.source));
  for (const t of textures) t.source = image.get(t.source);
  Object.assign(json, { materials, textures, images });
}

async function pack(name) {
  const url = new URL(`${name}.glb`, folder);
  const file = readFileSync(url);
  const length = file.readUInt32LE(12);
  const json = JSON.parse(file.subarray(20, 20 + length));
  if (json.extensionsUsed?.includes(CODEC)) return console.log(`${name}: already packed`);
  const bin = file.subarray(28 + length);
  dropVariants(json);

  // what each view holds: its stride, and whether it is a list of indices
  const holds = new Map();
  const indices = new Set(json.meshes.flatMap((m) => m.primitives.map((p) => p.indices)));
  json.accessors.forEach((a, i) => {
    const stride = BYTES[a.componentType] * PARTS[a.type];
    if (a.bufferView !== undefined) holds.set(a.bufferView, { stride, index: indices.has(i) });
    if (!a.sparse) return;
    holds.set(a.sparse.indices.bufferView, { stride: BYTES[a.sparse.indices.componentType], index: true });
    holds.set(a.sparse.values.bufferView, { stride, index: false });
  });
  const pictures = new Map(json.images.map((image) => [image.bufferView, image]));

  const views = [];
  const moved = new Map();
  const chunks = [];
  let at = 0;
  let unpacked = 0;
  const add = (bytes) => {
    const start = at;
    const pad = (4 - (bytes.length % 4)) % 4;
    chunks.push(bytes, Buffer.alloc(pad));
    at += bytes.length + pad;
    return { byteOffset: start, byteLength: bytes.length };
  };
  for (const [i, view] of json.bufferViews.entries()) {
    const data = bin.subarray(view.byteOffset ?? 0, (view.byteOffset ?? 0) + view.byteLength);
    const picture = pictures.get(i);
    const held = holds.get(i);
    if (!picture && !held) continue; // a dropped texture
    moved.set(i, views.length);
    if (picture) {
      const webp = await sharp(data).webp({ lossless: true, exact: true, effort: 6 }).toBuffer();
      const pixels = (from) => sharp(from).ensureAlpha().raw().toBuffer();
      if (!(await pixels(data)).equals(await pixels(webp))) throw new Error(`${name}: ${picture.name} changed`);
      const smaller = webp.length < data.length;
      if (smaller) picture.mimeType = 'image/webp';
      views.push({ ...view, buffer: 0, ...add(smaller ? webp : data) });
      continue;
    }
    const stride = view.byteStride ?? held.stride;
    const count = data.length / stride;
    const fits = data.length >= 1024 && Number.isInteger(count) && (held.index ? stride > 1 : stride % 4 === 0);
    const mode = held.index ? 'INDICES' : 'ATTRIBUTES';
    const coded = fits && Buffer.from(MeshoptEncoder.encodeGltfBuffer(data, count, stride, mode));
    if (!coded || size(coded) > size(data) * 0.95) {
      views.push({ ...view, buffer: 0, ...add(data) });
      continue;
    }
    const back = new Uint8Array(data.length);
    MeshoptDecoder.decodeGltfBuffer(back, count, stride, coded, mode, 'NONE');
    if (!data.equals(back)) throw new Error(`${name}: buffer view ${i} changed`);
    unpacked += (4 - (unpacked % 4)) % 4;
    views.push({ ...view, buffer: 1, byteOffset: unpacked, byteLength: data.length,
      extensions: { [CODEC]: { buffer: 0, ...add(coded), byteStride: stride, count, mode, filter: 'NONE' } } });
    unpacked += data.length;
  }
  for (const a of json.accessors) {
    if (a.bufferView !== undefined) a.bufferView = moved.get(a.bufferView);
    if (!a.sparse) continue;
    a.sparse.indices.bufferView = moved.get(a.sparse.indices.bufferView);
    a.sparse.values.bufferView = moved.get(a.sparse.values.bufferView);
  }
  for (const image of json.images) image.bufferView = moved.get(image.bufferView);
  for (const t of json.textures)
    if (json.images[t.source].mimeType === 'image/webp') {
      t.extensions = { ...t.extensions, EXT_texture_webp: { source: t.source } };
      delete t.source;
    }
  const extensions = [CODEC, 'EXT_texture_webp'];
  json.extensionsUsed = [...new Set([...json.extensionsUsed, ...extensions])];
  json.extensionsRequired = [...new Set([...(json.extensionsRequired ?? []), ...extensions])];
  json.bufferViews = views;
  // the second buffer only gives unpacked views an address; nothing loads it
  json.buffers = [{ byteLength: at }, { byteLength: unpacked, extensions: { [CODEC]: { fallback: true } } }];

  let text = Buffer.from(JSON.stringify(json));
  text = Buffer.concat([text, Buffer.alloc((4 - (text.length % 4)) % 4, ' ')]);
  const head = Buffer.alloc(20);
  head.write('glTF', 0);
  [2, 28 + text.length + at, text.length].forEach((v, i) => head.writeUInt32LE(v, 4 + i * 4));
  head.write('JSON', 16);
  const body = Buffer.alloc(8);
  body.writeUInt32LE(at, 0);
  body.write('BIN\0', 4, 'latin1');
  const out = Buffer.concat([head, text, body, ...chunks]);
  const mb = (n) => (n / 1e6).toFixed(2);
  console.log(`${name}: ${mb(file.length)} -> ${mb(out.length)} MB, download ${mb(size(file))} -> ${mb(size(out))} MB`);
  writeFileSync(url, out);
}

for (const name of ['Yanzhou', 'Zhutang', 'Yanzhou-Ink', 'Zhutang-Ink']) await pack(name);
