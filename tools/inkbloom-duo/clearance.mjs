import { readFileSync } from 'node:fs';
import { createDynamics } from './motion.mjs';
import { AnimationMixer, LoopOnce, Vector3, Texture, Matrix4 } from 'three';
import { GLTFLoader } from 'three/examples/jsm/loaders/GLTFLoader.js';
const loader = new GLTFLoader().register(() => ({ name: 'test', loadTexture: async () => new Texture() }));
// Offline contact regression test. Refit the triangle trees at each
// sampled pose. Detect edge/triangle crossings; this does not measure
// coplanar overlap or containment. Only disjoint garment groups are tested.
// With --wind also exercise the preview's spring overrides under changing wind.
const weather = process.argv.includes('--wind');
const direction = process.argv.includes('--reverse') ? -1 : 1;
const samples = Number(process.argv.find((a) => /^\d+$/.test(a)) ?? 0);
const root = new URL('../../art/models/inkbloom/', import.meta.url);
let failed = false;
for (const model of ['Yanzhou', 'Zhutang']) {
  const bytes = readFileSync(new URL(model + '.glb', root));
  const { scene, animations } = await loader.parseAsync(
    bytes.buffer.slice(bytes.byteOffset, bytes.byteLength + bytes.byteOffset),
    '',
  );
  const o = scene.getObjectByName(model),
    m = new AnimationMixer(scene),
    g = o.geometry,
    idx = g.index.array,
    a = g.attributes,
    parts = o.userData.parts;
  const P = Array.from({ length: a.position.count }, (_, i) =>
    new Vector3().fromBufferAttribute(a.position, i),
  );
  const rest = P.map((v) => v.clone()),
    bones = o.skeleton.bones.map(() => new Matrix4()),
    tmp = new Vector3();
  const used = new Set(),
    groups = {};
  function make(tris) {
    const ids = [...new Set(tris.flat())];
    let min = [99, 99, 99],
      max = [-99, -99, -99];
    const node = { a: null, b: null, tris, ids, min, max };
    if (tris.length > 6) {
      const axis = ['x', 'y', 'z']
        .map((k) => ({ k, s: Math.max(...ids.map((i) => P[i][k])) - Math.min(...ids.map((i) => P[i][k])) }))
        .sort((a, b) => b.s - a.s)[0].k;
      const sum = (t) => P[t[0]][axis] + P[t[1]][axis] + P[t[2]][axis];
      tris.sort((a, b) => sum(a) - sum(b));
      const mid = tris.length >> 1;
      node.a = make(tris.slice(0, mid));
      node.b = make(tris.slice(mid));
    }
    return node;
  }
  function update(n) {
    const { min, max, a, b, ids } = n;
    if (a) {
      update(a);
      update(b);
      for (let i = 0; i < 3; i++) {
        min[i] = Math.min(a.min[i], b.min[i]);
        max[i] = Math.max(a.max[i], b.max[i]);
      }
    } else {
      min.fill(99);
      max.fill(-99);
      for (const i of ids) {
        const { x, y, z } = P[i];
        if (x < min[0]) min[0] = x;
        if (y < min[1]) min[1] = y;
        if (z < min[2]) min[2] = z;
        if (x > max[0]) max[0] = x;
        if (y > max[1]) max[1] = y;
        if (z > max[2]) max[2] = z;
      }
    }
  }
  const D = new Vector3(),
    E = new Vector3(),
    F = new Vector3(),
    V = new Vector3(),
    C = new Vector3(),
    S = new Vector3();
  function hit(p, q, a, b, c) {
    D.subVectors(q, p);
    E.subVectors(b, a);
    F.subVectors(c, a);
    C.crossVectors(D, F);
    let det = E.dot(C);
    if (Math.abs(det) < 1e-14) return false;
    V.subVectors(p, a);
    const u = V.dot(C) / det;
    if (u < 0 || u > 1) return false;
    S.crossVectors(V, E);
    const v = D.dot(S) / det;
    if (v < 0 || v + u > 1) return false;
    const t = F.dot(S) / det;
    return t > 1e-6 && t < 0.999999;
  }
  function cross([i, j, k], [l, r, s]) {
    const a = P[i],
      b = P[j],
      c = P[k],
      x = P[l],
      y = P[r],
      z = P[s];
    return (
      hit(a, b, x, y, z) ||
      hit(b, c, x, y, z) ||
      hit(c, a, x, y, z) ||
      hit(x, y, a, b, c) ||
      hit(y, z, a, b, c) ||
      hit(z, x, a, b, c)
    );
  }
  const hits = new Set();
  function test(a, b) {
    for (let i = 0; i < 3; i++) if (a.max[i] < b.min[i] || b.max[i] < a.min[i]) return;
    if (a.a && (!b.a || a.tris.length > b.tris.length)) {
      test(a.a, b);
      test(a.b, b);
    } else if (b.a) {
      test(a, b.a);
      test(a, b.b);
    } else for (const t of a.tris) if (!hits.has(t) && b.tris.some((w) => cross(t, w))) hits.add(t);
  }
  const pairs = [
    ['Trousers', 'Hem'],
    ['Trousers', 'Overpanel'],
    ['Trousers', 'Coattails'],
    ['Boots', 'Coattails'],
    ['Locks', 'Sleeves'],
    ['Locks', 'Bracers'],
    ['Locks', 'Mantle'],
    ['Hands', 'Hem'],
    ['Hands', 'Overpanel'],
    ['Hands', 'Coat'],
    ['Hands', 'Trousers'],
    ['Hands', 'Mantle'],
    ['Hands', 'Face'],
    ['Hands', 'Pigments'],
    ['Hands', 'Belt'],
    ['Hands', 'Locks'],
    ['Bracers', 'Mantle'],
    ['Trousers', 'Pigments'],
    ['Trousers', 'Belt'],
    ['Hands', 'Coattails'],
    ['Hands', 'Scroll'],
    ['Bracers', 'Overpanel'],
    ['Bracers', 'Hem'],
    ['Locks', 'Coat'],
    ['Hands', 'Epaulet'],
    ['Arms', 'Hem'],
    ['Bracers', 'Belt'],
    ['Locks', 'Epaulet'],
    ['Hands', 'Sash'],
    ['Locks', 'Coattails'],
    ['Locks', 'Face'],
  ].filter((p) => p.every((q) => parts.includes(q)));

  for (const k of new Set(pairs.flat())) {
    const tris = [];
    for (let j = 0; j < idx.length; j += 3)
      if (parts[a._inkpart.getX(idx[j])] === k) {
        tris.push([idx[j], idx[j + 1], idx[j + 2]]);
        for (let i = 0; i < 3; i++) used.add(idx[j + i]);
      }
    groups[k] = make(tris);
  }
  let tested = 0,
    problems = 0;
  const counts = new Map();
  const faceIds = [...used]
    .filter((i) => parts[a._inkpart.getX(i)] === 'Face')
    .filter((i) => g.morphAttributes.position.some((k) => k.getX(i) || k.getY(i) || k.getZ(i)));
  const fx = weather ? createDynamics(scene, { seed: model === 'Yanzhou' ? 1 : 2 }) : null;

  const only = process.argv.find((x) => x.startsWith('--clip='))?.slice(7);
  const clips = only ? animations.filter((c) => c.name === only) : animations;
  for (const clip of clips) {
    fx?.restore();
    m.stopAllAction();
    const action = m.clipAction(clip).setLoop(LoopOnce, 1).play();
    action.clampWhenFinished = true;
    const count = samples || Math.ceil(clip.duration * 60);
    for (let j = 0; j <= count; j++) {
      const phase = j / count;
      fx?.restore();
      action.time = phase * clip.duration;
      m.update(0);
      fx?.update(clip.duration / count, {
        clip: clip.name,
        cycle: clip.duration,
        stepTime: phase * clip.duration,
        wind: direction * (phase < 0.5 ? -1.5 : 1.5),
        rain: phase > 0.45 ? 1 : 0,
      });
      scene.updateMatrixWorld(true);
      // The face has expression
      // keys, so refresh its rest-space positions when testing live weather.
      if (fx)
        for (const i of faceIds) {
          rest[i].fromBufferAttribute(a.position, i);
          o.morphTargetInfluences.forEach((w, k) => {
            if (w) rest[i].addScaledVector(tmp.fromBufferAttribute(g.morphAttributes.position[k], i), w);
          });
        }
      bones.forEach((b, i) =>
        b.multiplyMatrices(o.skeleton.bones[i].matrixWorld, o.skeleton.boneInverses[i]),
      );
      for (const i of used) {
        P[i].setScalar(0);
        for (let k = 0; k < 4; k++)
          if (a.skinWeight.array[i * 4 + k])
            P[i].addScaledVector(
              tmp.copy(rest[i]).applyMatrix4(bones[a.skinIndex.array[i * 4 + k]]),
              a.skinWeight.array[i * 4 + k],
            );
      }
      Object.values(groups).forEach(update);
      tested++;
      let flagged = false;
      if (/^(Roll|Sit_Down|Stand_Up)$/.test(clip.name) && groups.Coattails.min[1] < -0.005) {
        const key = clip.name + ' Coattails / floor';
        const item = counts.get(key) ?? { frames: 0, depth: 0 };
        item.frames++;
        item.depth = Math.max(item.depth, -groups.Coattails.min[1]);
        counts.set(key, item);
        flagged = true;
      }
      for (const [h, l] of pairs) {
        hits.clear();
        test(groups[h], groups[l]);
        if (hits.size) {
          const key = clip.name + ' ' + h + ' / ' + l;
          const item = counts.get(key) ?? { frames: 0, peak: 0 };
          item.frames++;
          if (item.peak < hits.size) {
            item.peak = hits.size;
            item.time = +(phase * clip.duration).toFixed(4);
          }
          counts.set(key, item);
          flagged = true;
        }
      }
      if (flagged) problems++;
    }
  }
  fx?.dispose();
  for (const [key, item] of counts) console.log(key, item);
  console.log(model, clips.length, 'clips', tested, 'poses', pairs.length, 'pairs', problems, 'flagged');
  if (!tested || !pairs.length || problems) failed = true;
}
if (failed) process.exitCode = 1;
