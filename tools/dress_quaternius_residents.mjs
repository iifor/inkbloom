// Give the animated Quaternius people skin, dark eyes and shoes.
//
// The artist paints every human in this pack near-black with white eyes. In Miralan black means
// "taken by the ink", so a healthy villager read as a victim. This pass looks up each triangle's
// original material and recolours the skin. It only touches palette codes: shapes, weights and
// clips stay byte-for-byte what the Blender exports produced.
//
//   node tools/dress_quaternius_residents.mjs <dir with SK_*.usda or *.usda> <path to meshoptimizer>
//
// Run after build_quaternius_residents.py, build_quaternius_player_rigs.py and mesh compression.
// Sources and hashes are in public/models/quaternius/manifest.json. Running it twice is harmless.
import { readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { MeshoptDecoder } from 'three/examples/jsm/libs/meshopt_decoder.module.js';

const [sourceDir, encoderDir] = process.argv.slice(2);
if (!sourceDir || !encoderDir) throw new Error('usage: dress_quaternius_residents.mjs <usda dir> <meshoptimizer dir>');
const { MeshoptEncoder } = await import(pathToFileURL(resolve(encoderDir, 'meshopt_encoder.js')));
await Promise.all([MeshoptDecoder.ready, MeshoptEncoder.ready]);

const MODELS = new URL('../public/models/quaternius/', import.meta.url);
const palette = [...readFileSync(new URL('../src/content/palette.ts', import.meta.url), 'utf8')
  .matchAll(/key: '([^']+)', name: '[^']+', rgb: \[([^\]]+)\]/g)]
  .map(([, key, rgb]) => ({ key, rgb: rgb.split(',').map(Number) }));
const code = (key) => palette.findIndex((p) => p.key === key);

// Same exclusions and nearest-colour rule as build_quaternius_residents.py.
const reserved = new Set(['grass', 'forest', 'water', 'leaf', 'canopy', 'cedar', 'sprout', 'clayTile', 'slateTile']);
function pigment(rgb) {
  const srgb = rgb.map((v) => (v <= 0.0031308 ? 12.92 * v : 1.055 * v ** (1 / 2.4) - 0.055));
  let best = -1, least = Infinity;
  palette.forEach((p, i) => {
    if (reserved.has(p.key)) return;
    const d = p.rgb.reduce((sum, v, k) => sum + (v - srgb[k]) ** 2, 0);
    if (d < least) [best, least] = [i, d];
  });
  return best;
}

function numbers(text) { return text.match(/-?[\d.]+(?:e-?\d+)?/g).map(Number); }

/** Triangles of the original scene, in its own Z-up T-pose. */
function readSource(file) {
  const text = readFileSync(file, 'utf8');
  const pigments = new Map();
  for (const [, name, rgb] of text.matchAll(/def Material "(\w+)"[\s\S]*?diffuseColor = \(([^)]+)\)/g))
    pigments.set(name, pigment(rgb.split(',').map(Number)));
  const list = (key) => numbers(text.match(new RegExp(`${key} = \\[([^\\]]*)\\]`))[1]);
  const flat = list('point3f\\[\\] points');
  const points = Array.from({ length: flat.length / 3 }, (_, i) => flat.slice(3 * i, 3 * i + 3));
  const counts = list('int\\[\\] faceVertexCounts'), indices = list('int\\[\\] faceVertexIndices');
  const material = [];
  for (const [, name, faces] of text.matchAll(/def GeomSubset "(\w+)"[\s\S]*?int\[\] indices = \[([^\]]*)\]/g))
    for (const face of numbers(faces)) material[face] = name;
  const triangles = [];
  let at = 0;
  counts.forEach((count, face) => {
    for (let k = 1; k < count - 1; k++) {
      const corners = [indices[at], indices[at + k], indices[at + k + 1]].map((i) => points[i]);
      triangles.push({ material: material[face], pigment: pigments.get(material[face]), centre: mean(corners), reach: Math.max(...corners.map(([x]) => Math.abs(x))) });
    }
    at += count;
  });
  return { points, triangles };
}
function mean(points) { return [0, 1, 2].map((k) => points.reduce((sum, p) => sum + p[k], 0) / points.length); }

