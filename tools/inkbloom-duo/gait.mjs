import { Vector3, Quaternion, Euler, Matrix4 } from 'three';
import { clamp, mix, sides, sin, cos, tau, PI } from './forms.mjs';
export const beats = {
  Idle: 3.6,
  Walk: 1.16,
  Run: 0.68,
  Jump: 1.12,
  Attack: 0.94,
  Hit: 0.55,
  Death: 1.52,
  TreadWater: 1.84,
  Swim: 1.26,
  Hover: 2.24,
  Flying: 1.44,
};
const smooth = (x) => clamp(x) ** 2 * (3 - 2 * clamp(x));
const pulse = (p, start, peak, end) =>
  smooth((p - start) / (peak - start)) * (1 - smooth((p - peak) / (end - peak)));
const minus = (v, b) => v.map((x, i) => x - b[i]);
const span = (v) => Math.hypot(...v);
const angle = (v) => Math.atan2(v[2], -v[1]);
const turn = (v, a) => [v[0], cos(a) * v[1] - sin(a) * v[2], sin(a) * v[1] + cos(a) * v[2]];
const quaternion = (x = 0, y = 0, z = 0) => new Quaternion().setFromEuler(new Euler(x, y, z)).toArray();
export function animalRig(f) {
  const nodes = [],
    names = [],
    inverse = [],
    rest = {},
    legs = [];
  function joint(name, base, pt) {
    const i = nodes.length;
    if (base) nodes[names.indexOf(base)].children.push(i);
    nodes.push({ name, translation: base ? minus(pt, rest[base]) : pt, children: [] });
    names.push(name);
    rest[name] = pt;
    inverse.push(...new Matrix4().makeTranslation(...pt.map((x) => -x)).elements);
    return name;
  }
  joint('Root', null, [0, 0, 0]);
  joint('Spine', 'Root', [0, 1.08, -0.54]);
  joint('Chest', 'Spine', [0, 1.14, 0.46]);
  joint('Neck', 'Chest', [0, 1.36, 0.65]);
  joint('Head', 'Neck', [0, 1.65, 0.9]);
  joint('Eyes', 'Head', [0, 1.71, 1.4]);
  for (const s of sides) {
    const side = s > 0 ? 'L' : 'R';
    joint('Ear' + side, 'Head', [s * 0.39, 1.99, 0.89]);
    for (const fore of [true, false]) {
      const x = (fore ? 0.286 : 0.272) * s,
        tag = (fore ? 'Fore' : 'Hind') + side;
      const a = joint(tag, fore ? 'Chest' : 'Spine', [x, 1.146, fore ? 0.546 : -0.631]);
      const b = joint(tag + 'Knee', a, [x, fore ? 0.653 : 0.714, fore ? 0.337 : -0.362]);
      const c = joint(tag + 'Hock', b, [x, fore ? 0.344 : 0.421, fore ? 0.549 : -0.755]);
      const d = joint(tag + 'Paw', c, [x, 0.145, fore ? 0.597 : -0.709]);
      legs.push({ a, b, c, d, x, s, fore });
    }
  }
  const tail = [
    [0, 1.211, -0.852],
    [0, 1.331, -1.19],
    [0, 1.565, -1.454],
    [0, 1.929, -1.602],
    [0, 2.216, -1.827],
    [0, 2.245, -2.131],
  ];
  tail.forEach((p, i) => joint('Tail' + i, i ? 'Tail' + (i - 1) : 'Spine', p));
  const skins = [{ name: 'Spirit', joints: names.map((_, i) => i), inverseBindMatrices: 0, skeleton: 0 }];
  for (const n of nodes) if (!n.children.length) delete n.children;
  const mesh = nodes.push({ mesh: 0, skin: 0 }) - 1;
  const scenes = [{ name: 'InkBloom', nodes: [0, mesh] }];
  function pose(key, p) {
    const rot = {},
      pos = {},
      size = {};
    const t = p * tau,
      run = key === 'Run',
      walk = key === 'Walk',
      move = run || walk,
      idle = key === 'Idle';
    const flying = key === 'Flying',
      air = flying || key === 'Hover',
      swim = key === 'Swim',
      wet = swim || key === 'TreadWater';
    const hit = key === 'Hit' ? pulse(p, 0, 0.24, 1) : 0,
      down = key === 'Death' ? smooth((p - 0.08) / 0.71) : 0;
    const jump = key === 'Jump' ? pulse(p, 0.16, 0.474, 0.806) : 0;
    const attack = key === 'Attack' ? pulse(p, 0.238, 0.456, 0.818) : 0;
    const crouch =
      key === 'Attack'
        ? pulse(p, 0, 0.222, 0.352) + 0.75 * pulse(p, 0.568, 0.72, 1)
        : key === 'Jump'
          ? pulse(p, 0, 0.139, 0.29) + 0.76 * pulse(p, 0.69, 0.837, 1)
          : 0;
    const flight = air ? 1 : 0,
      paddle = wet ? 1 : 0;
    const outgoing = key === 'Jump' ? pulse(p, 0.16, 0.326, 0.57) : attack;
    const pitch = move
      ? run
        ? 0.058 * sin(t + 1.048)
        : 0.026 * sin(t * 2)
      : air
        ? 0.066 * sin(t)
        : wet
          ? -0.122 + 0.042 * sin(t)
          : 0.18 * crouch - 0.21 * outgoing + 0.14 * hit + 0.12 * down;
    const lift = move
      ? run
        ? 0.033 * sin(2 * t) - 0.032
        : 0.021 * cos(2 * t + 0.55)
      : air
        ? 0.26 + 0.089 * sin(t)
        : wet
          ? 0.072 * cos(t)
          : idle
            ? 0.018 * sin(t * 2)
            : 0;
    const drop = lift + 0.83 * jump - 0.185 * crouch + 0.17 * attack - 0.1 * hit - 0.721 * down;
    const push = 0.438 * attack - 0.135 * crouch - 0.168 * hit;
    pos.Root = [0, drop, push];
    pos.Spine = nodes[1].translation.map((v, i) => (i === 1 ? v + 0.53 * pitch : v));
    rot.Spine = [pitch, 0, 0];
    rot.Chest = [-0.38 * pitch, 0, 0];
    const nod = idle ? 0.043 * cos(2 * t - 0.43) : move ? 0.036 * cos(2 * t - 0.3) : 0.06 * sin(t);
    rot.Neck = [nod - 0.24 * jump - 0.21 * hit + 0.32 * down - 0.16 * flight + 0.12 * attack, 0, 0];
    rot.Head = [
      -0.52 * nod - 0.12 * hit + 0.27 * down - 0.17 * attack,
      (idle ? 0.18 * sin(t) : 0.026 * sin(t)) + 0.18 * hit,
      (idle ? 0.075 * sin(t - 0.33) : 0) + 0.34 * down,
    ];
    size.Eyes = [1, 1 - 0.966 * (idle ? pulse(p, 0.565, 0.59, 0.62) : down || hit * 0.86), 1];
    for (const s of sides)
      rot['Ear' + (s === 1 ? 'L' : 'R')] = [
        -0.27 * run - 0.37 * attack - 0.34 * flight - 0.57 * down + 0.1 * sin(t * 2 + s * 0.6),
        0.05 * s * cos(t),
        s * (0.11 * cos(t + s) + 0.32 * hit),
      ];
    tail.forEach((_, i) => {
      const delay = t - 0.53 * i;
      rot['Tail' + i] = [
        (run ? -0.22 : air || wet ? -0.152 : -0.052) +
          0.094 * cos(delay) +
          0.052 * sin(delay * 2) -
          0.175 * down -
          0.119 * attack,
        (f ? 0.17 : 0.23) * sin(delay) * (1 - 0.88 * down),
        0.06 * sin(delay + 0.6),
      ];
    });
    // Each paw travels on a stance arc and a raised return. Solve the two
    // upper links in the sagittal plane, keeping the pads level in stance.
    for (const { a, b, c, d, s, fore } of legs) {
      const phase = (p + (fore ? 0 : run ? 0.41 : 0.735) + (s > 0 ? (run ? 0.138 : 0.5) : 0)) % 1;
      const w = phase * tau,
        stance = run ? 0.385 : 0.593;
      const back = phase < stance;
      const progress = back ? phase / stance : (phase - stance) / (1 - stance);
      const heel = move && !back ? sin(PI * progress) ** 2 : 0;
      // Match the return velocity to stance at both ends of the stride,
      // so the paw rolls forward and back without a hitch on touchdown.
      const stride = progress - ((1 - stance) / stance) * progress * (1 - progress) * (1 - 2 * progress);
      const sweep = smooth(progress) + stride - progress;
      const stroke = move ? (back ? 0.5 - progress : sweep - 0.5) * (run ? 0.955 : 0.566) : 0;
      const curl = move ? heel * (run ? 0.366 : 0.198) : 0;
      const flail = air
        ? (fore ? (flying ? 0.52 : -0.055) : -0.459) + 0.111 * sin(w)
        : wet
          ? (swim ? 0.36 : 0.205) * sin(w) + (fore ? 0.12 : -0.238)
          : 0;
      const kick = (fore ? 0.329 : -0.257) * jump + (fore ? 0.51 : -0.144) * attack;
      const reach = stroke + kick + flail + down * (fore ? 0.53 : -0.196) + (air || wet || attack ? push : 0);
      const rise =
        curl + (air || wet ? drop + 0.173 + 0.118 * cos(w) : 0.995 * jump + 0.174 * attack + 0.121 * hit);
      const bend =
        (fore ? 1 : -0.64) * (0.46 * heel + 0.39 * jump + 0.45 * flight + 0.25 * paddle + 0.85 * down);
      // A foreleg inherits chest counter-rotation as well as the spine.
      // Solve from that actual shoulder pivot to keep the pads planted.
      const hip = fore
        ? turn(minus(rest.Chest, rest.Spine), pitch).map(
            (v, k) => v + turn(minus(rest[a], rest.Chest), 0.62 * pitch)[k],
          )
        : turn(minus(rest[a], rest.Spine), pitch);
      hip[1] += drop + pos.Spine[1];
      hip[2] += push + pos.Spine[2];
      const target = minus(
        [rest[d][0], rest[d][1] + rise, rest[d][2] + reach],
        turn(minus(rest[d], rest[c]), bend),
      );
      const v = minus(target, hip),
        u = minus(rest[b], rest[a]),
        l = minus(rest[c], rest[b]);
      const h = Math.min(span(u) + span(l) - 0.003, Math.max(0.206, span(v)));
      const a0 =
        angle(v) +
        (fore ? -1 : 1) *
          Math.acos(Math.max(-1, Math.min(1, (span(u) ** 2 + h * h - span(l) ** 2) / (2 * span(u) * h))));
      const b0 = angle(minus(v, [0, -cos(a0) * span(u), sin(a0) * span(u)]));
      const upper = angle(u) - a0,
        lower = angle(l) - b0;
      rot[a] = [upper - (fore ? 0.62 : 1) * pitch, 0, 0];
      rot[b] = [lower - upper, 0, 0];
      rot[c] = [bend - lower, 0, 0];
      rot[d] = [-bend + 0.29 * heel + 0.43 * flight + 0.39 * paddle + 0.235 * jump, 0, 0];
    }
    return { rotation: rot, translation: pos, scale: size };
  }
  const clips = Object.entries(beats).map(([name, duration]) => {
    const count = Math.ceil(duration * (name === 'Run' ? 120 : 60)),
      times = Array.from({ length: count + 1 }, (_, i) => (duration * i) / count);
    const samples = times.map((_, i) => pose(name, i / count)),
      tracks = [];
    for (const [path, values] of Object.entries(samples[0])) {
      for (const bone of Object.keys(values)) {
        const rows = samples.map((x) => x[path][bone]);
        const arr = path === 'rotation' ? rows.map((r) => quaternion(...r)) : rows;
        tracks.push({ node: names.indexOf(bone), path, values: arr.flat() });
      }
    }
    return { name, times, tracks };
  });
  return { scene: 0, scenes, nodes, skins, inverse, names, rest, legs, tail, animations: [], clips };
}
