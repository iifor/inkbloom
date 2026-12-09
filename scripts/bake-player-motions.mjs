// Bake the missing poses into playable and village GLBs. Bind each rotation in
// the model's idle coordinate frame; joint indices and rest axes vary by rig.
import { readFileSync, writeFileSync } from 'node:fs';
import { Object3D, Quaternion, Euler, Vector3 } from 'three';
import { MeshoptDecoder } from 'three/examples/jsm/libs/meshopt_decoder.module.js';
import { resolve } from 'node:path';

await MeshoptDecoder.ready;
const sourceDir = process.argv[2];

const packs = {
  kaykit: ['rogue', 'mage', 'rogue-hooded', 'knight', 'barbarian'],
  'quaternius/rpg': ['Cleric', 'Ranger', 'Rogue', 'Warrior', 'Wizard', 'Monk'],
  'quaternius/cube': ['Character_Female_1', 'Character_Female_2', 'Character_Male_1', 'Character_Male_2'],
  'quaternius/cyber': ['Character'],
  'quaternius/platformer': ['Character'],
  'quaternius/animated': ['BaseCharacter'],
};
const durations = { TreadWater: 1.8, Swim: 1.25, Hover: 2, Flying: 1.6, Hit_React: 0.42, Death: 1.1, Jump: 0.8, Run: 0.62 };

function rotations(name, t) {
  const wave = Math.sin(2 * Math.PI * t);
  const beat = Math.sin(Math.PI * t);
  const pose = {};
  if (name === 'Hit_React') pose.spine = [-0.46 * Math.sin(Math.PI * Math.sqrt(t)), 0, 0.09 * beat];
  if (name === 'Death') pose.body = [-1.52 * t * t * (3 - 2*t), 0, 0.08 * t];
  if (name === 'Swim') pose.body = [0.95, 0, 0.10 * wave];
  if (name === 'Flying') pose.body = [0.45, 0, 0.04 * wave];
  for (const side of [-1, 1]) {
    const s = side === 1 ? 'l' : 'r';
    const cycle = wave * side;
    let arm, leg;
    switch (name) {
      case 'Run':
        arm = [0.65 * cycle, 0, 0];
        leg = [-0.82 * cycle, 0, 0];
        pose['shin'+s] = [0.7 * (1 + cycle), 0, 0];
        break;
      case 'Swim':
        arm = [-0.85 + 1.15 * cycle, 0.18 * side, side * (0.25 + 0.25 * Math.cos(2*Math.PI*t))];
        leg = [0.31 * cycle, 0, 0]; break;
      case 'TreadWater':
        arm = [-0.30 + 0.12 * wave, 0.20 * cycle, side * (0.55 + 0.25 * wave)];
        leg = [0.23 * cycle, 0, 0]; break;
      case 'Hover': case 'Flying':
        arm = [name === 'Flying' ? -0.6 : -0.12, 0, side * (0.78 + 0.09 * wave)];
        leg = [0.12 + 0.07 * cycle, 0, 0]; break;
      case 'Jump':
        arm = [-0.82 * beat, 0, side * 0.15 * beat];
        leg = [-0.65 * beat, 0, 0]; pose['shin'+s] = [1.1 * beat, 0, 0]; break;
      case 'Death':
        arm = [0.15 * t, 0, side * 0.38 * t]; break;
      case 'Hit_React':
        arm = [-0.36 * beat, 0, side * 0.12 * beat]; break;
    }
    if (arm) pose['arm'+s] = arm;
    if (leg) pose['leg'+s] = leg;
  }
  return pose;
}

