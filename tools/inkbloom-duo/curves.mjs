import { locomotion } from './locomotion.mjs';
import { drapePose } from './drape.mjs';
import { relaxedArm, standingPose } from './stance.mjs';
import { Quaternion, Vector3 } from 'three';

// A roll can point the boot past the ground after retargeting. Translate
// both feet and their common body by the same amount so this correction
// cannot undo the ankle attachment. Round the approach to a sharp impact.
function supportPose(tracks, nodes, soles, ks) {
  const body = nodes.findIndex((n) => n.name === 'Body');
  const roots = tracks.filter(
    (t) => t.path === 'translation' && (t.node === body || soles.some((s) => s.node === t.node)),
  );
  const lift = ks.map(() => 0);
  const q = new Quaternion(),
    v = new Vector3();
  const origin = nodes.find((n) => n.name === 'Bone').translation[1];
  for (const { node, points } of soles) {
    const rot = tracks.find((t) => t.path === 'rotation' && t.node === node);
    const foot = roots.find((t) => t.node === node);
    for (let i = 0; i < ks.length; i++) {
      q.fromArray(rot.values, rot.same ? 0 : i * 4);
      const floor = -0.003 - origin - foot.values[(foot.same ? 0 : i * 3) + 1];
      for (const p of points) lift[i] = Math.max(lift[i], floor - v.copy(p).applyQuaternion(q).y);
    }
  }
  if (!lift.some((x) => x > 0)) return;
  const filter = (i) => lift[Math.max(0, Math.min(i, lift.length - 1))];
  const offsets = lift.map((d, i) =>
    Math.max(d, (filter(i - 2) + 4 * filter(i - 1) + 6 * d + 4 * filter(i + 1) + filter(i + 2)) / 16),
  );
  for (const t of roots) {
    if (t.same) t.values = ks.flatMap(() => t.values.slice(0, 3));
    t.same = false;
    offsets.forEach((d, i) => (t.values[3 * i + 1] += d));
  }
}

// Reconstruct pose tangents before sampling. In particular a glTF time of
// 1/24 at the start of a loop causes a visible hold on every seam.
const loop = /^(Idle|Walk|Run|Sprint|Run_Carry|Walk_Carry|Hover|Flying|TreadWater|Swim)$/;
const dot = (a, b) => a.reduce((s, v, i) => s + v * b[i], 0);
const signNear = (a, b) => (dot(a, b) < 0 ? b.map((n) => -n) : b);
function unit(v) {
  const len = Math.hypot(...v);
  if (len < 1e-7) throw Error('Invalid rotation');
  return v.map((n) => n / len);
}

function curve(rows, rotation, periodic) {
  const n = rows.length - 1;
  if (rotation) {
    for (let i = 0; i <= n; i++) rows[i] = i ? signNear(rows[i - 1], unit(rows[i])) : unit(rows[i]);
  }
  if (!n) return () => rows[0];
  if (periodic) {
    const last = rotation ? signNear(rows[0], rows[n]) : rows[n];
    const seam = rows[0].map((a, j) => (a + last[j]) * 0.5);
    rows[0] = rotation ? unit(seam) : seam;
    rows[n] = rotation ? signNear(rows[n - 1], rows[0]) : rows[0];
  }
  // Monotone Hermite interpolation holds planted feet exactly in place.
  // For rotations work on the unit sphere's tangent plane, then normalize.
  const tangent = rows.map((value, i) => {
    if (!periodic && (i === 0 || i === n)) return value.map(() => 0);
    let prev = rows[i === 0 ? n - 1 : i - 1],
      next = rows[i === n ? 1 : i + 1];
    if (rotation) {
      prev = signNear(value, prev);
      next = signNear(value, next);
      const radial = dot(value, next) - dot(value, prev);
      return value.map((x, k) => (next[k] - prev[k] - radial * x) / 2);
    }
    return value.map((x, k) => {
      const a = x - prev[k],
        b = next[k] - x;
      return a * b > 0 ? (2 * a * b) / (a + b) : 0;
    });
  });
  return (t) => {
    const p = t * n,
      i = Math.min(n - 1, Math.floor(p)),
      u = p - i;
    const s = u * u * (3 - 2 * u),
      a = u * (1 - u) * (1 - u),
      b = u * u * (1 - u);
    const out = rows[i].map(
      (v, k) => v + (rows[i + 1][k] - v) * s + a * tangent[i][k] - b * tangent[i + 1][k],
    );
    return rotation ? unit(out) : out;
  };
}

