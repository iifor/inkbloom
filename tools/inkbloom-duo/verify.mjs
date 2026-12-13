import { createPlayer } from './player.mjs';
import { createDynamics, expressions } from './motion.mjs';
import { readFileSync } from 'node:fs';
import assert from 'node:assert/strict';
import { AnimationMixer, Box3, LoopOnce, Texture, Vector3, Quaternion } from 'three';
import { GLTFLoader } from 'three/examples/jsm/loaders/GLTFLoader.js';
import { style, dressedFile, zones } from './wardrobe.mjs';
const base = new URL('../../art/models/inkbloom/', import.meta.url);
const loader = new GLTFLoader().register(() => ({
  name: 'test-data',
  loadTexture: async () => new Texture(),
}));
const buf = (file) => {
  const b = readFileSync(file);
  return b.buffer.slice(b.byteOffset, b.byteLength + b.byteOffset);
};
function exercise(scene, animations, label) {
  const mixer = new AnimationMixer(scene);
  const fx = createDynamics(scene, { seed: label.startsWith('Y') ? 1 : 2 });
  let clip, action;
  function start(name) {
    fx.restore();
    mixer.stopAllAction();
    clip = animations.find((a) => a.name === name);
    action = mixer.clipAction(clip).reset().play();
  }
  function tick(dt, wind, rain = false) {
    fx.restore();
    mixer.update(dt);
    fx.update(dt, { clip: clip.name, stepTime: action.time, cycle: clip.duration, wind, rain });
  }
  const lids = scene.getObjectByName('Lids'),
    eyes = scene.getObjectByName('Ink_Eyes');
  const panel = scene.getObjectByName('Wind_Panel_L1'),
    strand = scene.getObjectByName('Wind_Lock_R2') ?? scene.getObjectByName('Wind_Silk1');
  const faces = [];
  scene.traverse((n) => {
    if (n.isSkinnedMesh) faces.push(n);
  });
  for (const key of Object.keys(expressions).slice(2)) {
    fx.poseFace(key, 'Human_Idle', 0, 0.001);
    for (const face of faces) assert(face.morphTargetInfluences[face.morphTargetDictionary[key]] < 0.01);
    fx.poseFace(key, 'Human_Idle', 0, 0.3);
    for (const face of faces) assert.equal(face.morphTargetInfluences[face.morphTargetDictionary[key]], 1);
  }
  fx.poseFace('Neutral', 'Human_Idle', 0, 0, true);
  const metrics = (wind, seconds) => {
    let p = 0,
      l = 0,
      minOpen = 1,
      maxOpen = 0;
    for (let t = 0; t < seconds * 60; t++) {
      tick(1 / 60, wind);
      const openness = clip.name.startsWith('Ink_') ? eyes.scale.y : lids.scale.y;
      minOpen = Math.min(minOpen, openness);
      maxOpen = Math.max(maxOpen, openness);
      p += panel.quaternion.z;
      l += strand.userData.inkSpring.role === 'Silk' ? strand.quaternion.y : strand.quaternion.z;
    }
    assert(minOpen < 0.11 && maxOpen > 0.9, clip.name + ' blink ' + minOpen + ' ' + maxOpen);
    return [p, l].map((v) => v / (seconds * 60));
  };
  start('Human_Walk');
  const left = metrics(-1, 6),
    right = metrics(1, 6);
  assert(left[0] < -0.02 && right[0] > 0.02);
  assert(Math.abs(left[1] - right[1]) > 0.01);
  for (let t = 0; t < 150; t++) tick(1 / 30, 0.7, true);
  assert.equal(fx.wetness, 1);
  start('ToInk');
  for (let t = 0; t < 41; t++) tick(1 / 30, 0.7);
  assert(fx.wetness > 0.9 && fx.wetness < 1);
  start('Ink_Run');
  metrics(1, 6);
  start('Ink_Swim');
  for (let t = 0; t < 26; t++) tick(1 / 24, -0.37);
  assert.equal(fx.wetness, 1);
  start('Human_Idle');
  for (let t = 0; t < 32 * 30; t++) tick(1 / 30, 0);
  assert.equal(fx.wetness, 0);
  for (const c of animations) {
    start(c.name);
    for (let t = 0; t < 9; t++) {
      tick(0.064, t % 2 ? 1.4 : -1.4, true);
      scene.traverse((n) => {
        if (!n.isBone) return;
        assert(Math.abs(n.quaternion.length() - 1) < 0.001, c.name + ' ' + n.name);
        assert(n.position.toArray().every(Number.isFinite));
      });
    }
  }
  fx.dispose();
  mixer.stopAllAction();
  const p = createPlayer(scene, animations);
  for (const name of ['Human_Run', 'Human_Sprint']) {
    const stride = animations.find((c) => c.name === name);
    assert(stride, label + ' missing ' + name);
    for (const track of stride.tracks) {
      assert.equal(track.times[0], 0);
      const width = track.getValueSize();
      for (let i = 0; i < width; i++)
        assert(Math.abs(track.values[i] - track.values.at(i - width)) < 0.0001, name + ' loop ' + track.name);
    }
  }
  // Check the animated boot soles, not the ankle control: it can be
  // above the floor while the toe is visibly crossing it.
  const human = faces.find((o) => o.userData.parts.includes('Boots'));
  const attrs = human.geometry.attributes,
    boots = human.userData.parts.indexOf('Boots');
  const indices = Array.from({ length: attrs.position.count }, (_, i) => i).filter(
    (i) => attrs._inkpart.getX(i) === boots && attrs.position.getY(i) < 0.09,
  );
  assert(indices.length > 0);
  const v = new Vector3();
  for (const name of ['Idle', 'Walk', 'Run', 'Sprint', 'Jump']) {
    const a = mixer
      .clipAction(animations.find((t) => t.name === 'Human_' + name))
      .reset()
      .play();
    let min = Infinity,
      max = -Infinity;
    for (let j = 0; j < 121; j++) {
      a.time = (a.getClip().duration * j) / 120;
      mixer.update(0);
      scene.updateMatrixWorld(true);
      const y = Math.min(
        ...indices.map((i) => human.getVertexPosition(i, v).applyMatrix4(human.matrixWorld).y),
      );
      min = Math.min(min, y);
      max = Math.max(max, y);
    }
    a.stop();
    assert(min > -0.015 && min < 0.015, name + ' sole contact ' + min);
    if (name === 'Jump') assert(max > 1);
  }
  // The end of each shin must meet its independent boot target. Check
  // both the baked samples and playback between keys on fast strides.
  const joints = ['L', 'R'].map((s) =>
    ['Foot_' + s, 'LowerLeg_' + s + '_end'].map((k) => scene.getObjectByName(k)),
  );
  const body = scene.getObjectByName('Body'),
    aPos = new Vector3(),
    bPos = new Vector3();
  let worst = 0,
    flex = 0;
  for (const c of animations.filter((c) => c.name.startsWith('Human_'))) {
    const action = mixer.clipAction(c).reset().setLoop(LoopOnce, 1).play();
    action.clampWhenFinished = true;
    const stride = /^Human_(Walk|Run|Sprint|Jump|Idle)/.test(c.name);
    const times = c.tracks.reduce((long, t) => (long.length < t.times.length ? t.times : long), []);
    const check = stride
      ? Array.from(
          { length: Math.ceil(c.duration * 120) + 1 },
          (_, i) => (c.duration * i) / Math.ceil(c.duration * 120),
        )
      : times;
    let lo = Infinity,
      hi = -Infinity;
    for (const t of check) {
      action.time = t;
      mixer.update(0);
      lo = Math.min(lo, body.position.y);
      hi = Math.max(hi, body.position.y);
      for (const [foot, end] of joints) {
        const gap = foot.getWorldPosition(aPos).distanceTo(end.getWorldPosition(bPos));
        assert(gap < (stride ? 0.011 : 0.022), c.name + ' ankle gap ' + gap + ' at ' + t);
        if (stride) worst = Math.max(worst, gap);
      }
      const muscle = scene.getObjectByName('Biceps_L');
      if (muscle) flex = Math.max(flex, muscle.scale.z - 1);
    }
    if (c.name.includes('Walk')) assert(hi - lo < 0.129);
    if (/Run|Sprint/.test(c.name)) assert(hi - lo < 0.242, c.name + ' hip range ' + (hi - lo));
    action.stop();
  }
  if (label.startsWith('Yanzhou')) assert(flex > 0.105);
  console.log(label, 'max ankle gap in locomotion', worst.toFixed(5), 'flex', flex.toFixed(3));
  const foot = scene.getObjectByName('Foot_L');
  p.play('Human_Run');
  p.update(0.158);
  const before = foot.position.clone();
  p.play('Human_Walk');
  p.update(0.001);
  assert(before.distanceTo(foot.position) < 0.015);
  p.update(0.072);
  const gaitPhases = [];
  p.byWeight((key, t) => {
    gaitPhases.push(t);
    return 0;
  });
  assert.equal(gaitPhases.length, 2);
  assert(Math.abs(gaitPhases[0] - gaitPhases[1]) < 0.00001);
  p.play('Human_Run');
  p.update(0.041);
  assert(Math.abs(p.byWeight(() => 1) - 1) < 1e-6);
  p.play('Human_Sprint');
  p.update(0.084);
  const sprintPhase = p.action.time / p.action.getClip().duration;
  p.byWeight((key, t) => {
    assert(Math.abs(t - sprintPhase) < 0.00001, key + ' lost phase during sprint transition');
    return 0;
  });
  p.update(1.5);
  assert.equal(p.action.getClip().name, 'Human_Sprint');
  p.play('Human_Jump');
  for (let i = 0; i < 85; i++) p.update(1 / 60);
  assert.equal(p.action.getClip().name, 'Human_Idle');
  p.play('Human_Sit_Down');
  p.update(4);
  assert.equal(p.action.getClip().name, 'Human_Sit_Down');
  p.mixer.stopAllAction();
  console.log(
    label,
    'expressions, interrupted fades, full jump, blink, wind reversal, wet transition, swimming and drying passed',
  );
}
// UVs and wardrobe slots split the ring in the GLB. Every quantity
// affecting deformation, silhouette and lighting must agree across it.
function verifyJaw(mesh, label) {
  const g = mesh.geometry,
    a = g.attributes,
    slot = mesh.userData.parts;
  const neck = slot.indexOf('Neck'),
    face = slot.indexOf('Face');
  const point = (i) => [a.position.getX(i), a.position.getY(i), a.position.getZ(i)].join('/');
  let top = -Infinity;
  for (let i = 0; i < a.position.count; i++)
    if (a._inkpart.getX(i) === neck) top = Math.max(top, a.position.getY(i));
  const ring = new Map();
  for (let i = 0; i < a.position.count; i++)
    if (a._inkpart.getX(i) === neck && a.position.getY(i) === top) ring.set(point(i), i);
  assert.ok(ring.size > 100);
  const checked = new Set();
  for (let i = 0; i < a.position.count; i++) {
    if (a._inkpart.getX(i) !== face || a.position.getY(i) !== top) continue;
    const k = ring.get(point(i));
    assert.ok(k !== undefined, label + ' open jaw boundary');
    checked.add(k);
    for (const attr of [
      a.normal,
      a.color,
      a.skinWeight,
      a.skinIndex,
      a._inkweather,
      a._inkdye,
      ...g.morphAttributes.position,
    ]) {
      for (let c = 0; c < attr.itemSize; c++)
        assert.equal(attr.getComponent(i, c), attr.getComponent(k, c), label + ' unmatched neck at ' + k);
    }
  }
  assert.equal(checked.size, ring.size, label + ' incomplete neck ring');
}
// Each pad needs contact only in the load-bearing part of a stride.
// Include fractional key times so interpolation is tested as well.
function verifyPaws(scene, mesh, clips, label) {
  const attr = mesh.geometry.attributes,
    leg = mesh.userData.parts.indexOf('Legs');
  const feet = [[], [], [], []],
    p = attr.position;
  for (let i = 0; i < p.count; i++)
    if (attr._inkpart.getX(i) === leg && p.getY(i) < 0.015) {
      feet[(p.getX(i) > 0 ? 1 : 0) + (p.getZ(i) < 0 ? 2 : 0)].push(i);
    }
  for (const samples of feet) assert(samples.length > 100, label + ' missing pads');
  const mixer = new AnimationMixer(scene),
    v = new Vector3();
  let peak = 0,
    contacts = 0;
  for (const name of ['Idle', 'Walk', 'Run']) {
    const clip = clips.find((c) => c.name === name);
    const action = mixer.clipAction(clip).play(),
      run = name === 'Run';
    for (let i = 0; i < 144; i++) {
      const t = i / 144;
      action.time = t * clip.duration;
      mixer.update(0);
      scene.updateMatrixWorld(true);
      for (const [k, samples] of feet.entries()) {
        const phase = (t + (k < 2 ? 0 : run ? 0.41 : 0.735) + (k % 2 ? (run ? 0.138 : 0.5) : 0)) % 1;
        if (name !== 'Idle' && phase >= (run ? 0.385 : 0.593)) continue;
        let low = Infinity;
        for (const j of samples)
          low = Math.min(low, mesh.getVertexPosition(j, v).applyMatrix4(mesh.matrixWorld).y);
        assert(low > -0.002 && low < 0.004, label + ' ' + name + ' pad ' + k + ' at ' + t + ' height ' + low);
        contacts++;
        peak = Math.max(peak, Math.abs(low));
      }
    }
    action.stop();
  }
  console.log(label, contacts, 'paw contacts, peak distance', peak.toFixed(5));
}
// Follow the flexible throat and underside of the jaw through the clips.
// Compare triangle orientation in a rotating head/neck reference frame,
// so a somersault of the entire body is not itself considered an inversion.
function verifyFlex(scene, mesh, clips, label) {
  const { attributes: a, index } = mesh.geometry;
  const ids = mesh.userData.parts;
  const neck = scene.getObjectByName('Neck'),
    head = scene.getObjectByName('Head');
  const joint = mesh.skeleton.bones.indexOf(neck);
  const pts = Array.from({ length: a.position.count }, (_, i) =>
    new Vector3().fromBufferAttribute(a.position, i),
  );
  const used = new Set(),
    triangles = [];
  const u = new Vector3(),
    v = new Vector3();
  const cross = (i, j, k, n) => n.subVectors(pts[j], pts[i]).cross(u.subVectors(pts[k], pts[i]));
  const neckWeight = (i) =>
    [0, 1, 2, 3].some((c) => a.skinIndex.getComponent(i, c) === joint && a.skinWeight.getComponent(i, c) > 0);
  for (let n = 0; n < index.count; n += 3) {
    const i = index.getX(n),
      j = index.getX(n + 1),
      k = index.getX(n + 2);
    const slot = ids[a._inkpart.getX(i)];
    if (slot !== 'Neck' && !(slot === 'Face' && (neckWeight(i) || neckWeight(j) || neckWeight(k)))) continue;
    const normal = cross(i, j, k, new Vector3());
    triangles.push({ i, j, k, normal, area: normal.length() });
    used.add(i).add(j).add(k);
  }
  const q = new Quaternion(),
    r = new Quaternion(),
    mixer = new AnimationMixer(scene);
  let minRatio = 1,
    alignment = 1,
    count = 0;
  for (const clip of clips) {
    const action = mixer.clipAction(clip).setLoop(LoopOnce, 1).play();
    action.clampWhenFinished = true;
    const steps = Math.ceil(clip.duration * 60);
    for (let t = 0; t <= steps; t++) {
      action.time = (clip.duration * t) / steps;
      mixer.update(0);
      mesh.morphTargetInfluences.fill(0);
      const pose = Math.floor((t * 9) / (steps + 1));
      if (pose < 8) mesh.morphTargetInfluences[pose] = 1;
      scene.updateMatrixWorld(true);
      head.getWorldQuaternion(q).slerp(neck.getWorldQuaternion(r), 0.36).invert();
      for (const i of used) mesh.getVertexPosition(i, pts[i]).applyMatrix4(mesh.matrixWorld);
      for (const { i, j, k, normal, area } of triangles) {
        const n = cross(i, j, k, v).applyQuaternion(q);
        const current = n.length();
        minRatio = Math.min(minRatio, current / area);
        alignment = Math.min(alignment, n.dot(normal) / (area * current));
      }
      count++;
    }
    action.stop();
  }
  mesh.morphTargetInfluences.fill(0);
  assert(
    triangles.length > 10000 && minRatio > 0.1 && alignment > 0,
    label + ' neck compression or fold ' + minRatio + ' ' + alignment,
  );
  console.log(
    label,
    count,
    'poses, neck area retained',
    minRatio.toFixed(3),
    'min normal alignment',
    alignment.toFixed(3),
  );
}
// Inspect the fitted thigh, shin and actual skinned soles, including
// interpolated frames between keys. Only the standing portions are straight.
function checkStanding(scene, mesh, clips, prefix, label) {
  const mixer = new AnimationMixer(scene),
    attrs = mesh.geometry.attributes;
  const boots = mesh.userData.parts.indexOf('Boots');
  const legs = ['L', 'R'].map((s, index) => {
    const samples = [];
    for (let i = 0; i < attrs.position.count; i++) {
      if (
        attrs._inkpart.getX(i) === boots &&
        attrs.position.getY(i) < 0.09 &&
        attrs.position.getX(i) < 0 === Boolean(index)
      )
        samples.push(i);
    }
    assert(samples.length);
    return {
      samples,
      hip: scene.getObjectByName('UpperLeg_' + s),
      knee: scene.getObjectByName('LowerLeg_' + s),
      end: scene.getObjectByName('LowerLeg_' + s + '_end'),
      foot: scene.getObjectByName('Foot_' + s),
      shoulder: scene.getObjectByName('UpperArm_' + s),
      elbow: scene.getObjectByName('LowerArm_' + s),
      wrist: scene.getObjectByName('Fist_' + s),
    };
  });
  const v = new Vector3();
  let bend = 0,
    gap = 0,
    drift = 0,
    contact = 0;
  for (const key of ['Idle', 'Stand_Up', 'Sit_Down']) {
    const clip = clips.find((c) => c.name === prefix + key);
    const action = mixer.clipAction(clip).setLoop(LoopOnce, 1).play();
    action.clampWhenFinished = true;
    const steps = Math.ceil(clip.duration * 120);
    for (let i = 0; i <= steps; i++) {
      if ((key === 'Stand_Up' && i < steps * 0.84) || (key === 'Sit_Down' && i > steps * 0.05)) continue;
      action.time = (clip.duration * i) / steps;
      mixer.update(0);
      scene.updateMatrixWorld(true);
      for (const leg of legs) {
        const { hip, knee, end, foot, samples } = leg;
        const pos = (o) => o.getWorldPosition(new Vector3());
        const h = pos(hip),
          k = pos(knee),
          e = pos(end),
          f = pos(foot);
        if (key === 'Idle') {
          // Measure the baked silhouette after garment avoidance. The source
          // arm angles alone won't catch a wrist pushed away by the hem.
          const upper = pos(leg.elbow).sub(pos(leg.shoulder));
          const lower = pos(leg.wrist).sub(pos(leg.elbow));
          const palm = v.set(0, 1, 0).transformDirection(leg.wrist.matrixWorld);
          const spread = Math.atan2(Math.abs(upper.x), -upper.y) * 180 / Math.PI;
          const flex = upper.angleTo(lower) * 180 / Math.PI;
          assert(spread < 19, label + ' idle elbow flares outward');
          assert(flex > 10 && flex < 28, label + ' idle elbow is too straight or bent');
          assert(lower.angleTo(palm) < Math.PI / 12, label + ' idle wrist bends too far');
        }
        bend = Math.max(bend, (k.clone().sub(h).angleTo(e.clone().sub(k)) * 180) / Math.PI);
        gap = Math.max(gap, e.distanceTo(f));
        leg.anchor ??= f;
        drift = Math.max(drift, leg.anchor.distanceTo(f));
        let low = Infinity;
        for (const j of samples)
          low = Math.min(low, mesh.getVertexPosition(j, v).applyMatrix4(mesh.matrixWorld).y);
        contact = Math.max(contact, Math.abs(low));
      }
    }
    action.stop();
  }
  console.log(
    label,
    'standing max bend (deg), ankle gap, foot drift, ground gap',
    ...[bend, gap, drift, contact].map((n) => n.toFixed(6)),
  );
  assert(bend < 0.01 && gap < 0.0001 && drift < 0.0001 && contact < 0.0001, label + ' invalid standing pose');
}
// A loop shorter than three rendered frames can chatter even when its
// first and last keys match. Check every key, including both transitions.
function verifyJump(animations, prefix, label) {
  const tracks = (suffix) => {
    const name = prefix + 'Jump_' + suffix;
    const clip = animations.find((c) => c.name === name);
    assert(clip, label + ' missing ' + name);
    return new Map(clip.tracks.map((track) => [track.name, track]));
  };
  const start = tracks('Start'),
    loop = tracks('Loop'),
    end = tracks('End');
  assert.equal([...loop.keys()].filter((k) => /Finger[123]_[LR]\.quaternion$/.test(k)).length, 30);
  for (const [key, track] of loop) {
    const before = start.get(key),
      after = end.get(key);
    const width = track.getValueSize();
    const context = label + ' jump apex ' + key;
    assert(before && after, context + ' missing adjacent track');
    const held = track.values.slice(0, width);
    const matches = (values) => values.every((v, i) => Math.abs(v - held[i % width]) < 1e-5);
    assert(matches(before.values.slice(-width)), context + ' discontinuous takeoff');
    assert(matches(track.values), context + ' unstable hold');
    assert(matches(after.values.slice(0, width)), context + ' discontinuous landing');
  }
}