// Dye roles shared with resident-dyes.ts: 1 cloth, 2 trousers, 4 shoes, 5 skin.
const SKIN = { pigment: 'skinWarm', dye: 5 }, SHOE = { pigment: 'bark', dye: 4 };
const EYES = { pigment: 'ink', dye: 0 }, SHIRT = { pigment: 'limewash', dye: 1 };
const TROUSERS = { pigment: 'brown', dye: 2 }, INK = { pigment: 'ink', dye: 0 };
// The whole cast shares one 3.1-unit body. These heights lie on its own edge loops.
const ANKLE = 0.19, HIP = 1.08, NECK = 2.03, ELBOW = 0.87, SHOULDER = 0.56;
const CREATURE = /^(Cow$|Pug$|Goblin|Zombie)/;
// Black cloth reads as ink too. Keep its dye role and let it dry to charcoal.
const CLOTH = { pigment: 'charcoal' };
const FUR = new Set(['Skin', 'Face', 'Black_Head', 'Brown', 'Hair']);

/** New paint for one triangle, or null to keep the artist's colour. */
function dress(name, { material, pigment, reach, centre: [x, , z] }) {
  if (pigment === code('ink') && !FUR.has(material)) return CLOTH;
  if (material === 'Brown' && name.startsWith('Doctor')) return CLOTH;
  if (CREATURE.test(name)) return null;
  if (material === 'Face') return EYES;
  if (material !== 'Skin') return null;
  if (z < ANKLE) return SHOE;
  const side = Math.abs(x);
  // Coat buttons and the slit of a helmet are drawn with the same black as skin.
  if (name.startsWith('Chef') && side < 0.4 && z < 1.93) return INK;
  if (name.startsWith('Knight') && side < 1) return INK;
  // These bodies are bare under their black paint. Give them clothes as well as skin.
  const bare = name === 'BaseCharacter', viking = name.startsWith('Viking');
  if ((bare || name.startsWith('Pirate')) && z < HIP) return TROUSERS;
  if (z < NECK && ((bare && reach < ELBOW) || (viking && z > HIP && reach < SHOULDER))) return SHIRT;
  return SKIN;
}

const ARRAYS = { 5121: Uint8Array, 5122: Int16Array, 5123: Uint16Array, 5126: Float32Array };
const WIDTH = { SCALAR: 1, VEC3: 3, VEC4: 4 };

class Model {
  constructor(url) {
    this.url = url;
    const file = readFileSync(url), length = file.readUInt32LE(12);
    this.json = JSON.parse(file.subarray(20, 20 + length));
    const bin = file.subarray(28 + length);
    this.views = this.json.bufferViews.map((view) => {
      const packed = view.extensions?.EXT_meshopt_compression;
      const { byteOffset = 0, byteLength } = packed ?? view;
      return { view, packed, bytes: bin.subarray(byteOffset, byteOffset + byteLength) };
    });
    if (this.json.meshes.length !== 1 || this.json.meshes[0].primitives.length !== 1) throw new Error(`${url}: one mesh expected`);
    this.primitive = this.json.meshes[0].primitives[0];
    this.indices = this.read(this.primitive.indices);
    this.attributes = Object.fromEntries(Object.entries(this.primitive.attributes).map(([key, i]) => [key, this.read(i)]));
  }
  read(index) {
    const accessor = this.json.accessors[index], { packed, bytes, view } = this.views[accessor.bufferView];
    const Type = ARRAYS[accessor.componentType], width = WIDTH[accessor.type];
    const stride = packed?.byteStride ?? view.byteStride ?? Type.BYTES_PER_ELEMENT * width;
    let raw = bytes;
    if (packed) {
      raw = new Uint8Array(packed.count * stride);
      MeshoptDecoder.decodeGltfBuffer(raw, packed.count, stride, bytes, packed.mode, packed.filter);
    }
    const out = new Type(accessor.count * width), target = new Uint8Array(out.buffer), size = Type.BYTES_PER_ELEMENT * width;
    for (let i = 0; i < accessor.count; i++)
      target.set(raw.subarray((accessor.byteOffset ?? 0) + i * stride, (accessor.byteOffset ?? 0) + i * stride + size), i * size);
    return { accessor, width, data: out };
  }
  get triangles() { return this.indices.data.length / 3; }
  corners(t) { return [0, 1, 2].map((k) => this.indices.data[3 * t + k]); }
  point(i) { return [...this.attributes.POSITION.data.subarray(3 * i, 3 * i + 3)]; }
  pigmentOf(t) { return this.attributes._INKCOLOR.data[this.indices.data[3 * t]]; }
  bounds() {
    const low = [Infinity, Infinity, Infinity], high = [-Infinity, -Infinity, -Infinity];
    this.attributes.POSITION.data.forEach((v, i) => { low[i % 3] = Math.min(low[i % 3], v); high[i % 3] = Math.max(high[i % 3], v); });
    return [low, high];
  }
  /** Edge lengths as a share of body height: unchanged by the player build's lowered arms. */
  shape(t, height) {
    const p = this.corners(t).map((i) => this.point(i));
    return [0, 1, 2].map((k) => Math.hypot(...p[k].map((v, axis) => v - p[(k + 1) % 3][axis])) / height).sort((a, b) => a - b);
  }