for (const [pack, keys] of Object.entries(packs)) for (const key of keys) {
  const path = new URL('../public/models/'+pack+'/'+key+'.glb', import.meta.url);
  const bytes = readFileSync(sourceDir ? resolve(sourceDir,pack,key+'.glb') : path);
  const end = 20 + bytes.readUInt32LE(12);
  const doc = JSON.parse(bytes.toString('utf8',20,end));
  let bin = bytes.subarray(end+8);
  const idle = doc.animations.find(a => a.name === 'Idle');
  const objects = doc.nodes.map(n => {
    const o = new Object3D();
    if (n.matrix) { o.matrix.fromArray(n.matrix); o.matrix.decompose(o.position,o.quaternion,o.scale); }
    if (n.translation) o.position.fromArray(n.translation);
    if (n.rotation) o.quaternion.fromArray(n.rotation);
    if (n.scale) o.scale.fromArray(n.scale);
    return o;
  });
  doc.nodes.forEach((n,i) => n.children?.forEach(c => objects[i].add(objects[c])));
  const views = new Map();
  function viewBytes(index) {
    if (views.has(index)) return views.get(index);
    const view = doc.bufferViews[index], packed = view.extensions?.EXT_meshopt_compression;
    let data;
    if (packed) {
      data = Buffer.alloc(packed.count * packed.byteStride);
      MeshoptDecoder.decodeGltfBuffer(data, packed.count, packed.byteStride,
        bin.subarray(packed.byteOffset || 0, (packed.byteOffset || 0) + packed.byteLength), packed.mode, packed.filter);
    } else {
      data = bin.subarray(view.byteOffset || 0);
    }
    views.set(index,data);
    return data;
  }
  for (const c of idle.channels) {
    const a = doc.accessors[idle.samplers[c.sampler].output], data = viewBytes(a.bufferView);
    const dest = { rotation:'quaternion', scale:'scale', translation:'position' }[c.target.path];
    if (!dest || a.componentType !== 5126) throw Error('Unexpected idle channel');
    const offset = a.byteOffset || 0;
    objects[c.target.node][dest].fromArray(Array.from({length: dest === 'quaternion' ? 4 : 3}, (_,i) => data.readFloatLE(offset+4*i)));
  }
  const kay = pack === 'kaykit';
  const jointNames = { body: kay ? 'hips' : 'Body', spine: kay ? 'spine' : 'Torso' };
  for (const s of ['l','r']) for (const [role,bone] of Object.entries({arm:'upperarm',leg:'upperleg',shin:'lowerleg'}))
    jointNames[role+s] = bone+s;
  const normalize = s => s.toLowerCase().replace(/[._]/g,'');
  const ids = Object.fromEntries(Object.entries(jointNames).map(([role,name]) => {
    const i = doc.nodes.findIndex(n => normalize(n.name ?? '') === normalize(name));
    if (i < 0) throw Error(key+' missing '+name);
    return [role,i];
  }));
  function accessor(values, width, range) {
    const data = Buffer.from(Float32Array.from(values).buffer);
    const view = doc.bufferViews.push({buffer:0,byteOffset:bin.length,byteLength:data.length})-1;
    bin = Buffer.concat([bin,data]);
    return doc.accessors.push({bufferView:view,componentType:5126,count:values.length/width,type:['','SCALAR','','VEC3','VEC4'][width],...range})-1;
  }
  const frontier = ['quaternius/cube','quaternius/cyber','quaternius/platformer'].includes(pack);
  const names = frontier ? ['Run','Jump','Hit_React','Death'] : key === 'Monk' ? ['Jump'] :
    ['TreadWater','Swim','Hover','Flying', ...(kay ? ['Hit_React','Death'] : pack.endsWith('/rpg') ? ['Jump'] : [])];
  let changed = false;
  const idleSamples = new Map();
  let zeroTime;
  for (const name of names) {
    if (doc.animations.some(a => a.name === name)) continue;
    changed = true;
    const duration = Math.fround(durations[name]), frames = 17;
    const times = Array.from({length:frames},(_,i) => i*duration/(frames-1));
    const input = accessor(times,1,{min:[0],max:[duration]});
    const samplers = [], channels = [];
    function channel(node,path,output,time=input) {
      channels.push({target:{node,path},sampler:samplers.push({input:time,output,interpolation:'LINEAR'})-1});
    }
    const authored = new Set();
    for (const role of Object.keys(rotations(name,0))) {
      const node = ids[role], bone = objects[node];
      const parent = bone.parent?.getWorldQuaternion(new Quaternion()) ?? new Quaternion();
      const values = times.flatMap(time => {
        const [x,y,z] = rotations(name,time/duration)[role];
        const delta = new Quaternion().setFromEuler(new Euler(x,y,z));
        return parent.clone().invert().multiply(delta).multiply(parent).multiply(bone.quaternion).normalize().toArray();
      });
      channel(node,'rotation',accessor(values,4));
      authored.add(node+'/rotation');
    }
    if (name === 'Death') {
      const bone = objects[ids.body];
      const lift = bone.getWorldPosition(new Vector3()).y;
      const start = bone.position.clone(), finish = bone.parent.worldToLocal(bone.getWorldPosition(new Vector3()).add(new Vector3(0,-0.82*lift,0)));
      channel(ids.body,'translation',accessor(times.flatMap(time => start.clone().lerp(finish,(time/duration)**2).toArray()),3));
      authored.add(ids.body+'/translation');
    }
    // Use the donor idle's first frame for the other joints. Reuse the source
    // bytes rather than copying all of its animation curves.
    for (const c of idle.channels) {
      if (authored.has(c.target.node+'/'+c.target.path)) continue;
      const source = idle.samplers[c.sampler].output;
      if (!idleSamples.has(source))
        idleSamples.set(source,doc.accessors.push({...doc.accessors[source],count:1,min:undefined,max:undefined})-1);
      zeroTime ??= doc.accessors.push({...doc.accessors[input],count:1,max:[0]})-1;
      channel(c.target.node,c.target.path,idleSamples.get(source),zeroTime);
    }
    doc.animations.push({name,samplers,channels});
  }
  if (!changed) continue;
  doc.buffers[0].byteLength = bin.length;
  const json = Buffer.from(JSON.stringify(doc));
  const padded = Buffer.alloc(Math.ceil(json.length/4)*4,0x20); json.copy(padded);
  const header = Buffer.from(bytes.subarray(0,20)), chunk = Buffer.alloc(8);
  header.writeUInt32LE(28+padded.length+bin.length,8); header.writeUInt32LE(padded.length,12);
  chunk.writeUInt32LE(bin.length); chunk.writeUInt32LE(0x004e4942,4);
  writeFileSync(path,Buffer.concat([header,padded,chunk,bin]));
}
