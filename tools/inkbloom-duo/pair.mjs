// Build two self-contained characters. Body and spirit keep independent skins.
// Animated parent nodes and the spiral of pigment are standard GLB transforms.
import { readFileSync, writeFileSync } from 'node:fs';
import { Quaternion, Euler, BufferGeometry, Float32BufferAttribute, SphereGeometry } from 'three';
import { clamp, tau, cos, sin, PI } from './forms.mjs';
const base = new URL('../../art/models/inkbloom/', import.meta.url);
const smooth = (t) => clamp(t) ** 2 * (3 - 2 * clamp(t));
const turn = (x, y, z) => new Quaternion().setFromEuler(new Euler(x, y, z)).toArray();
const zero = [0, 0, 0],
  hidden = [0.00001, 0.00001, 0.00001];
function read(name) {
  const file = readFileSync(new URL(name + '.glb', base)),
    end = 20 + file.readUInt32LE(12);
  return { spec: JSON.parse(file.subarray(20, end)), bin: file.subarray(end + 8) };
}
function pair(id) {
  const parts = [],
    views = [],
    accessors = [],
    animations = [],
    nodes = [],
    meshes = [],
    materials = [],
    images = [],
    textures = [],
    skins = [];
  let len = 0;
  function push(buf) {
    const offset = len;
    parts.push(buf);
    len += buf.length;
    const pad = -len & 3;
    if (pad) {
      parts.push(Buffer.alloc(pad));
      len += pad;
    }
    return offset;
  }
  function attr(values, type, range = {}) {
    const idx = type === 'INDEX',
      buf = Buffer.from(new (idx ? Uint16Array : Float32Array)(values).buffer);
    const i = views.push({ buffer: 0, byteOffset: push(buf), byteLength: buf.length }) - 1;
    return (
      accessors.push({
        bufferView: i,
        componentType: idx ? 5123 : 5126,
        count: values.length / { SCALAR: 1, VEC3: 3, VEC4: 4, INDEX: 1 }[type],
        type: idx ? 'SCALAR' : type,
        ...range,
      }) - 1
    );
  }
  function form(name, ink) {
    const { spec: g, bin } = read(name);
    const no = nodes.length,
      ao = accessors.length,
      vo = views.length,
      offset = push(bin),
      index = meshes.length;
    for (const v of g.bufferViews) views.push({ ...v, byteOffset: v.byteOffset + offset });
    for (const a of g.accessors) {
      if (a.bufferView != null) a.bufferView += vo;
      if (a.sparse) {
        a.sparse.values.bufferView += vo;
        a.sparse.indices.bufferView += vo;
      }
      accessors.push(a);
    }
    const skin = g.skins[0];
    skin.inverseBindMatrices += ao;
    skin.joints = skin.joints.map((k) => k + no);
    if (skin.skeleton != null) skin.skeleton += no;
    skins.push(skin);
    for (const node of g.nodes) {
      if (node.mesh != null) {
        node.mesh = index;
        node.skin = index;
      }
      if (node.children) node.children = node.children.map((k) => k + no);
      if (ink && node.mesh == null) node.name = 'Ink_' + node.name;
      nodes.push(node);
    }
    const p = g.meshes[0].primitives[0];
    for (const t of p.targets) t.POSITION += ao;
    p.indices += ao;
    p.material += materials.length;
    for (const mapping of p.extensions.KHR_materials_variants.mappings) mapping.material += materials.length;
    for (const k in p.attributes) p.attributes[k] += ao;
    meshes.push(...g.meshes);
    const imageStart = images.length,
      textureStart = textures.length;
    for (const img of g.images) images.push({ ...img, bufferView: img.bufferView + vo });
    for (const tex of g.textures) textures.push({ ...tex, source: tex.source + imageStart });
    for (const mat of g.materials) {
      const pbr = mat.pbrMetallicRoughness;
      for (const ref of [pbr.baseColorTexture, pbr.metallicRoughnessTexture, mat.emissiveTexture])
        ref.index += textureStart;
      materials.push(mat);
    }
    for (const clip of g.animations) {
      clip.name = (ink ? 'Ink_' : 'Human_') + clip.name;
      for (const s of clip.samplers) {
        s.input += ao;
        s.output += ao;
      }
      for (const c of clip.channels) c.target.node += no;
      animations.push(clip);
    }
    return (
      nodes.push({
        name: ink ? 'SpiritForm' : 'HumanForm',
        children: g.scenes[0].nodes.map((k) => k + no),
        scale: ink ? hidden : [1, 1, 1],
      }) - 1
    );
  }
  const human = form(id, false),
    spirit = form(id + '-Ink', true);
  const buf = Buffer.concat(parts);
  const still = (name, phase) => {
    const result = new Map();
    const clip = animations.find((a) => a.name === name);
    for (const {
      sampler,
      target: { node, path },
    } of clip.channels) {
      const s = clip.samplers[sampler];
      const read = (i, width) => {
        const a = accessors[i],
          v = views[a.bufferView];

        const begin = v.byteOffset + (a.byteOffset ?? 0);
        return new Float32Array(buf.buffer, buf.byteOffset + begin, width * a.count);
      };
      const w = path === 'rotation' ? 4 : 3,
        times = read(s.input, 1),
        values = read(s.output, w);
      const frame = times.findIndex((t) => t >= phase * times.at(-1));
      const row = Array.from(values.slice(w * frame, w * frame + w));
      result.set(node + '-' + path, { node, path, row });
    }
    return result;
  };
  const h0 = still('Human_Idle', 0),
    h1 = still('Human_Jump_Start', 0.37);
  const i0 = still('Ink_Idle', 0),
    i1 = still('Ink_Jump', 0.14);
  const gem = new SphereGeometry(1, 16, 12);
  const attributes = {
    POSITION: attr(gem.attributes.position.array, 'VEC3', { min: [-1, -1, -1], max: [1, 1, 1] }),
    NORMAL: attr(gem.attributes.normal.array, 'VEC3'),
  };
  const indices = attr(gem.index.array, 'INDEX');
  const paint = [
    [0.009, 0.008, 0.031],
    id === 'Yanzhou' ? [0.012, 0.68, 0.67] : [0.99, 0.088, 0.18],
    [1, 0.53, 0.082],
  ];
  for (const [i, rgb] of paint.entries()) {
    const material =
      materials.push({
        name: 'Wash' + i,
        pbrMetallicRoughness: { baseColorFactor: [...rgb, 1], roughnessFactor: 0.72, metallicFactor: 0 },
        emissiveFactor: rgb.map((v) => v * 0.42),
      }) - 1;
    meshes.push({ name: 'Rain' + i, primitives: [{ indices, material, attributes }] });
  }
  // A tapered calligraphic stroke, with a thin ridge of pigment at the
  // outer edge. Three sizes reuse one mesh each throughout the handover.
  function stroke(type) {
    const p = [],
      rgb = [],
      tri = [];
    const steps = 84,
      slices = 12;
    const low = [0.008, 0.011, 0.047],
      edge = paint[type === 2 ? 2 : 1];
    for (let row = 0; row <= steps; row++) {
      const t = row / steps,
        a = (t - 0.5) * (type === 0 ? 5.19 : 4.23);
      const width = Math.pow(Math.max(0, sin(PI * t)), 0.81) * (0.654 + 0.54 * t);
      const radius = 0.54 + 0.48 * width + 0.114 * sin(6.8 * t - 0.66);
      const lift = (t - 0.5) * 2.28 + 0.096 * cos(7 * t);
      for (let j = 0; j < slices; j++) {
        const u = (tau * j) / slices;
        const r = radius + sin(u) * width * [0.093, 0.038, 0.018][type];
        const h = lift + cos(u) * width * [0.412, 0.137, 0.037][type];
        p.push(r * sin(a), h, r * cos(a));
        const rim = 0.5 + 0.5 * cos(u);
        const k = type === 0 ? 0.078 + 0.92 * rim ** 6 : type === 1 ? 0.42 + 0.56 * rim : 0.98;
        for (let axis = 0; axis < 3; axis++) rgb.push(low[axis] + (edge[axis] - low[axis]) * k);
        if (row > 0) {
          const v = (row - 1) * slices + j,
            w = (row - 1) * slices + ((j + 1) % slices);
          if (row > 1) tri.push(v, w, v + slices);
          if (row < steps) tri.push(w, w + slices, v + slices);
        }
      }
    }
    const arc = new BufferGeometry();
    arc.setAttribute('position', new Float32BufferAttribute(p, 3));
    arc.setIndex(tri);
    arc.computeVertexNormals();
    arc.computeBoundingBox();
    const box = arc.boundingBox;
    const material =
      materials.push({
        name: 'Brush' + type,
        doubleSided: true,
        pbrMetallicRoughness: { roughnessFactor: 0.315, metallicFactor: 0.117 },
        emissiveFactor: edge.map((v) => v * [0.019, 0.28, 0.52][type]),
      }) - 1;
    return (
      meshes.push({
        name: 'Sweep' + type,
        primitives: [
          {
            material,
            indices: attr(tri, 'INDEX'),
            attributes: {
              POSITION: attr(arc.attributes.position.array, 'VEC3', {
                min: box.min.toArray(),
                max: box.max.toArray(),
              }),
              NORMAL: attr(arc.attributes.normal.array, 'VEC3'),
              COLOR_0: attr(rgb, 'VEC3'),
            },
          },
        ],
      }) - 1
    );
  }
  const strokes = [stroke(0), stroke(1), stroke(2)];
  const drops = Array.from(
    { length: 32 },
    (_, i) =>
      nodes.push({
        name: 'Wash_' + i,
        mesh: i < 8 ? strokes[i < 4 ? 0 : i < 6 ? 1 : 2] : i % 5 === 0 ? 2 : i % 3 === 0 ? 4 : 3,
        scale: hidden,
      }) - 1,
  );
  const stage = nodes.push({ name: 'InkBloom_' + id, children: [human, spirit, ...drops] }) - 1;
  const sequence = (name, times) => {
    const input = attr(times, 'SCALAR', { min: [0], max: [Math.fround(times.at(-1))] });
    const clip = { name, channels: [], samplers: [] };
    const add = (node, path, fn) => {
      const values = times.flatMap((t) => fn(t / times.at(-1)));
      if (values.length !== times.length * (path === 'rotation' ? 4 : 3) || !values.every(Number.isFinite))
        throw Error('Bad pose ' + node + ' ' + path);
      const output = attr(values, path === 'rotation' ? 'VEC4' : 'VEC3');
      clip.channels.push({ sampler: clip.samplers.length, target: { node, path } });
      clip.samplers.push({ input, output });
    };
    return { clip, add };
  };
  // Visibility is encoded in each clip so third-party players can select any action.
  for (const a of animations) {
    const end = Math.max(...a.samplers.map((s) => accessors[s.input].max[0]));
    const { clip, add } = sequence('', [0, end]);
    const beast = a.name.startsWith('Ink_');
    add(human, 'scale', () => (beast ? hidden : [1, 1, 1]));
    add(spirit, 'scale', () => (beast ? [1, 1, 1] : hidden));
    for (const c of clip.channels) {
      c.sampler += a.samplers.length;
      a.channels.push(c);
    }
    a.samplers.push(...clip.samplers);
  }
  for (const reverse of [false, true]) {
    const { clip, add } = sequence(
      reverse ? 'ToHuman' : 'ToInk',
      Array.from({ length: 85 }, (_, i) => i / 60),
    );
    const phase = (p) => (reverse ? 1 - p : p);
    const wave = (p) => Math.sin(PI * clamp(p));
    for (const [first, last, animal] of [
      [h0, h1, false],
      [i0, i1, true],
    ]) {
      for (const [k, { node, path, row }] of first) {
        const alt = last.get(k)?.row ?? row;
        add(node, path, (t) => {
          const a = smooth(((animal ? 1 - phase(t) : phase(t)) - 0.01) / 0.32);
          return path === 'rotation'
            ? new Quaternion(...row)
                .slerp(new Quaternion(...alt), a)
                .normalize()
                .toArray()
            : row.map((v, i) => v + (alt[i] - v) * a);
        });
      }
      const group = animal ? spirit : human;
      const enter = (t) => (animal ? 1 - phase(t) : phase(t));
      const vanish = (t) => smooth((enter(t) - 0.245) / 0.25);
      add(group, 'scale', (t) =>
        [1, 1, 1].map((_, i) =>
          Math.max(0.00001, 1 - vanish(t) + (i === 1 ? -0.086 : 0.027) * wave(enter(t) / 0.49)),
        ),
      );
      add(group, 'translation', (t) => [0, 1.34 * vanish(t), 0]);
      add(group, 'rotation', (t) => turn(0, (animal ? -1 : 1) * 2.47 * vanish(t), 0));
    }
    for (const [i, node] of drops.entries()) {
      if (i < 8) {
        const start = (i % 4) * 0.023;
        const wind = (t) => clamp((phase(t) - 0.152 - start) / 0.646);
        const peak = (t) => Math.pow(wave(wind(t)), 1.32);
        const side = i % 2 ? -1 : 1;
        const lift = i < 4 ? (i < 2 ? -0.294 : 0.289) : i < 6 ? 0.11 : -0.133;
        add(node, 'translation', (t) => [0.084 * side * peak(t), 1.619 + lift + 0.79 * (wind(t) - 0.5), 0]);
        add(node, 'rotation', (t) =>
          turn(0.21 * side * sin(3 * wind(t)), i * 2.28 + wind(t) * tau * 1.12, -0.17 * side),
        );
        add(node, 'scale', (t) => {
          const r = (0.86 + 0.057 * i) * peak(t) + 0.00001;
          return [r, 0.00001 + peak(t) * (1.056 + 0.212 * (i % 3)), r];
        });
        continue;
      }
      const time = (t) => clamp((phase(t) - 0.03 * (i % 5) - 0.045) / (0.91 - 0.06 * (i % 5)));
      const a = (t) => i * 2.4 + phase(t) * tau * 1.24;
      const width = (t) => (1.23 + 0.31 * sin(i * 1.47)) * wave(time(t)) ** 0.55;
      const h = (t) => 1.65 + 1.24 * sin(4 * time(t) + i * 3.305);
      add(node, 'translation', (t) => [cos(a(t)) * width(t), h(t), sin(a(t)) * width(t)]);
      add(node, 'rotation', (t) => turn(-0.586 * cos(4 * time(t) + i * 3.305), -a(t), 0.36 + 0.29 * sin(i)));
      add(node, 'scale', (t) => {
        const k = Math.max(0.00001, wave(time(t)) ** 1.1);
        return [0.034 * k, 0.038 * k, k * (0.064 + 0.031 * (i % 5))];
      });
    }
    animations.push(clip);
  }
  const uint = (n) => {
    const b = Buffer.alloc(4);
    b.writeUInt32LE(n);
    return b;
  };
  const bytes = Buffer.from(
    JSON.stringify({
      asset: {
        version: '2.0',
        generator: 'InkBloom',
        copyright: 'InkBloom. Human motion rig from Quaternius (CC0) with InkBloom actions.',
      },
      extensionsUsed: ['KHR_materials_variants'],
      extensions: { KHR_materials_variants: { variants: [{ name: 'Dry' }, { name: 'Rain' }] } },
      scene: 0,
      scenes: [{ nodes: [stage], name: id }],
      nodes,
      meshes,
      skins,
      animations,
      materials,
      images,
      textures,
      buffers: [{ byteLength: len }],
      bufferViews: views,
      accessors,
    }),
  );
  const pad = -bytes.length & 3;
  const out = Buffer.concat([
    Buffer.from('glTF'),
    uint(2),
    uint(28 + bytes.length + pad + len),
    uint(bytes.length + pad),
    Buffer.from('JSON'),
    bytes,
    Buffer.alloc(pad, 32),
    uint(len),
    Buffer.from('BIN\0'),
    ...parts,
  ]);
  writeFileSync(new URL(id + '-Shift.glb', base), out);
  console.log(id, animations.length, out.length);
}
for (const name of ['Yanzhou', 'Zhutang']) pair(name);
