// Run with vite-node so sampling uses the same rig, bone mapping and poses as the game.
import { readFileSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { Bone, ShaderMaterial } from 'three';
import { CHARACTER_KEYS, characterModelPath, defaultLook } from '@/content/characters';
import { residentModelForCharacter } from '@/systems/figures/resident-models';
import { sharedGltfLoader } from '@/engine/render/gltf-loader';
import { CourierActor } from '@/systems/figures/quaternius-courier';
import { posePlayer } from '@/systems/figures/player-pose';

const durations = { Idle: 2.4, Walk: 1, Run: 0.65, Jump: 0.82, Attack: 0.62, Hit: 0.4, Death: 1.1 };
const paths = { translation: 'position', rotation: 'quaternion', scale: 'scale' } as const;
const material = new ShaderMaterial();
let clipsAdded = 0;
for (const key of CHARACTER_KEYS) {
  const model = characterModelPath(key);
  if (!model || residentModelForCharacter(key)) continue;
  const path = resolve('public', model);
  const bytes = readFileSync(path);
  const end = 20 + bytes.readUInt32LE(12);
  const doc = JSON.parse(bytes.toString('utf8', 20, end));
  doc.animations ??= [];
  const missing = Object.entries(durations).filter(([name]) => !doc.animations.some(a => a.name === name));
  if (!missing.length) continue;
  const source = await sharedGltfLoader.parseAsync(bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength), '');
  const actor = new CourierActor(source.scene, material);
  const look = defaultLook(key);
  const bones = [];
  actor.model.traverse(bone => {
    if (!(bone instanceof Bone)) return;
    const node = source.parser.associations.get(source.scene.getObjectByName(bone.name)!)?.nodes;
    if (node === undefined) throw Error('Missing source bone: ' + bone.name);
    bones.push({ bone, node });
  });
  const pieces = [bytes.subarray(end + 8)];
  let offset = pieces[0].length;
  function accessor(values, width, range = {}) {
    const data = Buffer.from(Float32Array.from(values).buffer);
    const bufferView = doc.bufferViews.push({ buffer: 0, byteOffset: offset, byteLength: data.length }) - 1;
    pieces.push(data);
    offset += data.length;
    return doc.accessors.push({ bufferView, componentType: 5126, type: {1:'SCALAR',3:'VEC3',4:'VEC4'}[width],
      count: values.length / width, ...range }) - 1;
  }
  for (const [name, duration] of missing) {
    const samples = 17;
    const tracks = bones.flatMap(({bone,node}) => Object.entries(paths).map(([path,prop]) =>
      ({ bone, node, path, prop, values: [] as number[] })));
    for (let i = 0; i < samples; i++) {
      const u = i / (samples - 1), arc = Math.sin(Math.PI * u), cycle = Math.PI * 2 * u;
      const fall = u * u * (3 - 2 * u);
      const rig = actor.rig;
      posePlayer(rig, { x:0, y:0, z:0, yaw:0, pitch:0, walk:cycle,
        stride:name === 'Walk' ? 1 : name === 'Run' ? 1.7 : 0,
        air:false, glide:false, dying:-1, hurt:name === 'Hit' ? Math.sin(Math.PI * Math.sqrt(u)) : 0,
        t:0, rest:name === 'Death' ? { lying:fall, sitting:0, groundPitch:0, groundRoll:0 } : undefined });
      rig.torso.scale.y += 0.012 * Math.sin(cycle);
      if (name === 'Attack') {
        const jab = Math.sin(Math.PI * u ** 1.25) ** 4;
        rig.armR.rotation.x += 1.55 * jab;
        rig.foreR.rotation.x += 0.75 * arc - 0.65 * jab;
        rig.torso.rotation.y += 0.32 * jab;
        rig.armL.rotation.x += 0.35 * arc;
      }
      if (name === 'Jump') {
        rig.hips.position.y += rig.hipsY * 0.32 * arc;
        rig.legL.rotation.x += 0.68 * arc;
        rig.legR.rotation.x += 0.38 * arc;
        rig.shinL.rotation.x -= 0.96 * arc;
        rig.shinR.rotation.x -= 0.70 * arc;
        rig.armL.rotation.x += 0.55 * arc;
        rig.armR.rotation.x += 0.55 * arc;
      }
      actor.applyRig(look, name === 'Attack' ? 0.8 : 0.2, 0.2);
      for (const track of tracks) track.values.push(...track.bone[track.prop].toArray());
    }
    const times = Array.from({length:samples}, (_, i) => Math.fround(duration * i / (samples - 1)));
    const input = accessor(times, 1, {min:[0], max:[times.at(-1)]});
    const single = accessor([0], 1, {min:[0],max:[0]});
    const channels = [], samplers = [];
    for (const {node, path, prop, values, bone} of tracks) {
      const width = path === 'rotation' ? 4 : 3;
      const constant = values.every((v,i) => Math.abs(v-values[i%width]) < 1e-6);
      const rest = source.scene.getObjectByName(bone.name)![prop].toArray();
      if (constant && rest.every((v,i) => Math.abs(v-values[i]) < 1e-6)) continue;
      const output = accessor(constant ? values.slice(0,width) : values,width);
      const sampler = samplers.push({input:constant ? single : input, output, interpolation:'LINEAR'})-1;
      channels.push({sampler,target:{node,path}});
    }
    doc.animations.push({name,channels,samplers});
    clipsAdded++;
  }
  actor.dispose();
  doc.buffers[0].byteLength = offset;
  const json = Buffer.from(JSON.stringify(doc));
  const padded = Buffer.alloc(Math.ceil(json.length / 4) * 4, 32);
  json.copy(padded);
  const header = Buffer.from(bytes.subarray(0,20)), chunk = Buffer.alloc(8);
  header.writeUInt32LE(28 + padded.length + offset,8);
  header.writeUInt32LE(padded.length,12);
  chunk.writeUInt32LE(offset);
  chunk.writeUInt32LE(0x004e4942,4);
  writeFileSync(path, Buffer.concat([header,padded,chunk,...pieces]));
}
material.dispose();
console.log(clipsAdded + ' NPC clips added');
