import { MathUtils } from 'three';

// One local chain for every freely moving section. The first control lives in
// bind-space axes even when the donor's parent frame is rotated.
export function bindSecondary(g, female) {
  const chains = new Map();
  function chain(role, side, parent, points) {
    const ids = [g.names.indexOf(parent)];
    if (ids[0] < 0) throw Error(parent);
    for (const [level, [x, y, z]] of points.entries()) {
      const name = 'Wind_' + role + (side > 0 ? '_L' : side < 0 ? '_R' : '') + level;
      g.controls.push({ name, parent, at: [(side || 1) * x, y, z], spring: { role, side, level } });
      ids.push(g.names.push(name) - 1);
      parent = name;
    }
    chains.set(role + side, ids);
  }
  for (const s of [-1, 1]) {
    chain('Bangs', s, 'Head', [[0.153, 3.481, 0.221]]);
    chain('Nape', s, 'Head', [[0.23, 3.37, -0.058]]);
    chain('Panel', s, 'Hips', [
      [0.29, 1.78, -0.177],
      [0.356, 1.236, -0.329],
    ]);
    if (s !== (female ? 1 : -1)) chain('Charm', s, 'Hips', [[0.258, 1.817, 0.193]]);
    if (female) {
      chain('Lock', s, 'Head', [
        [0.284, 3.518, -0.126],
        [0.317, 3.146, -0.257],
        [0.298, 2.832, -0.35],
      ]);
      chain('Pendant', s, 'Head', [[0.282, 3.504, 0.159]]);
      chain('Bow', s, 'Torso', [[0.013, 2.634, 0.284]]);
    }
  }
  if (!female) {
    chain('Crest', 0, 'Head', [[-0.075, 3.68, -0.091]]);
    chain('Silk', 0, 'Torso', [
      [0.332, 2.783, -0.14],
      [0.609, 2.639, -0.205],
    ]);
    chain('Streamer', 0, 'Torso', [
      [0.33, 2.794, -0.155],
      [0.615, 2.78, -0.333],
    ]);
  }
  chain('Skirt', 0, 'Hips', [[0, 1.85, 0]]);

  // Move only the supporting joint's weight. Skinning of the legs and
  // attachment points remains intact at the waist; raised stitching and the
  // underlying fabric use identical coordinates through the full transition.
  function bind(i, role, side, t) {
    if (t <= 0) return;
    const ids = chains.get(role + side);
    const a = Math.min(ids.length - 2, Math.floor(t)),
      f = MathUtils.smoothstep(t - a, 0, 1);
    const base = i * 4,
      weights = [];
    for (let k = 0; k < 4; k++) {
      const ix = g.bones[base + k],
        w = g.weights[base + k];
      if (!w) continue;
      if (ix !== ids[0]) {
        // Long free tassels mostly disengage from the upper leg below the belt.
        const transfer = role === 'Charm' ? MathUtils.smoothstep(t, 0, 1) * 0.61 : 0;
        weights.push([ix, w * (1 - transfer)]);
        if (transfer) weights.push([ids[1], w * transfer]);
      } else {
        weights.push([ids[a], w * (1 - f)], [ids[a + 1], w * f]);
      }
    }
    const merged = new Map();
    for (const [ix, w] of weights) if (w > 0) merged.set(ix, (merged.get(ix) ?? 0) + w);
    if (merged.size > 4) throw Error('Influence limit ' + role);
    let k = 0;
    for (const [ix, w] of merged) {
      g.bones[base + k] = ix;
      g.weights[base + k++] = w;
    }
    while (k < 4) {
      g.bones[base + k] = 0;
      g.weights[base + k++] = 0;
    }
  }
  for (const [i, { x, y, z }] of g.p.entries()) {
    const side = x < 0 ? -1 : 1,
      tag = g.parts[g.regions[i]];
    switch (tag) {
      case 'Locks':
        bind(i, 'Lock', side, (3.53 - y) / 0.31);
        break;
      case 'Fringe':
        bind(i, 'Bangs', side, (3.532 - y) / 0.18);
        break;
      case 'HairBase':
        bind(i, 'Nape', side, (3.367 - y) / 0.23);
        break;
      case 'HairUp':
        if (!female) bind(i, 'Crest', 0, Math.hypot(x + 0.073, y - 3.68, z + 0.096) * 5.7 - 0.41);
        break;
      case 'Ornaments':
        if (female && y > 3.197 && Math.abs(x) > 0.258) bind(i, 'Pendant', side, (3.494 - y) / 0.127);
        break;
      case 'Mantle':
        if (!female && z < -0.09 && x > 0.37)
          bind(i, g.wash[i] === 'gold' ? 'Streamer' : 'Silk', 0, (x - 0.37) / 0.238);
        if (female && g.wash[i] === 'jade') bind(i, 'Bow', side, (2.628 - y) / 0.172);
        break;
      case 'Coattails':
        bind(i, 'Panel', side, (1.775 - y) / 0.471);
        break;
      case 'Overpanel':
      case 'Hem':
      case 'Embroidery':
        bind(i, 'Skirt', 0, (1.799 - y) / 0.489);
        break;
      case 'Belt':
        if (side !== (female ? 1 : -1) && Math.abs(x) > 0.22 && z > 0)
          bind(i, 'Charm', side, (1.796 - y) / 0.508);
        break;
    }
  }
  for (const ids of chains.values())
    for (const j of ids.slice(1)) if (!g.bones.includes(j)) throw Error('Unbound control ' + g.names[j]);
}
