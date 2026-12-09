// Add missing ink motions in place. Reuse each creature's own gait and wing
// tracks so multi-legged, serpentine and airborne rigs keep their articulation.
import { readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { MeshoptDecoder } from 'three/examples/jsm/libs/meshopt_decoder.module.js';

await MeshoptDecoder.ready;
const root = fileURLToPath(new URL('../public/models/', import.meta.url));
const wild = join(root, 'wild');
const files = readdirSync(wild).flatMap(pack =>
  readdirSync(join(wild, pack)).filter(f => f.endsWith('.glb')).map(f => join(wild, pack, f)));
const legacy = join(root, 'quaternius');
files.push(...readdirSync(legacy).filter(f => /^ink-.*\.glb$/.test(f)).map(f => join(legacy, f)));
const basic = ['Idle', 'Walk', 'Run', 'Jump', 'Attack', 'Hit', 'Death'];
const shortName = name => name.split(/[|_]/).at(-1);
let added = 0;
for (const file of files) {
  const bytes = readFileSync(file);
  const end = 20 + bytes.readUInt32LE(12);
  const doc = JSON.parse(bytes.toString('utf8', 20, end));
  const original = new Map(doc.animations.map(a => [shortName(a.name), a]));
  const missing = basic.filter(name => !original.has(name));
  if (!missing.length) continue;
  const pieces = [bytes.subarray(end + 8)];
  let offset = pieces[0].length;
  function accessor(values, width) {
    const data = Buffer.from(Float32Array.from(values).buffer);
    const index = doc.bufferViews.push({ buffer: 0, byteOffset: offset, byteLength: data.length }) - 1;
    pieces.push(data);
    offset += data.length;
    return doc.accessors.push({ bufferView: index, componentType: 5126, count: values.length / width,
      type: width === 1 ? 'SCALAR' : 'VEC4',
      ...(width === 1 ? { min: [Math.min(...values)], max: [Math.max(...values)] } : {}) }) - 1;
  }
  const times = new Map();
  function retime(index, factor) {
    const key = index + '/' + factor;
    if (times.has(key)) return times.get(key);
    const a = doc.accessors[index], view = doc.bufferViews[a.bufferView];
    const packed = view.extensions?.EXT_meshopt_compression;
    let data = pieces[0].subarray(view.byteOffset || 0);
    if (packed) {
      data = Buffer.alloc(packed.count * packed.byteStride);
      const start = packed.byteOffset || 0;
      MeshoptDecoder.decodeGltfBuffer(data, packed.count, packed.byteStride,
        pieces[0].subarray(start, start + packed.byteLength), packed.mode, packed.filter);
    }
    if (a.componentType !== 5126 || a.type !== 'SCALAR') throw Error('Unexpected time track in ' + file);
    const values = Array.from({ length: a.count }, (_, i) =>
      data.readFloatLE((a.byteOffset || 0) + i * (view.byteStride || 4)) * factor);
    const result = accessor(values, 1);
    times.set(key, result);
    return result;
  }
  const scene = doc.scenes[doc.scene ?? 0];
  const pivot = doc.nodes.push({ name: 'InkMotionPivot', children: scene.nodes }) - 1;
  scene.nodes = [pivot];
  for (const name of missing) {
    const moving = name === 'Walk' || name === 'Run';
    const keys = moving ? ['Walk', 'Flying', 'Run', 'Jump'] : ['Idle', 'Flying'];
    const base = keys.map(k => original.get(k)).find(Boolean);
    if (!base) throw Error('Missing base pose in ' + file);
    const length = Math.max(...base.samplers.map(s => doc.accessors[s.input].max[0]));
    const duration = { Idle: length * 1.3, Walk: length * 1.12, Run: length * 0.68,
      Jump: 0.56, Attack: 0.58, Hit: 0.36, Death: 0.88 }[name];
    const samplers = base.samplers.map(s => ({ ...s, input: retime(s.input, duration / length) }));
    const channels = [...base.channels];
    // Pitch about the model's own origin. Arc and recoil complement its native
    // body motion; world locomotion supplies horizontal and vertical travel.
    const pitch = { Idle: [0, 0.02, 0], Walk: [0, 0.04, 0], Run: [0.10, 0.18, 0.10],
      Jump: [-0.12, 0.24, 0], Attack: [-0.26, 0.52, 0], Hit: [0, -0.38, 0], Death: [0, 0.38, 1.48] }[name];
    const sampler = samplers.push({ input: accessor([0, duration * 0.4, duration], 1),
      output: accessor(pitch.flatMap(r => [Math.sin(r / 2), 0, 0, Math.cos(r / 2)]), 4), interpolation: 'LINEAR' }) - 1;
    channels.push({ sampler, target: { node: pivot, path: 'rotation' } });
    doc.animations.push({ name, channels, samplers });
    added++;
  }
  doc.buffers[0].byteLength = offset;
  const json = Buffer.from(JSON.stringify(doc));
  const padded = Buffer.alloc(Math.ceil(json.length / 4) * 4, 32);
  json.copy(padded);
  const header = Buffer.from(bytes.subarray(0, 20)), chunk = Buffer.alloc(8);
  header.writeUInt32LE(28 + padded.length + offset, 8);
  header.writeUInt32LE(padded.length, 12);
  chunk.writeUInt32LE(offset);
  chunk.writeUInt32LE(0x004e4942, 4);
  writeFileSync(file, Buffer.concat([header, padded, chunk, ...pieces]));
}
console.log(files.length + ' ink models checked, ' + added + ' clips added.');