  /** Colours are per triangle: split any vertex shared by two different paints. */
  paint(labels, dyed) {
    const color = this.attributes._INKCOLOR;
    if (dyed && !this.attributes._INKDYE) {
      this.json.accessors.push({ ...color.accessor });
      this.primitive.attributes._INKDYE = this.json.accessors.length - 1;
      this.attributes._INKDYE = { accessor: this.json.accessors.at(-1), width: 1, data: new Float32Array(color.data.length), fresh: true };
    }
    const dye = this.attributes._INKDYE;
    // Blender stores an all-or-nothing mask as a normalised integer, which cannot hold role 5.
    if (dye?.accessor.normalized) {
      dye.data = Float32Array.from(dye.data, (v) => (v ? 1 : 0));
      Object.assign(dye.accessor, { componentType: 5126, normalized: false });
    }
    const source = Array.from(color.data, (_, i) => i), wanted = new Map(), copies = new Map();
    labels.forEach((label, t) => this.corners(t).forEach((i, k) => {
      const paint = label ? `${code(label.pigment)},${label.dye ?? dye?.data[i] ?? 0}` : `${color.data[i]},${dye?.data[i] ?? 0}`;
      const first = wanted.get(i);
      if (first === undefined) wanted.set(i, paint);
      else if (first !== paint) {
        const key = `${i}/${paint}`;
        if (!copies.has(key)) { copies.set(key, source.length); source.push(i); wanted.set(source.length - 1, paint); }
        this.indices.data[3 * t + k] = copies.get(key);
      }
    }));
    for (const attribute of Object.values(this.attributes)) {
      const { data, width } = attribute, grown = new data.constructor(source.length * width);
      source.forEach((from, to) => grown.set(data.subarray(from * width, (from + 1) * width), to * width));
      attribute.data = grown;
    }
    for (const [i, paint] of wanted) {
      const [pigmentCode, role] = paint.split(',').map(Number);
      color.data[i] = pigmentCode;
      if (dye) dye.data[i] = role;
    }
    return copies.size;
  }

  save() {
    for (const [key, { accessor, width, data, fresh }] of [['indices', this.indices], ...Object.entries(this.attributes)]) {
      const size = data.BYTES_PER_ELEMENT * width, count = data.length / width;
      const stride = key === 'indices' ? size : Math.ceil(size / 4) * 4;
      const raw = new Uint8Array(count * stride), bytes = new Uint8Array(data.buffer);
      for (let i = 0; i < count; i++) raw.set(bytes.subarray(i * size, (i + 1) * size), i * stride);
      const mode = key === 'indices' ? 'TRIANGLES' : 'ATTRIBUTES';
      const packed = { buffer: 0, mode, byteStride: stride, count };
      const view = { buffer: 1, target: key === 'indices' ? 34963 : 34962 };
      if (key !== 'indices') view.byteStride = stride;
      view.extensions = { EXT_meshopt_compression: packed };
      const entry = { view, packed, bytes: MeshoptEncoder.encodeGltfBuffer(raw, count, stride, mode, 0) };
      if (fresh) accessor.bufferView = this.views.push(entry) - 1;
      else this.views[accessor.bufferView] = entry;
      accessor.count = count;
      accessor.byteOffset = 0;
    }
    const parts = [];
    let at = 0, unpacked = 0;
    for (const { view, packed, bytes } of this.views) {
      const padding = (4 - at % 4) % 4;
      parts.push(Buffer.alloc(padding), bytes);
      at += padding;
      Object.assign(packed ?? view, { byteOffset: at, byteLength: bytes.length });
      at += bytes.length;
      if (!packed) continue;
      const length = packed.count * packed.byteStride;
      Object.assign(view, { byteOffset: unpacked, byteLength: length });
      unpacked += Math.ceil(length / 4) * 4;
    }
    parts.push(Buffer.alloc((4 - at % 4) % 4));
    const bin = Buffer.concat(parts);
    this.json.bufferViews = this.views.map(({ view }) => view);
    this.json.buffers[0].byteLength = bin.length;
    this.json.buffers[1].byteLength = unpacked;
    let text = Buffer.from(JSON.stringify(this.json));
    text = Buffer.concat([text, Buffer.alloc((4 - text.length % 4) % 4, 0x20)]);
    const head = Buffer.alloc(20), chunk = Buffer.alloc(8);
    head.write('glTF', 0); head.writeUInt32LE(2, 4); head.writeUInt32LE(28 + text.length + bin.length, 8);
    head.writeUInt32LE(text.length, 12); head.write('JSON', 16);
    chunk.writeUInt32LE(bin.length, 0); chunk.write('BIN\0', 4);
    writeFileSync(this.url, Buffer.concat([head, text, chunk, bin]));
  }
}

