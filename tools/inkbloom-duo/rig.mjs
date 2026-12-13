import { proportions } from './proportion.mjs';
import { rebuildClips } from './curves.mjs';
import { morphTargets } from './faces.mjs';
import { bakeFlow, jumpPhase, surface } from './motion.mjs';
// Reuse the native village clips directly. Decode only animation views, never the donor mesh.
// Outputs are ordinary glTF 2.0, including in viewers with no meshopt decoder.
import { readFileSync, writeFileSync, mkdirSync } from 'node:fs';
import { contactTint } from './contact.mjs';
import { paintAtlas } from './atlas.mjs';
import { Matrix4, Vector3, Quaternion } from 'three';
import { MeshoptDecoder } from 'three/examples/jsm/libs/meshopt_decoder.module.js';
const url = new URL('../../public/models/quaternius/animated/BaseCharacter.glb', import.meta.url);
const donor = readFileSync(url);
const jsonEnd = 20 + donor.readUInt32LE(12);
const rig = JSON.parse(donor.subarray(20, jsonEnd));
const binary = donor.subarray(jsonEnd + 8);
await MeshoptDecoder.ready;
const skin = rig.skins[0];
export const joints = skin.joints.map((i) => rig.nodes[i].name);
function matrix(i, nodes) {
  const node = nodes[i];
  const parent = nodes.findIndex((n) => n.children?.includes(i));
  const local = new Matrix4().compose(
    new Vector3(...(node.translation ?? [])),
    new Quaternion(...(node.rotation ?? [])),
    new Vector3(...(node.scale ?? [1, 1, 1])),
  );
  return parent < 0 ? local : matrix(parent, nodes).multiply(local);
}
function uint(n, little = false) {
  const buf = Buffer.alloc(4);
  if (little) buf.writeUInt32LE(n);
  else buf.writeUInt32BE(n);
  return buf;
}
export function saveModel(id, mesh, colors, animal) {
  const { scenes, scene, nodes, skins, animations } = animal ?? structuredClone(rig);
  const { scale } = proportions(id.startsWith('Zhutang'));
  if (!animal)
    for (const n of nodes)
      if (n.translation) n.translation = n.translation.map((v, i) => v * scale(n.name)[i]);
  const views = [],
    accessors = [],
    blocks = [];
  let bytes = 0;
  function add(data, fields = {}) {
    const buf = Buffer.from(data.buffer, data.byteOffset, data.byteLength);
    const pad = (4 - (buf.length % 4)) % 4;
    const i = views.push({ buffer: 0, byteOffset: bytes, byteLength: buf.length, ...fields }) - 1;
    blocks.push(buf, Buffer.alloc(pad));
    bytes += buf.length + pad;
    return i;
  }
  const garment = new Map();
  const decoded = new Map();
  function read(index) {
    const { bufferView, ...a } = rig.accessors[index];
    if (!decoded.has(bufferView)) {
      const v = rig.bufferViews[bufferView];
      const ext = v.extensions?.EXT_meshopt_compression;
      let data;
      if (ext) {
        data = new Uint8Array(v.byteLength);
        MeshoptDecoder.decodeGltfBuffer(
          data,
          ext.count,
          ext.byteStride,
          binary.subarray(ext.byteOffset, ext.byteOffset + ext.byteLength),
          ext.mode,
          ext.filter,
        );
      } else data = binary.subarray(v.byteOffset, v.byteOffset + v.byteLength);
      decoded.set(bufferView, data);
    }
    const data = decoded.get(bufferView);
    const width = { SCALAR: 1, VEC3: 3, VEC4: 4 }[a.type];
    if (!width || a.componentType !== 5126 || rig.bufferViews[bufferView].byteStride)
      throw Error('Unexpected donor layout');
    return new Float32Array(data.buffer, data.byteOffset + (a.byteOffset ?? 0), width * a.count);
  }
  if (!animal) {
    const soles = ['Foot_L', 'Foot_R'].map((name) => {
      const index = joints.indexOf(name),
        node = skin.joints[index];
      const bind = matrix(node, nodes).invert();
      const points = mesh.p
        .filter((_, i) => mesh.wash[i] === 'sole' && mesh.bones[4 * i] === index)
        .map((p) => p.clone().applyMatrix4(bind));
      if (!points.length) throw Error('Missing boot sole ' + name);
      return { node, points };
    });
    const clips = rebuildClips(
      animations,
      nodes,
      read,
      access,
      scale,
      soles,
      id.startsWith('Zhutang'),
      garment,
    );
    animations.splice(0, animations.length, ...clips);
  }
  function access(type, values, fmt = Float32Array, other = {}) {
    const { length } = values;
    const count = length / { SCALAR: 1, VEC2: 2, VEC3: 3, VEC4: 4, MAT4: 16 }[type];
    if (!Number.isInteger(count) || !values.every(Number.isFinite)) throw Error('Bad ' + type);
    const componentType =
      fmt === Uint32Array ? 5125 : fmt === Uint16Array ? 5123 : fmt === Uint8Array ? 5121 : 5126;
    return accessors.push({ bufferView: add(new fmt(values)), componentType, count, type, ...other }) - 1;
  }
  if (animal)
    for (const clip of animal.clips) {
      const { name, times, tracks } = clip;
      const input = access('SCALAR', times, Float32Array, { min: [0], max: [Math.fround(times.at(-1))] });
      const channels = [],
        samplers = [];
      for (const { node, path, values } of tracks) {
        const output = access(path === 'rotation' ? 'VEC4' : 'VEC3', values);
        channels.push({ sampler: samplers.length, target: { node, path } });
        samplers.push({ input, output });
      }
      animations.push({ name, channels, samplers });
    }
  const bind = animal?.inverse ?? skin.joints.flatMap((i) => matrix(i, nodes).invert().elements);
  if (!animal) {
    const world = nodes.map((_, i) => matrix(i, nodes));
    for (const ctrl of mesh.controls) {
      const { name, parent, at, s, j, k } = ctrl;
      const p = nodes.findIndex((n) => n.name === parent);
      const global = new Matrix4().makeTranslation(...at);
      const rel = world[p].clone().invert().multiply(global);
      const pos = new Vector3(),
        q = new Quaternion(),
        scale = new Vector3();
      rel.decompose(pos, q, scale);
      const index =
        nodes.push({ name, translation: pos.toArray(), rotation: q.toArray(), scale: scale.toArray() }) - 1;
      if (ctrl.spring) nodes[index].extras = { inkSpring: ctrl.spring };
      world.push(global);
      (nodes[p].children ??= []).push(index);
      skins[0].joints.push(index);
      bind.push(...global.clone().invert().elements);
      const eyelid = name === 'Blink';
      const rest = () => {
        const point = new Vector3(...at);
        point.z -= 0.076;
        return point.applyMatrix4(world[p].clone().invert()).toArray();
      };
      if (eyelid) nodes[index].translation = rest();
      for (const clip of animations) {
        const duration = Math.max(...clip.samplers.map((s) => accessors[s.input].max[0]));
        if (ctrl.drape) {
          const data = garment.get(clip.name)[name],
            times = [],
            values = [];
          const muscle = name.startsWith('Biceps_'),
            count = data.length / (muscle ? 3 : 4);
          for (let i = 0; i < count; i++) {
            times.push((duration * i) / (count - 1));
            if (muscle) {
              values.push(...data.slice(i * 3, i * 3 + 3));
              continue;
            }
            values.push(
              ...q
                .clone()
                .multiply(new Quaternion().fromArray(data, i * 4))
                .normalize()
                .toArray(),
            );
          }
          const input = access('SCALAR', times, Float32Array, { min: [0], max: [duration] });
          clip.channels.push({
            sampler: clip.samplers.length,
            target: { node: index, path: muscle ? 'scale' : 'rotation' },
          });
          clip.samplers.push({ input, output: access(muscle ? 'VEC3' : 'VEC4', values) });
          if (name.startsWith('Train_') && clip.name === 'Roll') {
            // Gather the coat behind the hips during the tucked landing.
            // Swinging it sideways here sends the welt through the palms.
            const gather = times.flatMap((t) => {
              const u = Math.max(0, 1 - ((t / duration - 0.869) / 0.13) ** 2);
              const k = u * u * (3 - 2 * u);
              return [1 - (id.startsWith('Yanzhou') ? 0.18 : 0) * k, 1 - 0.256 * k, 1 - 0.166 * k];
            });
            clip.channels.push({ sampler: clip.samplers.length, target: { node: index, path: 'scale' } });
            clip.samplers.push({ input, output: access('VEC3', gather) });
          }
          continue;
        }
        if (ctrl.spring) {
          const { times, values } = bakeFlow(ctrl.spring, q, clip.name, duration, id.startsWith('Zhutang'));
          const input = access('SCALAR', times, Float32Array, { min: [0], max: [duration] });
          clip.channels.push({ sampler: clip.samplers.length, target: { node: index, path: 'rotation' } });
          clip.samplers.push({ input, output: access('VEC4', values) });
          continue;
        }
        let curve, path;
        if (name === 'Lids' || eyelid) {
          path = eyelid ? 'translation' : 'scale';
          if (/^(Idle|Defeat|Victory|Hover|TreadWater|Pickup|Stand_Up)$/.test(clip.name)) {
            const blinkAt = clip.name === 'Idle' ? 0.59 : clip.name === 'Pickup' ? 0.44 : 0.39;
            const t = blinkAt + (id.startsWith('Zhutang') ? -0.117 : 0.039);
            curve = [
              [0, 1],
              [t - 0.092 / duration, 1],
              [t - 0.014 / duration, 0.006],
              [t + 0.039 / duration, 0.006],
              [t + 0.152 / duration, 1],
              [1, 1],
            ];
          } else if (clip.name === 'Death')
            curve = [
              [0, 1],
              [0.31, 1],
              [0.42, 0.006],
              [1, 0.006],
            ];
          else if (clip.name === 'Hit_React')
            curve = [
              [0, 1],
              [0.14, 0.006],
              [0.18, 0.006],
              [0.52, 1],
              [1, 1],
            ];
          else continue;
        } else {
          path = 'rotation';
          if (clip.name === 'Punch')
            curve = [
              [0, 0.08],
              [0.22, 0.94],
              [0.72, 1],
              [1, 0.08],
            ];
          else if (clip.name === 'Pickup')
            curve = [
              [0, 0],
              [0.49, 0],
              [0.65, 0.74],
              [0.89, 0.72],
              [1, 0],
            ];
          else if (clip.name === 'Walk') {
            // Relaxed cascade, with a little more flex in the outer fingers.
            // Shift the grip with each arm and delay the distal joints.
            const rest = [0.175, 0.247, 0.31, 0.366, 0.232][j];
            const delay = 0.74 + 0.12 * j + 0.13 * k;
            curve = Array.from({ length: 17 }, (_, i) => {
              const t = i / 16;
              return [t, rest - s * (j === 4 ? 0.035 : 0.066) * Math.cos(2 * Math.PI * t - delay)];
            });
          } else if (clip.name === 'Idle' || clip.name === 'Hover') {
            const curl = [0.085, 0.149, 0.215, 0.283, 0.211][j];
            curve = [
              [0, curl],
              [0.5, curl + 0.036],
              [1, curl],
            ];
          } else if (clip.name.startsWith('Jump')) {
            // Curl once per leap, holding the same grip for the entire apex.
            const frames = clip.name === 'Jump_Loop' ? 1 : Math.ceil(duration * 30);
            curve = Array.from({ length: frames + 1 }, (_, i) => {
              const t = i / frames;
              const phase = jumpPhase(clip.name, t);
              return [t, 0.47 + 0.116 * Math.sin(Math.PI * phase) ** 2];
            });
          } else if (/Run|Sprint|Carry|Sword|Shoot|Victory|Roll/.test(clip.name)) {
            const a = /Carry|Sword|Shoot/.test(clip.name) ? 0.74 : 0.47;
            curve = [
              [0, a],
              [0.5, a + 0.116],
              [1, a],
            ];
          } else continue;
        }
        const input = access(
          'SCALAR',
          curve.map(([t]) => t * duration),
          Float32Array,
          { min: [0], max: [Math.fround(duration)] },
        );
        const output = access(
          path === 'rotation' ? 'VEC4' : 'VEC3',
          curve.flatMap(([, a]) => {
            if (eyelid) return pos.toArray().map((v, i) => v + (rest()[i] - v) * a);
            if (path === 'scale') return [scale.x, scale.y * a, scale.z];
            const axis = j === 4 ? new Vector3(0, 1, 0) : new Vector3(0, 0, -1);
            const angle = j === 4 ? 0.32 : [0, 0.941, 0.95, 0.586][k];
            return q
              .clone()
              .multiply(new Quaternion().setFromAxisAngle(axis, s * angle * a))
              .normalize()
              .toArray();
          }),
        );
        clip.channels.push({ sampler: clip.samplers.length, target: { node: index, path } });
        clip.samplers.push({ input, output });
        // Pull the open eye just inside the cheek during the last part
        // of closure. A pure y-scale still leaves a fine glint at the corners.
        if (name === 'Lids') {
          const times = [],
            positions = [];
          const shift = (t, a) => {
            times.push(t * duration);
            const dz = 0.42 * Math.max(0, (0.18 - a) / 0.18);
            const behind = rest();
            positions.push(...pos.toArray().map((v, i) => v + dz * (behind[i] - v)));
          };
          for (let j = 0; j < curve.length; j++) {
            const [t, a] = curve[j];
            if (j > 0) {
              const [prev, k] = curve[j - 1];
              if ((a - 0.18) * (k - 0.18) < 0) shift(prev + ((t - prev) * (0.18 - k)) / (a - k), 0.18);
            }
            shift(t, a);
          }
          const keys = access('SCALAR', times, Float32Array, { min: [0], max: [duration] });
          clip.channels.push({ sampler: clip.samplers.length, target: { node: index, path: 'translation' } });
          clip.samplers.push({ input: keys, output: access('VEC3', positions) });
        }
      }
    }
  }
  skins[0].inverseBindMatrices = access('MAT4', bind);
  const { p, normals, pigment, dye, weights, bones, tri } = mesh;
  const { uv, atlas, maps, finishes } = paintAtlas(mesh, colors, id.startsWith('Zhutang'), Boolean(animal));
  const Index = p.length > 65535 ? Uint32Array : Uint16Array;
  const target = nodes.find((n) => n.mesh === 0);
  target.name = id;
  target.extras = {
    eyeHeight: mesh.eyeHeight,
    cheek: mesh.cheek,
    parts: mesh.parts,
    washes: Object.keys(colors),
    palette: Object.values(colors),
    atlas,
  };
  const limit = (f) => ['x', 'y', 'z'].map((k) => Math.fround(p.reduce((val, v) => f(val, v[k]), p[0][k])));
  const attributes = {
    POSITION: access(
      'VEC3',
      p.flatMap((v) => v.toArray()),
      Float32Array,
      { min: limit(Math.min), max: limit(Math.max) },
    ),
    NORMAL: access(
      'VEC3',
      normals.flatMap((v) => v.normalize().toArray()),
    ),
    TEXCOORD_0: access('VEC2', uv),
    COLOR_0: access('VEC4', contactTint(mesh, finishes), Uint8Array, { normalized: true }),
    JOINTS_0: access('VEC4', bones, Uint8Array),
    WEIGHTS_0: access('VEC4', weights),
    _INKWEATHER: access(
      'VEC4',
      finishes.flatMap((kind) => surface(kind).map((n) => Math.round(n * 255))),
      Uint8Array,
      { normalized: true },
    ),
    _INKPART: access('SCALAR', mesh.regions),
    _INKCOLOR: access('SCALAR', pigment),
    _INKDYE: access('SCALAR', dye),
  };
  const meshes = [
    { name: id, primitives: [{ attributes, indices: access('SCALAR', tri, Index), material: 0 }] },
  ];
  morphTargets(mesh, meshes[0], add, accessors);
  const images = maps.map(([name, data]) => ({
    name: id + '-' + name,
    bufferView: add(data),
    mimeType: 'image/png',
  }));
  const materials = [
    {
      name: id + '-Gouache',
      doubleSided: !animal,
      pbrMetallicRoughness: {
        baseColorTexture: { index: 0 },
        metallicRoughnessTexture: { index: 1 },
        metallicFactor: 1,
        roughnessFactor: 1,
      },
      emissiveTexture: { index: 2 },
      emissiveFactor: animal ? [0.74, 0.74, 0.74] : [0.38, 0.38, 0.38],
    },
  ];
  const rain = structuredClone(materials[0]);
  rain.name = id + '-Rain';
  rain.pbrMetallicRoughness.baseColorTexture.index = 3;
  rain.pbrMetallicRoughness.metallicRoughnessTexture.index = 4;
  materials.push(rain);
  meshes[0].primitives[0].extensions = {
    KHR_materials_variants: {
      mappings: [
        { material: 0, variants: [0] },
        { material: 1, variants: [1] },
      ],
    },
  };
  const body = Buffer.from(
    JSON.stringify({
      asset: {
        version: '2.0',
        generator: 'InkBloom • ' + id,
        copyright: animal
          ? 'Original model, rig and animation for InkBloom.'
          : 'Original mesh and colours for InkBloom. Rig and motion from Quaternius BaseCharacter (CC0) with InkBloom actions.',
      },
      extensionsUsed: ['KHR_materials_variants'],
      extensions: { KHR_materials_variants: { variants: [{ name: 'Dry' }, { name: 'Rain' }] } },
      scene,
      scenes,
      nodes,
      meshes,
      skins,
      animations,
      buffers: [{ byteLength: bytes }],
      bufferViews: views,
      accessors,
      materials,
      images,
      textures: images.map((_, source) => ({ source })),
    }),
  );
  const pad = (4 - (body.length % 4)) % 4;
  const out = Buffer.concat([
    Buffer.from('glTF'),
    uint(2, true),
    uint(28 + body.length + pad + bytes, true),
    uint(body.length + pad, true),
    Buffer.from('JSON'),
    body,
    Buffer.alloc(pad, 32),
    uint(bytes, true),
    Buffer.from('BIN\0'),
    ...blocks,
  ]);
  const dir = new URL('../../art/models/inkbloom/', import.meta.url);
  mkdirSync(dir, { recursive: true });
  console.log(
    id,
    p.length,
    'vertices,',
    tri.length / 3,
    'triangles,',
    animations.length,
    'clips,',
    out.length,
    'bytes',
  );
  const targetFile = new URL(id + '.glb', dir);
  if (!animal)
    return { out, targetFile, nodes, animations, views, accessors, binaryOffset: 28 + body.length + pad };
  writeFileSync(targetFile, out);
}