async function verify(bytes, kind, label, redressed = false) {
  const header = new DataView(bytes);
  const len = header.getUint32(12, true);
  const spec = JSON.parse(new TextDecoder().decode(new Uint8Array(bytes, 20, len)));
  assert.equal(header.getUint32(8, true), bytes.byteLength);
  assert.equal(spec.images.length, spec.skins.length * 5);
  for (const a of spec.accessors)
    assert(Number.isInteger(a.count) && a.count > 0, label + ' invalid element count');
  for (const clip of spec.animations)
    for (const { input, output, interpolation } of clip.samplers)
      assert.equal(
        spec.accessors[input].count * (interpolation === 'CUBICSPLINE' ? 3 : 1),
        spec.accessors[output].count,
        clip.name,
      );
  const names = new Set();
  for (const node of spec.nodes.filter((n) => n.skin !== undefined)) {
    const prim = spec.meshes[node.mesh].primitives[0],
      mat = spec.materials[prim.material];
    const mappings = prim.extensions.KHR_materials_variants.mappings;
    assert.deepEqual(
      mappings.map((m) => m.variants),
      [[0], [1]],
    );
    const [dry, wet] = mappings.map((m) => spec.materials[m.material]);
    assert(mat === dry || mat === wet);
    if (!redressed) assert.equal(mat, dry);
    assert.equal(dry.name, node.name + '-Gouache');
    assert.equal(wet.name, node.name + '-Rain');
    assert.deepEqual(dry.emissiveTexture, wet.emissiveTexture);
    const pbr = dry.pbrMetallicRoughness,
      rain = wet.pbrMetallicRoughness;
    let size;
    for (const [channel, ref] of [
      ['Pigments', pbr.baseColorTexture],
      ['Finish', pbr.metallicRoughnessTexture],
      ['Luminescence', mat.emissiveTexture],
      ['RainPigments', rain.baseColorTexture],
      ['RainFinish', rain.metallicRoughnessTexture],
    ]) {
      const image = spec.images[spec.textures[ref.index].source],
        view = spec.bufferViews[image.bufferView];
      assert.equal(image.name, node.name + '-' + channel);
      assert(!names.has(image.name));
      names.add(image.name);
      const png = new DataView(bytes, 28 + len + view.byteOffset, view.byteLength);
      assert.equal(png.getUint32(0), 0x89504e47);
      const dims = [png.getUint32(16), png.getUint32(20)];
      if (channel === 'Pigments') size = dims;
      else if (channel === 'RainPigments') assert.deepEqual(dims, size);
      else
        assert.deepEqual(
          dims.map((n) => n * 4),
          size,
        );
    }
  }
  const { scene, animations } = await loader.parseAsync(bytes, '');
  if (kind !== 'Ink' && !redressed) verifyJump(animations, kind ? 'Human_' : '', label);
  const skinned = [];
  scene.traverse((o) => {
    if (!o.isSkinnedMesh) return;
    skinned.push(o);
    const g = o.geometry,
      a = g.attributes;
    assert.ok(o.userData.parts.length > 8);
    assert.deepEqual(Object.keys(o.morphTargetDictionary), Object.keys(expressions).slice(2));
    assert(g.morphTargetsRelative);
    for (const f of g.morphAttributes.position) {
      assert.equal(f.count, a.position.count);
      assert(f.array.every(Number.isFinite) && f.array.some((v) => Math.abs(v) > 0.003));
    }
    if (label.endsWith(' soaked')) assert.equal(o.morphTargetInfluences[o.morphTargetDictionary.Joy], 1);
    for (const name of [
      'position',
      'normal',
      'color',
      'skinIndex',
      'skinWeight',
      'uv',
      '_inkcolor',
      '_inkdye',
      '_inkpart',
      '_inkweather',
    ])
      assert.ok(a[name].array.every(Number.isFinite), label + ' ' + name);
    assert(a._inkweather.normalized && a._inkweather.itemSize === 4);
    const attached = new Set(a.skinIndex.array);
    const wind = o.skeleton.bones.filter((n) => n.userData.inkSpring);
    if (o.userData.parts.includes('HairBase')) {
      if (!redressed) {
        verifyJaw(o, label);
        // Measure at the chin, anterior to the submental hollow. The face
        // part now continues right down to the top of the neck.
        const part = (key) => o.userData.parts.indexOf(key);
        const face = part('Face'),
          boot = part('Boots');
        let crown = -Infinity,
          chin = Infinity,
          sole = Infinity;
        for (let i = 0; i < a.position.count; i++) {
          const region = a._inkpart.getX(i);
          const y = a.position.getY(i);
          if (region === boot) sole = Math.min(y, sole);
          if (region === face) {
            crown = Math.max(y, crown);
            if (a.position.getZ(i) > 0.13 && Math.abs(a.position.getX(i)) < 0.008) chin = Math.min(y, chin);
          }
        }
        const heads = (crown - sole) / (crown - chin);
        const target = label.startsWith('Yanzhou') ? 7.5 : 7.25;
        assert(Math.abs(heads - target) < 0.02, label + ' head count ' + heads);
        for (const key of ['Overpanel', 'Sash', 'Epaulet']) {
          assert(part(key) >= 0 && a._inkpart.array.includes(part(key)), label + ' missing ' + key);
        }
      }
      assert(wind.length >= 14);
      for (const n of wind) {
        // A shared root such as Skirt can move four weighted child panels.
        let drivesMesh = false;
        n.traverse((child) => {
          if (attached.has(o.skeleton.bones.indexOf(child))) drivesMesh = true;
        });
        assert(drivesMesh, 'Unused wind controller ' + n.name);
        for (const clip of animations.filter((c) => !/^Ink_|^To/.test(c.name))) {
          const track = clip.tracks.find((t) => t.name === n.name + '.quaternion');
          assert.ok(track, clip.name + ' missing ' + n.name);
          // The two half jumps meet at the apex, not their own starts.
          if (!/Jump_(Start|End)$/.test(clip.name))
            assert.deepEqual(track.values.slice(0, 4), track.values.slice(-4));
        }
      }
    }
    for (let j = 0; j < a.position.count; j++) {
      assert(
        Math.abs(new Vector3().fromBufferAttribute(a.normal, j).length() - 1) < 0.00001,
        label + ' bad normal ' + j,
      );
      assert.equal(a.color.getW(j), 1);
      let total = 0;
      for (let k = 0; k < 4; k++) {
        total += a.skinWeight.getComponent(j, k);
        assert(a.skinIndex.getComponent(j, k) < o.skeleton.bones.length);
      }
      assert(Math.abs(total - 1) < 1e-5);
      assert.ok(o.userData.parts[a._inkpart.getX(j)]);
    }
    const indices = g.index.array;
    assert.ok(indices.every((i) => i < a.position.count));
    if (!redressed) assert.equal(new Set(indices).size, a.position.count);
    for (let j = 0; j < indices.length; j += 3)
      for (let k = 1; k <= 2; k++) assert.equal(a._inkpart.getX(indices[j]), a._inkpart.getX(indices[j + k]));
  });
  if (!redressed && kind !== 'Ink')
    checkStanding(
      scene,
      skinned.find((m) => m.userData.parts.includes('Boots')),
      animations,
      kind ? 'Human_' : '',
      label,
    );
  if (!kind) verifyFlex(scene, skinned[0], animations, label);
  if (kind === 'Ink') verifyPaws(scene, skinned[0], animations, label);
  const pair = kind === 'Shift';
  assert.equal(skinned.length, pair ? 2 : 1);
  assert.equal(new Set(animations.map((a) => a.name)).size, pair ? 38 : kind === 'Ink' ? 11 : 25);
  const mixer = new AnimationMixer(scene);
  for (const clip of animations) {
    assert(clip.validate(), clip.name);
    const action = mixer.clipAction(clip).setLoop(LoopOnce, 1);
    action.clampWhenFinished = true;
    action.reset().play();
    for (const t of [0, 0.23, 0.5, 0.76, 1]) {
      action.time = t * clip.duration;
      mixer.update(0);
      scene.updateMatrixWorld(true);
      const box = new Box3(),
        v = new Vector3();
      for (const m of skinned) {
        const b = new Box3();
        for (let i = 0; i < m.geometry.attributes.position.count; i += 13)
          b.expandByPoint(m.getVertexPosition(i, v).applyMatrix4(m.matrixWorld));
        box.union(b);
        if (pair && (t === 0 || t === 1)) {
          const beast =
            clip.name === 'ToInk'
              ? t === 1
              : clip.name === 'ToHuman'
                ? t === 0
                : clip.name.startsWith('Ink_');
          assert.equal(b.max.y - b.min.y > 0.1, m === skinned[+beast], clip.name + ' ' + m.name);
        }
      }
      assert(Number.isFinite(box.max.y) && box.getSize(v).length() < 10, clip.name);
    }
    action.stop();
  }
  scene.updateMatrixWorld(true);
  console.log(
    label,
    animations.length,
    'clips; height at rest',
    new Box3().setFromObject(scene, true).getSize(new Vector3()).y.toFixed(3),
  );
  if (pair && !redressed) {
    exercise(scene, animations, label);
    const items = skinned.map(style);
    for (const item of items) {
      const { atlas } = item.mesh.userData;
      const attrs = item.mesh.geometry.attributes;
      const where = (i) =>
        atlas.find(
          (t) =>
            attrs.uv.getX(i) >= t.x &&
            attrs.uv.getX(i) < t.x + t.w &&
            attrs.uv.getY(i) >= t.y &&
            attrs.uv.getY(i) < t.y + t.h,
        );
      const initial = Array.from({ length: attrs.uv.count }, (_, i) => where(i));
      for (let k = 0; k < 5; k++) {
        item.apply({
          choice: Object.fromEntries(Object.keys(item.schemes).map((n) => [n, k])),
          hide: new Set(),
        });
        for (let i = 0; i < initial.length; i++) {
          const tile = initial[i],
            zone = zones[attrs._inkdye.getX(i)];
          const dst = zone ? atlas[tile.options[k]] : tile;
          assert.equal(dst.kind, tile.kind);
          assert.equal(dst.w, tile.w);
          assert.equal(dst.h, tile.h);
          assert.equal(where(i), dst);
          if (zone) assert(item.schemes[zone][k].includes(dst.key));
        }
      }
      item.apply({ choice: {}, hide: new Set() });
      assert.deepEqual(attrs.uv.array, item.original.uv);
      assert.deepEqual(attrs._inkcolor.array, item.original.pigment);
      const choice = Object.fromEntries(Object.keys(item.schemes).map((k) => [k, 3]));
      item.apply({ choice, hide: new Set(['HairUp', 'Seal', 'Embroidery']) });
      const a = item.mesh.geometry.attributes;
      assert(a.uv.array.every((n) => n >= 0 && n <= 1));
      assert(item.mesh.geometry.drawRange.count < item.original.index.length);
    }
    await verify(dressedFile(bytes, items), kind, label + ' reloaded', true);
    const wet = dressedFile(bytes, items, true, 'Joy');
    const wetSpec = JSON.parse(
      new TextDecoder().decode(new Uint8Array(wet, 20, new DataView(wet).getUint32(12, true))),
    );
    for (const node of wetSpec.nodes.filter((n) => n.skin !== undefined))
      assert(wetSpec.materials[wetSpec.meshes[node.mesh].primitives[0].material].name.endsWith('-Rain'));
    await verify(wet, kind, label + ' soaked', true);
  }
}
for (const who of ['Yanzhou', 'Zhutang'])
  for (const kind of ['', 'Ink', 'Shift']) {
    const name = who + (kind ? '-' + kind : '') + '.glb';
    await verify(buf(new URL(name, base)), kind, name);
  }
for (const file of process.argv.slice(2)) await verify(buf(file), 'Shift', file, true);