const digest = (data) => createHash('sha256').update(data).digest('hex');
const manifestUrl = new URL('manifest.json', MODELS);
const manifest = JSON.parse(readFileSync(manifestUrl, 'utf8'));
const rows = manifest.filter((row) => row.file.startsWith('animated/'));
const sources = readdirSync(sourceDir);

for (const row of rows) {
  const name = row.character;
  const file = resolve(sourceDir, sources.find((f) => f === `SK_${name}.usda` || f === `${name}.usda`));
  if (digest(readFileSync(file)) !== row.sourceSha256) throw new Error(`${file} differs from the recorded source`);
  const url = new URL(row.file, MODELS), playerUrl = new URL(row.playerFile, MODELS);
  if (digest(readFileSync(url)) !== row.outputSha256 || digest(readFileSync(playerUrl)) !== row.playerSha256)
    console.warn(`${name}: file differs from the manifest`);
  const source = readSource(file), resident = new Model(url), player = new Model(playerUrl);
  if (resident.triangles !== source.triangles.length || player.triangles !== resident.triangles) throw new Error(`${name}: triangle count`);

  // Compression reorders triangles, so find each one by where it sits in the shared T-pose.
  const [low, high] = resident.bounds();
  const span = [0, 2, 1].map((axis) => {
    const values = source.points.map((p) => p[axis] * (axis === 1 ? -1 : 1));
    return [Math.min(...values), Math.max(...values)];
  });
  const scale = (span[1][1] - span[1][0]) / (high[1] - low[1]);
  const labels = [], skins = new Set([code('ink'), code('snow')]);
  for (let t = 0; t < resident.triangles; t++) {
    const now = resident.pigmentOf(t);
    const at = mean(resident.corners(t).map((i) => resident.point(i)))
      .map((v, axis) => (v - (low[axis] + high[axis]) / 2) * scale + (span[axis][0] + span[axis][1]) / 2);
    let best, least = Infinity;
    for (const candidate of source.triangles) {
      const [x, y, z] = candidate.centre, d = (x - at[0]) ** 2 + (z - at[1]) ** 2 + (-y - at[2]) ** 2;
      // Quads may have been cut along the other diagonal; the recorded colour settles ties.
      const label = dress(name, candidate);
      if (candidate.pigment !== now && !(label && code(label.pigment) === now)) continue;
      if (d < least) [best, least] = [candidate, d];
    }
    if (!best) throw new Error(`${name}: no source for triangle ${t}`);
    labels.push(skins.has(now) || code(dress(name, best)?.pigment) === now ? dress(name, best) : null);
  }

  const a = high[1] - low[1], [playerLow, playerHigh] = player.bounds(), b = playerHigh[1] - playerLow[1];
  const playerLabels = [], before = labels.map((_, t) => resident.pigmentOf(t));
  const shapes = labels.map((_, t) => resident.shape(t, a));
  for (let t = 0; t < player.triangles; t++) {
    const now = player.pigmentOf(t), shape = player.shape(t, b);
    let best = -1, least = Infinity;
    for (let near = 0; near < resident.triangles; near++) {
      if (before[near] !== now) continue;
      const other = shapes[near];
      const d = shape.reduce((sum, v, k) => sum + Math.abs(v - other[k]), 0) + 0.001 * Math.abs(near - t);
      if (d < least) [best, least] = [near, d];
    }
    if (best < 0) throw new Error(`${name}: player triangle ${t} has no twin`);
    playerLabels.push(labels[best]);
  }
  const split = resident.paint(labels, true);
  const playerSplit = player.paint(playerLabels, false);
  resident.save();
  player.save();
  row.outputSha256 = digest(readFileSync(url));
  row.playerSha256 = digest(readFileSync(playerUrl));
  console.log(name, `${labels.filter(Boolean).length} triangles, ${split}/${playerSplit} vertices split`);
}
writeFileSync(manifestUrl, `${JSON.stringify(manifest, null, 2)}\n`);
