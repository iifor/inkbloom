// Post-process authored GLB clips at build time. All measurements use the
// actual skinned geometry. No skinning or IK work is added to the game loop.
import { readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { AnimationMixer, Box3, Euler, Matrix4, Quaternion, Texture, Vector3 } from 'three';
import { GLTFLoader } from 'three/examples/jsm/loaders/GLTFLoader.js';
import { MeshoptDecoder } from 'three/examples/jsm/libs/meshopt_decoder.module.js';

const models = fileURLToPath(new URL('../public/models/', import.meta.url));
const loader = new GLTFLoader().setMeshoptDecoder(MeshoptDecoder);
loader.register(() => ({ name: 'headless-textures', loadTexture: async () => new Texture() }));
const norm = (s) => s.toLowerCase().replace(/[._-]/g, '');
const V = (x, y, z) => new Vector3(x, y, z);
const Q = () => new Quaternion();
const point = (o) => o.getWorldPosition(V());
const rotation = (o) => o.getWorldQuaternion(Q());
const allFiles = (dir) =>
  readdirSync(dir, { withFileTypes: true }).flatMap((e) =>
    e.isDirectory() ? allFiles(join(dir, e.name)) : e.name.endsWith('.glb') ? [join(dir, e.name)] : [],
  );
const samples = 33;
// Refit only the named player assets without rewriting their land/flight clips.
const swimOnly = process.argv[2] === '--swimming';
const waterMotion = name => name === 'Swim' || name === 'TreadWater';
const crawl = [
  [0, 0.08, -0.05, 0.97],
  [0.19, 0.24, -0.49, 0.75],
  [0.43, 0.22, -0.67, -0.15],
  [0.6, 0.14, -0.25, -0.91],
  [0.77, 0.54, 0.43, -0.25],
  [0.9, 0.29, 0.25, 0.64],
  [1, 0.08, -0.05, 0.97],
];

function direct(bone, from, to) {
  const delta = Q().setFromUnitVectors(from.normalize(), to.normalize()),
    parent = rotation(bone.parent);
  bone.quaternion.premultiply(parent.clone().invert().multiply(delta).multiply(parent)).normalize();
  bone.updateWorldMatrix(false, true);
}

// Solve from the imported joint pivots rather than assuming a local bone axis.
function reach(upper, fore, hand, target, pole) {
  const shoulder = point(upper),
    elbow = point(fore),
    wrist = point(hand);
  const a = shoulder.distanceTo(elbow),
    b = elbow.distanceTo(wrist);
  const axis = target.clone().sub(shoulder).normalize();
  const dist = Math.min(a + b - 0.0001, Math.max(Math.abs(a - b) + 0.0001, target.distanceTo(shoulder)));
  const along = (a * a - b * b + dist * dist) / (2 * dist);
  pole.addScaledVector(axis, -pole.dot(axis)).normalize();
  const desired = axis
    .clone()
    .multiplyScalar(along)
    .addScaledVector(pole, Math.sqrt(Math.max(0, a * a - along * along)));
  direct(upper, elbow.sub(shoulder), desired);
  const nextElbow = point(fore);
  direct(fore, point(hand).sub(nextElbow), shoulder.addScaledVector(axis, dist).sub(nextElbow));
}

async function refine(file) {
  const bytes = readFileSync(file),
    end = 20 + bytes.readUInt32LE(12);
  const doc = JSON.parse(bytes.toString('utf8', 20, end));
  const creature = /[\\/](wild|countryside)[\\/]|[\\/]ink-/.test(file);
  const contactMotion = (name) =>
    creature && /(?:^|[_| ])(?:idle|fly(?:ing)?|attack|hit|run|walk|jump|gallop)$/i.test(name);
  const candidates = doc.animations?.filter(
    (a) => swimOnly ? waterMotion(a.name) && !a.extras?.swimAlignment :
      !a.extras?.thirdPersonSupport &&
      ((/^(Swim|TreadWater|Hover|Flying)$/.test(a.name) &&
        doc.animations.some((c) => c.name === 'TreadWater')) ||
        /(?:^|[|_])Death$/i.test(a.name) ||
        contactMotion(a.name) ||
        (['Jump', 'Run', 'Hit_React'].includes(a.name) &&
          a.samplers.some((s) => doc.accessors[s.input].count === 17))),
  );
  if (!candidates?.length) return [];
  const gltf = await loader.parseAsync(
    bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength),
    '',
  );
  const root = gltf.scene,
    mixer = new AnimationMixer(root);
  const nodes = new Map(),
    byId = new Map();
  root.traverse((o) => {
    const id = gltf.parser.associations.get(o)?.nodes;
    if (id !== undefined) {
      byId.set(id, o);
      if (o.isBone) nodes.set(norm(o.name), o);
    }
  });
  // An armed idle can twist the whole pelvis by 45 degrees. In the water the
  // two sides must start from the same neutral frame before solving the reach.
  root.updateMatrixWorld(true);
  const bind = new Map([...nodes.values()].map(o => [o, {
    q: o.quaternion.clone(), parent: rotation(o.parent),
  }]));
  const idle = gltf.animations.find((c) => /(?:^|[|_])Idle$/i.test(c.name)) ?? gltf.animations[0];
  mixer.clipAction(idle).play();
  mixer.update(0);
  root.updateMatrixWorld(true);
  const ref = new Box3().setFromObject(root, true),
    height = ref.max.y - ref.min.y;
  const body = nodes.get('body') ?? nodes.get('hips');
  const hips = body && point(body);
  const rest = new Map(
    [...nodes.values()].map((o) => [
      o,
      { p: o.position.clone(), q: o.quaternion.clone(), parent: rotation(o.parent) },
    ]),
  );
  const limbs = ['l', 'r'].map((s) => {
    const shin = nodes.get('lowerleg' + s),
      foot = nodes.get('foot' + s);
    return {
      s,
      sign: s === 'l' ? 1 : -1,
      shin,
      foot,
      offset:
        shin && foot && foot.parent !== shin
          ? shin.matrixWorld.clone().invert().multiply(foot.matrixWorld)
          : null,
      upper: nodes.get('upperarm' + s),
      fore: nodes.get('lowerarm' + s),
      hand: nodes.get('hand' + s) ?? nodes.get('fist1' + s) ?? nodes.get('fist' + s),
    };
  });
  mixer.stopAllAction();
  const chunks = [bytes.subarray(end + 8)];
  let length = chunks[0].length;
  function accessor(values, width) {
    const data = Buffer.from(Float32Array.from(values).buffer),
      view = doc.bufferViews.length;
    doc.bufferViews.push({ buffer: 0, byteOffset: length, byteLength: data.length });
    chunks.push(data);
    length += data.length;
    return (
      doc.accessors.push({
        bufferView: view,
        componentType: 5126,
        count: values.length / width,
        type: { 1: 'SCALAR', 3: 'VEC3', 4: 'VEC4' }[width],
        ...(width === 1 ? { min: [values[0]], max: [values.at(-1)] } : {}),
      }) - 1
    );
  }
  const scene = doc.scenes[doc.scene ?? 0];
  let floorNode = scene.nodes.find((id) => doc.nodes[id].name === 'FallGroundContact');
  const airborne = creature && gltf.animations.some((c) => /fly|hover|float/i.test(c.name));
  const changed = [];
  for (const anim of candidates) {
    const name = anim.name,
      clip = gltf.animations.find((c) => c.name === name),
      death = /(?:^|[|_])Death$/i.test(name);
    const waterRig = doc.animations.some((c) => c.name === 'TreadWater');
    const aquatic = waterRig && (name === 'Swim' || name === 'TreadWater'),
      air = waterRig && (name === 'Flying' || name === 'Hover');
    const generated =
      anim.samplers.some((s) => doc.accessors[s.input].count === 17) &&
      anim.samplers.some((s) => doc.accessors[s.input].count === 1);
    const correctFeet =
      (generated || aquatic) &&
      limbs.some((l) => l.offset) &&
      ['Jump', 'Run', 'Swim', 'Flying', 'Hover', 'TreadWater'].includes(name);
    const ground = contactMotion(name);
    if (!death && !(aquatic || air || correctFeet || ground)) continue;
    const raw = mixer.clipAction(clip).play(),
      tracks = new Map(),
      floor = [],
      times = [];
    const set = new Set();
    function poseBone(o, x, y, z) {
      const r = (aquatic ? bind : rest).get(o);
      if (!r) return;
      o.quaternion
        .copy(r.parent)
        .invert()
        .multiply(Q().setFromEuler(new Euler(x, y, z)))
        .multiply(r.parent)
        .multiply(r.q)
        .normalize();
      set.add(o);
      o.updateWorldMatrix(true, true);
    }
    for (let i = 0; i < samples; i++) {
      const u = i / (samples - 1),
        wave = Math.sin(2 * Math.PI * u);
      // Restore the unkeyed joints too: the result must be independent of the previous frame.
      for (const [bone, r] of rest) {
        bone.position.copy(r.p);
        bone.quaternion.copy(r.q);
      }
      raw.time = Math.min(u, 0.999999) * clip.duration;
      // Three skips writes when a result is identical to the last evaluated key;
      // toggling the action restores and reapplies even constant construction keys.
      raw.stop().play();
      raw.time = Math.min(u, 0.999999) * clip.duration;
      mixer.update(0);
      root.updateMatrixWorld(true);
      times.push(Math.fround(clip.duration * u));
      if ((aquatic || air) && body) {
        const swim = name === 'Swim',
          fly = name === 'Flying',
          hover = name === 'Hover';
        const glider = !/([\\/]mage|rogue-hooded|[\\/]rpg[\\/](Wizard|Warrior|Rogue))\.glb$/i.test(file);
        if (aquatic) {
          for (const [key, bone] of nodes) {
            if (/^(hips|spine|chest|torso|neck|shoulder[lr]|upperarm[lr]|lowerarm[lr]|hand[lr]|fist[lr]|foot[lr])$/.test(key))
              poseBone(bone, 0, 0, 0);
          }
        }
        // Roll around the swimming axis, keeping the spine on the line of travel.
        poseBone(body, swim ? 1.385 : fly ? (glider ? 0.31 : 1.0) : aquatic ? 0.15 : 0.1,
          swim ? 0.12 * wave : 0, aquatic ? 0 : 0.025 * wave);
        poseBone(nodes.get('head'), swim ? -0.91 : fly ? -0.27 : aquatic ? -0.13 : -0.05, 0, 0);
        for (const { s, sign, upper, fore, hand } of limbs) {
          const cycle = (u + (s === 'r' ? 0.5 : 0)) % 1,
            w = Math.sin(cycle * Math.PI * 2);
          const kick = Math.sin(cycle * Math.PI * 6);
          poseBone(nodes.get('upperleg' + s), swim ? 0.17 * kick : air ? 0.2 + 0.07 * w : -0.5 + 0.25 * w,
            0, aquatic && !swim ? sign * (0.19 + 0.09 * Math.cos(cycle * Math.PI * 2)) : 0);
          poseBone(
            nodes.get('lowerleg' + s),
            swim ? 0.18 + 0.14 * Math.sin(cycle * Math.PI * 6 - 1.2) : air ? 0.32 + 0.1 * w : 0.86 - 0.29 * w,
            0,
            0,
          );
          const a = point(upper),
            b = point(fore),
            c = point(hand),
            span = a.distanceTo(b) + b.distanceTo(c);
          let target, pole;
          if (swim) {
            const j = crawl.findIndex((row) => row[0] > cycle),
              l = crawl[j - 1],
              r = crawl[j];
            const t = (cycle - l[0]) / (r[0] - l[0]),
              interp = (k) => l[k] + (r[k] - l[k]) * t;
            target = a.clone().add(V(sign * interp(1), interp(2), interp(3)).multiplyScalar(span));
            pole = V(sign, 0.25, -0.12);
          } else if (air && glider) {
            target = V(
              hips.x + (sign * 0.36 * height) / 1.65,
              ref.min.y + (1.25 * height) / 1.65,
              hips.z + (0.78 * height) / 1.65,
            );
            pole = V(sign, -0.75, -0.25);
          } else {
            target = a
              .clone()
              .add(
                V(
                  sign * (aquatic ? 0.56 + 0.23 * wave : 0.82),
                  aquatic ? -0.16 + 0.06 * Math.cos(4 * Math.PI * u) : hover ? -0.08 : -0.27,
                  aquatic ? 0.49 - 0.15 * Math.cos(2 * Math.PI * u) : fly ? -0.44 : 0.17,
                ).multiplyScalar(span),
              );
            // Keep the elbow out so the forearm sweeps along the surface.
            pole = aquatic ? V(sign, -0.39, -0.64) : V(sign, -0.8, -0.22);
          }
          reach(upper, fore, hand, target, pole);
          set.add(upper);
          set.add(fore);
        }
      }
      if (correctFeet)
        for (const { shin, foot, offset } of limbs)
          if (offset) {
            const local = new Matrix4()
              .copy(foot.parent.matrixWorld)
              .invert()
              .multiply(shin.matrixWorld)
              .multiply(offset);
            local.decompose(foot.position, foot.quaternion, V());
            foot.updateWorldMatrix(true, true);
            set.add(foot);
          }
      for (const o of set) {
        const id = gltf.parser.associations.get(o).nodes;
        for (const [prop, kind] of [
          [o.quaternion, 'rotation'],
          ...(correctFeet && limbs.some((l) => l.foot === o && l.offset)
            ? [[o.position, 'translation']]
            : []),
        ]) {
          const key = id + '/' + kind;
          let tr = tracks.get(key);
          if (!tr) {
            tr = { id, kind, values: [] };
            tracks.set(key, tr);
          }
          const v = prop.toArray();
          if (
            kind === 'rotation' &&
            tr.values.length &&
            v.reduce((n, x, k) => n + x * tr.values[tr.values.length - 4 + k], 0) < 0
          )
            for (let k = 0; k < 4; k++) v[k] *= -1;
          tr.values.push(...v);
        }
      }
      if (death || ground) {
        const gap = ref.min.y - new Box3().setFromObject(root, true).min.y;
        const clearance = airborne ? (height * 0.27) / 0.73 : 0;
        floor.push(death ? gap : Math.max(0, gap - clearance));
      }
    }
    raw.stop();
    if ((death || ground) && Math.max(...floor.map(Math.abs)) > height * (death ? 0.065 : 0.085)) {
      if (floorNode === undefined) {
        floorNode = doc.nodes.push({ name: 'FallGroundContact', children: scene.nodes }) - 1;
        scene.nodes = [floorNode];
      }
      tracks.set('floor', {
        id: floorNode,
        kind: 'translation',
        values: floor.flatMap((d, i) => [0, death ? d * Math.min(1, i / 3) : d, 0]),
      });
    }
    if (!tracks.size) continue;
    const input = accessor(times, 1);
    for (const { id, kind, values } of tracks.values()) {
      const sam = { input, output: accessor(values, kind === 'rotation' ? 4 : 3), interpolation: 'LINEAR' };
      const old = anim.channels.find((c) => c.target.node === id && c.target.path === kind);
      if (old && anim.channels.filter((c) => c.sampler === old.sampler).length === 1)
        anim.samplers[old.sampler] = sam;
      else if (old) old.sampler = anim.samplers.push(sam) - 1;
      else anim.channels.push({ target: { node: id, path: kind }, sampler: anim.samplers.push(sam) - 1 });
    }
    anim.extras = { ...anim.extras, thirdPersonSupport: 1, ...(aquatic ? { swimAlignment: 1 } : {}) };
    changed.push(name);
  }
  if (!changed.length) return [];
  doc.buffers[0].byteLength = length;
  const json = Buffer.from(JSON.stringify(doc)),
    padded = Buffer.alloc(Math.ceil(json.length / 4) * 4, 32);
  json.copy(padded);
  const header = Buffer.from(bytes.subarray(0, 20)),
    chunk = Buffer.alloc(8);
  header.writeUInt32LE(28 + padded.length + length, 8);
  header.writeUInt32LE(padded.length, 12);
  chunk.writeUInt32LE(length);
  chunk.writeUInt32LE(0x004e4942, 4);
  writeFileSync(file, Buffer.concat([header, padded, chunk, ...chunks]));
  return changed;
}

let count = 0;
for (const file of swimOnly ? process.argv.slice(3).map(path => join(models, path)) : allFiles(models)) {
  const changed = await refine(file);
  if (changed.length) {
    count += changed.length;
    console.log(file.slice(models.length), changed.join(', '));
  }
}
console.log(count + ' clips updated.');