export function rebuildClips(clips, nodes, read, access, proportions, soles, female, garment) {
  const byName = new Map(clips.map((c) => [c.name, c]));
  const rowsFor = (s, node, path) => {
    const data = read(s.output),
      width = path === 'rotation' ? 4 : 3;
    const joint = nodes[node],
      scale = proportions(joint.name);
    const wrist = /^Fist_[LR]$/.test(joint.name);
    const times = read(s.input);
    // These clips are uniformly sampled or constant. Reject a changed
    // source rather than silently shifting an artist's uneven key timing.
    for (let i = 1; i < times.length; i++)
      if (Math.abs(times[i] - times[0] - ((times.at(-1) - times[0]) * i) / (times.length - 1)) > 1e-4)
        throw Error('Non-uniform source track: ' + joint.name);
    return Array.from({ length: times.length }, (_, i) =>
      Array.from(data.subarray(i * width, (i + 1) * width), (value, k) =>
        path !== 'translation' ? value : wrist ? joint.translation[k] : value * scale[k],
      ),
    );
  };
  const input = (times) =>
    access('SCALAR', times, Float32Array, { min: [0], max: [Math.fround(times.at(-1))] });
  const result = [];
  for (const original of [...clips, { name: 'Jump' }, { name: 'Sprint' }]) {
    const { name } = original,
      fullJump = name === 'Jump',
      source = fullJump ? byName.get('Jump_Start') : name === 'Sprint' ? byName.get('Run') : original;
    const duration = fullJump
      ? 1.2
      : name === 'Jump_Start'
        ? 0.576
        : name === 'Jump_End'
          ? 0.624
          : name.startsWith('Walk')
            ? 1.067
            : name === 'Sprint'
              ? 0.45
              : name.startsWith('Run')
                ? 0.733
                : Math.max(...source.samplers.map((s) => read(s.input).at(-1)));
    // Preserve the toe pivot and fast recovery between display frames.
    const frames = name === 'Sprint' ? 96 : Math.max(2, Math.ceil(duration * 60 - 1e-4));
    const ks = Array.from({ length: frames + 1 }, (_, j) => j / frames);
    let flat, animated;
    const samplers = [],
      channels = [],
      tracks = [];
    const ground = /^(Walk|Run|Sprint|Walk_Carry|Run_Carry|Jump(?:_Start|_Loop|_End)?)$/.test(name);
    for (const channel of source.channels) {
      const { node, path } = channel.target;
      // Retain the hover loop and the trailing legs. Start the shoulder chain
      // with the relaxed twist of Idle, not the donor's overhead grip.
      let sampler = source.samplers[channel.sampler];
      if (name === 'Hover' && path === 'rotation' && relaxedArm.test(nodes[node].name)) {
        const idle = byName.get('Idle');
        const arm = idle.channels.find((c) => c.target.node === node && c.target.path === path);
        sampler = idle.samplers[arm.sampler];
      }
      let rows = rowsFor(sampler, node, path);
      // The donor offsets the torso away from its independent legs in a
      // somersault. Keep the pelvis attached through the tucked middle.
      if (name === 'Roll' && nodes[node].name === 'Hips' && path === 'translation') {
        const anchor = nodes[node].translation;
        rows = rows.map((row) => row.map((x, i) => anchor[i] + 0.086 * (x - anchor[i])));
      }
      const same =
        !(ground && /^Foot_[LR]$/.test(nodes[node].name) && path !== 'scale') &&
        rows.every((r) => r.every((v, j) => Math.abs(v - rows[0][j]) < 1e-6));
      const sample = curve(rows, path === 'rotation', loop.test(name));
      const values = (same ? [0, 1] : ks).flatMap(sample);
      tracks.push({ node, path, values, same });
    }
    if (/^(Idle|Hover|Sit_Down|Stand_Up)$/.test(name)) standingPose(nodes, tracks, ks, female, soles, name);
    if (ground) locomotion(nodes, tracks, ks, soles, female, name);
    garment.set(name, drapePose(nodes, tracks, ks, female, !ground && name !== 'Idle', name));
    if (!ground && !/^(Death|Idle|Hover|Flying|Swim|TreadWater)$/.test(name))
      supportPose(tracks, nodes, soles, ks);
    for (const { node, path, values, same } of tracks) {
      const clock = same
        ? (flat ??= input([0, duration]))
        : (animated ??= input(ks.map((t) => duration * t)));
      channels.push({ sampler: samplers.length, target: { node, path } });
      samplers.push({ input: clock, output: access(path === 'rotation' ? 'VEC4' : 'VEC3', values) });
    }
    result.push({ name, channels, samplers });
  }
  return result;
}
