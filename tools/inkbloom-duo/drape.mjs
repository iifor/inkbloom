import { Vector3, Quaternion, Object3D, MathUtils, Euler } from 'three';

const { smoothstep: smooth, clamp } = MathUtils;
const limb = (side) => (side === 1 ? '_L' : '_R');
const up = new Vector3(0, 1, 0);

// The hem needs to bridge two independently turning thighs. Drive the four
// quadrants by swing without twist. The hem, lining and embroidery share
// weights in fitted space, including duplicate vertices on colour seams.
export function rigGarments(g, hip, f) {
  const newNodes = [];
  function add(name, parent, at, child) {
    newNodes.push({ name, parent, at, drape: true });
    g.names.push(name);
    if (child) g.controls.find((c) => c.name === child).parent = name;
  }
  for (const s of [-1, 1]) {
    const lr = limb(s);
    if (!f) add('Biceps' + lr, 'UpperArm' + lr, [0.688 * s, hip + 0.938, -0.035]);
    add('Apron' + lr, 'Wind_Skirt0', [0.166 * s, hip - 0.026, -0.034]);
    add('Vent' + lr, 'Wind_Skirt0', [0.166 * s, hip - 0.035, -0.034]);
    add('Train' + lr, 'Hips', [0.238 * s, hip + 0.047, -0.15], 'Wind_Panel' + lr + '0');
    if (f)
      add(
        'Comb' + lr,
        'Head',
        g.controls.find((c) => c.name === 'Wind_Lock' + lr + '0').at,
        'Wind_Lock' + lr + '0',
      );
  }
  const pendant = limb(f ? -1 : 1);
  const root = g.controls.find((c) => c.name === 'Wind_Charm' + pendant + '0');
  root.parent = 'Apron' + pendant;
  if (f) add('Vials', 'Hips', [-0.119, hip + 0.186, 0.194]);
  // Controls must be in parent-first order. Re-index the original skin once.
  const start = g.names.length - g.controls.length - newNodes.length;
  const first = g.controls.filter((c) => !c.spring || c.spring.role === 'Skirt');
  g.controls = [...first, ...newNodes, ...g.controls.filter((c) => !first.includes(c))];
  const names = [...g.names.slice(0, start), ...g.controls.map((c) => c.name)];
  const map = g.names.map((k) => names.indexOf(k));
  g.bones = g.bones.map((j) => map[j]);
  g.names = names;
  for (let i = 0; i < g.p.length; i++) {
    const tag = g.parts[g.regions[i]];
    const p = g.p[i],
      { x, y, z } = p;
    if (g.finish[i] === 'muscle' && Math.abs(x) < 0.813) {
      const lr = limb(Math.sign(x));
      const u = (Math.abs(x) - 0.688) / 0.134;
      const w =
        Math.exp(-u * u) *
        smooth(z, -0.051, 0.071) *
        smooth(Math.abs(x), 0.54, 0.622) *
        smooth(0.813 - Math.abs(x), 0, 0.058);
      if (w > 1e-8)
        set(i, [
          ['UpperArm' + lr, 1 - w],
          ['Biceps' + lr, w],
        ]);
    }
    if (tag === 'Belt' && y < hip + 0.152 && z > 0.078) {
      // The cord, stone and loose ends move from the same attachment point.
      const w = smooth(hip + 0.145 - y, 0, 0.165);
      p.z += 0.092 * w;
      p.x += Math.sign(x) * 0.013 * w;
      set(i, [
        ['Hips', 1 - w],
        ['Wind_Charm' + pendant + '0', w],
      ]);
    }
    if (tag === 'Pigments') {
      // A compact carrier pivots as one rigid unit at its leather loop.
      const w = smooth(hip + 0.206 - y, 0, 0.064);
      p.z += 0.043 * w;
      set(i, [
        ['Vials', w],
        ['Hips', 1 - w],
      ]);
    }
    if (tag === 'Coattails') {
      const w = smooth(hip + 0.16 - y, 0, 0.48);
      const seam = smooth(hip + 0.184 - y, 0, 0.201);
      p.x += Math.sign(x) * ((0.053 + 0.026 * w) * seam - 0.025 * (1 - seam));
      p.z -= (0.078 + 0.028 * w) * seam;
      // Free the train from twisting with the thigh.
      const lr = limb(Math.sign(x));
      const tip = smooth(hip - y, 0.24, 0.878);
      set(i, [
        ['Hips', 1 - w],
        ['Wind_Panel' + lr + '0', w * (1 - tip)],
        ['Wind_Panel' + lr + '1', w * tip],
      ]);
    }
    if (!['Hem', 'Overpanel', 'Embroidery'].includes(tag)) continue;
    const d = hip - y;
    const left = smooth(x, -0.102, 0.102),
      front = smooth(z, -0.115, 0.076);
    const drop = smooth(d, -0.14, 0.28);
    const flare = smooth(d, -0.2, 0.193);
    p.z += Math.sign(z + 0.016) * (0.018 + 0.038 * flare);
    p.x *= 1 + 0.066 * flare;
    const lanes = [];
    for (const s of [-1, 1]) {
      const w = drop * (s === 1 ? left : 1 - left);
      lanes.push(['Apron' + limb(s), w * front], ['Vent' + limb(s), w * (1 - front)]);
    }
    set(i, [['Hips', 1 - drop], ...lanes]);
  }
  function set(i, weights) {
    const items = weights.filter(([, v]) => v > 1e-8);
    if (items.length > 4) throw Error('Drape weights');
    for (let k = 0; k < 4; k++) {
      g.bones[i * 4 + k] = items[k] ? names.indexOf(items[k][0]) : 0;
      g.weights[i * 4 + k] = items[k]?.[1] ?? 0;
    }
  }
}

// Evaluate the fitted pose before compressing any animation channels. Bake
// the correction as ordinary local rotations, so it survives GLB and Blender.
// In front crawl the recovering wrist moves behind the head every stroke.
// Let the current trail both locks aft. The downstream Wind_Lock joints
// still supply the gradual lag and ripple, without a wrist-driven impulse.
export const swimComb = (side) => [0.74, 0, side * 0.055];

export function drapePose(nodes, tracks, phases, f, attachFeet, clip) {
  const obj = nodes.map((n) => {
    const b = new Object3D();
    if (n.translation) b.position.fromArray(n.translation);
    if (n.rotation) b.quaternion.fromArray(n.rotation);
    if (n.scale) b.scale.fromArray(n.scale);
    return b;
  });
  const B = {};
  nodes.forEach((n, i) => {
    B[n.name] = obj[i];
    for (const j of n.children ?? []) obj[i].add(obj[j]);
  });
  const world = (b) => b.getWorldPosition(new Vector3());
  const rot = (b) => b.getWorldQuaternion(new Quaternion());
  B.Hips.updateWorldMatrix(true, false);
  const bind = B.Hips.matrixWorld.clone();
  const head0 = rot(B.Head),
    torso0 = rot(B.Torso);
  const channels = tracks.map((t) => ({
    t,
    prop: obj[t.node][{ translation: 'position', rotation: 'quaternion', scale: 'scale' }[t.path]],
    write:
      (t.path === 'rotation' && /^UpperArm_[LR]$/.test(nodes[t.node].name)) ||
      (attachFeet && t.path === 'translation' && /^Foot_[LR]$/.test(nodes[t.node].name))
        ? []
        : null,
  }));
  const curves = {};
  function record(key, x, y, z) {
    (curves[key] ??= []).push(...new Quaternion().setFromEuler(new Euler(x, y, z, 'ZXY')).toArray());
  }
  for (let j = 0; j < phases.length; j++) {
    for (const { prop, t } of channels)
      prop.fromArray(t.values, t.same ? 0 : j * (t.path === 'rotation' ? 4 : 3));
    // Legacy gestures and the roll store detached IK targets. Reattach
    // each boot to the actual rotated shin in the fitted skeleton.
    if (attachFeet)
      for (const lr of ['_L', '_R']) {
        const foot = B['Foot' + lr];
        foot.position.copy(foot.parent.worldToLocal(world(B['LowerLeg' + lr + '_end'])));
      }
    B.Hips.updateWorldMatrix(true, false);
    const hips = bind.clone().multiply(B.Hips.matrixWorld.clone().invert());
    const pos = (k) => world(B[k]).applyMatrix4(hips);
    const tilt = rot(B.Torso)
      .multiply(torso0.clone().invert())
      .invert()
      .multiply(rot(B.Head))
      .multiply(head0.clone().invert());
    const down = up.clone().applyQuaternion(tilt);
    const legs = [-1, 1].map((s) => {
      const lr = limb(s),
        base = pos('UpperLeg' + lr),
        knee = pos('LowerLeg' + lr),
        ankle = pos('Foot' + lr);
      const pitch = Math.atan2(knee.z - base.z, base.y - knee.y);
      const lift = clamp(pitch - 0.16, 0, 1.74);
      const back = clamp(Math.atan2(-knee.z - 0.006, base.y - knee.y), 0, 1.62);
      const heel = clamp(Math.atan2(-ankle.z - 0.137, base.y - ankle.y), 0, 1.67);
      return { s, lr, lift, back, heel, spread: clamp(s * (knee.x - base.x), 0, 0.5) };
    });
    if (f) record('Vials', -0.91 * Math.max(legs[0].lift, legs[1].lift * 0.78), 0, 0);
    for (const { s, lr, lift, back, heel, spread } of legs) {
      const other = legs[s < 0 ? 1 : 0];
      const flare = Math.max(back * 0.87, heel * 0.53 - 0.153, 0);
      const train = Math.max(heel - 0.167, back * 0.74, 0);
      // Tuck the front panels around each advancing thigh and let the long
      // tails trail behind the palms. Keep the belt and its cord together.
      const walking = clip === 'Walk';
      const relaxed = clip === 'Idle' || clip === 'Hover';
      // In a hover the long front panel swings closer to the glove.
      const clearance = relaxed ? (clip === 'Hover' && !f ? 0.495 : 0.471) : f ? 0.529 : 0.534;
      const gather = walking ? (f ? 0.201 : 0.143) : relaxed ? 0.054 : 0;
      const fold = walking ? (f ? 0.187 : 0.149) : relaxed ? 0.065 : 0;
      record(
        'Apron' + lr,
        -(0.94 * lift + 0.105 * Math.max(0, other.lift - lift) + (walking && !f ? 0.038 : 0)),
        -s * fold,
        s * (0.023 + spread * 1.25 - gather),
      );
      record('Vent' + lr, flare, 0, s * (0.03 + spread * 1.21 + 0.155 * heel - gather));
      record(
        'Train' + lr,
        train * 0.89 + (walking ? 0.165 : 0),
        s * (walking ? 0.396 : 0),
        s * (0.021 + 0.22 * train + spread * 0.64),
      );
      if (f && clip === 'Swim') {
        record('Comb' + lr, ...swimComb(s));
      } else if (f && clip === 'Walk') {
        // At walking speed the wrists are below the locks. Let the roots
        // follow head tilt and keep the existing wind animation at the tips.
        const sway = Math.sin(2 * Math.PI * phases[j] - 0.64);
        record('Comb' + lr, 0.194 - down.z * 0.61, 0, s * 0.079 + down.x * 0.63 + 0.034 * sway);
      } else if (f) {
        const wrist = pos('Fist' + lr);
        const behind = smooth(-wrist.z, 0.12, 0.536);
        const sweep = smooth(wrist.y, 2.12, 2.61) * behind;
        const bow = smooth(pos('Head').z, 0.176, 0.477);
        record(
          'Comb' + lr,
          clamp(0.175 - down.z * 0.94 + behind * 0.365 + sweep * 0.779 + bow * 0.19, 0.118, 1.62),
          0,
          s * 0.079 + clamp(down.x, -0.47, 0.47) * 0.63,
        );
      }
      // Swing the whole arm from the shoulder, keeping the elbow, wrist and
      // finger lengths. Only move a hand travelling close to the hip.
      const sh = B['UpperArm' + lr],
        hand = B['Fist' + lr];
      const wrist = pos('Fist' + lr);
      if (!f) {
        const elbow = pos('LowerArm' + lr);
        const flex = elbow
          .clone()
          .sub(pos('UpperArm' + lr))
          .angleTo(wrist.clone().sub(elbow));
        const force = smooth(flex, 0.115, 1.93);
        (curves['Biceps' + lr] ??= []).push(1 - 0.049 * force, 1 + 0.079 * force, 1 + 0.169 * force);
      }
      // The walk and sprint already have continuous clearance arcs. A second,
      // per-frame push would kick the wrist out as it crosses the belt.
      if (clip === 'Walk' || clip === 'Sprint') continue;
      const tip = world(hand)
        .addScaledVector(up.clone().applyQuaternion(rot(hand)), 0.194)
        .applyMatrix4(hips);
      let margin = 0;
      for (const p of [wrist, tip]) {
        const dx = s * p.x,
          r =
            // The standing panels hang close to the hips. Leave a narrower
            // corridor for the relaxed hands than for a moving forearm.
            clearance +
            0.066 * smooth(2.06 - p.y, 0, 0.5) +
            0.075 * smooth(p.z, 0.06, 0.224) +
            0.64 * spread;
        const side = smooth(dx, 0.064, 0.283);
        const belt = 1 - smooth(p.y, f ? 2.025 : 2.138, f ? 2.457 : 2.56);
        const taper = 1 - smooth(Math.abs(p.z - 0.017), 0.284, 0.648);
        const tail = smooth(-p.z, 0.052, 0.302) * (1 - smooth(-p.z, 0.607, 0.946));
        margin = Math.max(margin, (0.675 - dx) * tail * side * belt);
        margin = Math.max(margin, (r - dx) * side * belt * taper);
      }
      // The right hand crosses the raised edge of the map panel on
      // recovery. Sweep forward through that part of the reach, preserving
      // the elbow angle and both end poses even between sampled keys.
      const t = phases[j];
      const reach =
        !f && s < 0 && clip === 'Pickup' ? 0.052 * smooth(t, 0.737, 0.858) * (1 - smooth(t, 0.881, 1)) : 0;
      if (margin > 0 || reach > 0) {
        const shoulder = world(sh),
          arm = world(hand).sub(shoulder);
        const frame = hips.clone().invert();
        const out = new Vector3(s, 0, 0).transformDirection(frame);
        const dst = arm.clone().addScaledVector(out, Math.min(0.412, margin * 1.12));
        if (reach) dst.addScaledVector(new Vector3(0, 0, 1).transformDirection(frame), reach);
        dst.normalize();
        const parent = rot(sh.parent);
        const q = new Quaternion().setFromUnitVectors(arm.normalize(), dst);
        sh.quaternion.premultiply(parent.clone().invert().multiply(q).multiply(parent)).normalize();
      }
    }
    for (const { prop, write } of channels) if (write) write.push(...prop.toArray());
  }
  for (const { t, write } of channels)
    if (write) {
      t.values = write;
      t.same = false;
    }
  return curves;
}
