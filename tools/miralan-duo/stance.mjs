import { Object3D, Quaternion, Vector3, MathUtils } from 'three';

// Walking and jumping use the two-link solve. At rest, solve the pelvis
// against the planted boots instead so both legs can stay at full length.
const V = (...a) => new Vector3(...a);
const Q = () => new Quaternion();
const world = (o) => o.getWorldPosition(V());
export function aim(joint, axis, target) {
  const delta = Q().setFromUnitVectors(
    axis.clone().applyQuaternion(joint.getWorldQuaternion(Q())).normalize(),
    target.normalize(),
  );
  const parent = joint.parent.getWorldQuaternion(Q());
  joint.quaternion.premultiply(parent.clone().invert().multiply(delta).multiply(parent)).normalize();
}
export function plant(top, shin, foot, side, pole = V(0.135 * side, 0, 1)) {
  const axis = world(foot).sub(world(top));
  const d = axis.length(),
    a = shin.position.length(),
    b = shin.children[0].position.length();
  const reach = (a * a - b * b + d * d) / (2 * d);
  axis.normalize();
  pole.addScaledVector(axis, -pole.dot(axis)).normalize();
  const knee = axis
    .multiplyScalar(reach)
    .addScaledVector(pole, Math.sqrt(Math.max(0, a * a - reach * reach)));
  aim(top, shin.position, knee);
  aim(shin, shin.children[0].position, world(foot).sub(world(shin)));
}

// Feet are independent children of Bone. Measure the sole after toe-out,
// keep both anchors fixed and solve height plus pelvic roll, without scaling
// the femur or shin. The very small weight shift stays above the ankles.
function standingLegs(nodes, body, soles, f) {
  const root = body.Body;
  const links = soles.map(({ node, points }) => {
    const suffix = nodes[node].name.slice(-2),
      side = suffix === '_L' ? 1 : -1;
    const foot = body['Foot' + suffix],
      hip = body['UpperLeg' + suffix],
      knee = body['LowerLeg' + suffix];
    const ankle = foot.position.clone(),
      q = foot.quaternion.clone();
    ankle.x += side * (f ? -0.012 : 0.024);
    ankle.z += side * (f ? -0.043 : 0.056);
    q.premultiply(Q().setFromAxisAngle(V(0, 1, 0), side * (f ? 0.09 : 0.139)));
    ankle.y = -foot.parent.position.y - Math.min(...points.map((p) => p.clone().applyQuaternion(q).y));
    return {
      hip,
      knee,
      foot,
      ankle,
      q,
      side,
      femur: knee.position.clone(),
      offset: hip.position.clone(),
      thighBind: hip.quaternion.clone(),
      shinBind: knee.quaternion.clone(),
    };
  });
  const rest = root.position.clone();
  return (lean, t, weight) => {
    if (weight === 0) return;
    // Match the seated clip's supporting legs at the start of the blend.
    // Interpolate bend angles towards zero, then derive the required reach.
    for (const leg of links) {
      const { hip, knee, foot, ankle, q, femur, offset, thighBind, shinBind } = leg;
      const end = world(knee.children[0]),
        thighAxis = world(knee).sub(world(hip));
      const angle = (1 - weight) * thighAxis.angleTo(end.clone().sub(world(knee)));
      const axis = end.clone().sub(world(hip)).normalize();
      leg.pole = thighAxis.addScaledVector(axis, -thighAxis.dot(axis));
      foot.position.copy(foot.parent.worldToLocal(end)).lerp(ankle, weight);
      foot.quaternion.slerp(q, weight);
      hip.position.lerp(offset, weight);
      hip.quaternion.slerp(thighBind, weight);
      knee.position.lerp(femur, weight);
      knee.quaternion.slerp(shinBind, weight);
      const a = knee.position.length(),
        b = knee.children[0].position.length();
      leg.reach = Math.sqrt(a * a + b * b + 2 * a * b * Math.cos(angle));
    }
    const target = rest.clone();
    target.x += lean * ((f ? 0.044 : 0.037) + 0.007 * Math.sin(t));
    target.z += 0.004 * Math.cos(t + 0.35);
    root.position.lerp(target, weight);
    const yaw = root.quaternion.clone();
    const targetHeight = ({ hip, foot, reach }) => {
      const p = hip.position.clone().applyQuaternion(root.quaternion),
        ankle = foot.position;
      const dx = root.position.x + p.x - ankle.x,
        dz = root.position.z + p.z - ankle.z;
      return ankle.y + Math.sqrt(reach ** 2 - dx ** 2 - dz ** 2) - p.y;
    };
    const width = links[0].offset.x - links[1].offset.x;
    let roll = 0;
    for (let pass = 0; pass < 4; pass++) {
      root.quaternion.copy(yaw);
      root.rotateZ(roll);
      const [left, right] = links.map(targetHeight);
      root.position.y = (left + right) / 2;
      roll += (left - right) / width;
    }
    for (const { hip, knee, foot, side, pole } of links) {
      if (weight < 1) {
        plant(hip, knee, foot, side, pole);
        continue;
      }
      const down = world(foot).sub(world(hip)).normalize();
      aim(hip, knee.position, down.clone());
      aim(knee, knee.children[0].position, down);
    }
  };
}
export const relaxedArm = /^(Shoulder|LowerArm|UpperArm|Fist)_[LR]$/;

export function standingPose(nodes, tracks, phases, f, soles, name) {
  const hover = name === 'Hover';
  const idle = name === 'Idle';
  const links = nodes.map((n) => {
    const o = new Object3D();
    if (n.translation) o.position.fromArray(n.translation);
    if (n.rotation) o.quaternion.fromArray(n.rotation);
    return o;
  });
  const body = {};
  nodes.forEach((n, i) => {
    body[n.name] = links[i];
    for (const j of n.children ?? []) links[i].add(links[j]);
  });
  const stand = hover ? undefined : standingLegs(nodes, body, soles, f);
  const channels = tracks
    .filter((t) => t.path !== 'scale')
    .map((t) => {
      const obj = links[t.node],
        name = nodes[t.node].name;
      const prop = t.path === 'rotation' ? obj.quaternion : obj.position;
      const size = t.path === 'rotation' ? 4 : 3;
      const write = hover
        ? size === 4 && relaxedArm.test(name)
        : size === 4
          ? /^(Body|Torso|Head|LowerLeg_|UpperLeg_|Foot_|Shoulder_|LowerArm_|UpperArm_|Fist_)/.test(name)
          : /^(Body|Foot_[LR]|UpperLeg_[LR]|LowerLeg_[LR])$/.test(name);
      return { prop, t, size, out: write ? [] : null };
    });
  for (let i = 0; i < phases.length; i++) {
    const t = (!(idle || hover) || i === phases.length - 1 ? 0 : phases[i]) * 2 * Math.PI;
    for (const { prop, t: track, size } of channels) prop.fromArray(track.values, track.same ? 0 : i * size);
    const lean = f ? -1 : 1;
    const weight = idle
      ? 1
      : name === 'Stand_Up'
        ? MathUtils.smoothstep(phases[i], 0.375, 0.825)
        : 1 - MathUtils.smoothstep(phases[i], 0.05, 0.48);
    stand?.(lean, t, weight);
    const breath = Math.sin(t - 0.16);
    if (idle) {
      body.Torso.rotateX(-0.014 * breath);
      body.Torso.rotateX(-0.057).rotateZ(lean * (0.041 + 0.009 * Math.cos(t)));
      body.Head.rotateX(0.033)
        .rotateY(0.045 * lean + 0.059 * Math.sin(t))
        .rotateZ((f ? 0.022 : -0.008) + 0.012 * Math.sin(t - 0.7));
    }
    if (idle || hover) {
      for (const side of [-1, 1]) {
        const suffix = side > 0 ? '_L' : '_R';
        const upper = body['UpperArm' + suffix],
          lower = body['LowerArm' + suffix],
          hand = body['Fist' + suffix];
        // Let the clavicles settle first. Keep the elbows just behind the
        // ribs and return the palms slightly forward alongside the skirt.
        const loaded = side === lean;
        const sway = (hover ? 0.026 : 0.012) * Math.sin(t + 0.82 * side);
        // The pilot leans forward. Let the hands trail a little behind the
        // shoulders so the forearms hang vertically when the root pitches.
        const trail = hover ? 0.106 + 0.025 * Math.sin(t - 0.48) : 0;
        body['Shoulder' + suffix].rotateZ(-side * (0.092 - 0.013 * breath));
        aim(
          upper,
          lower.position,
          V(side * ((loaded ? 0.18 : 0.158) + sway), -1, (loaded ? -0.121 : -0.083) + sway - trail),
        );
        aim(lower, hand.position, V(side * (loaded ? 0.159 : 0.179), -1, (loaded ? 0.252 : 0.197) + sway - trail));
        aim(hand, V(0, 1, 0), V(side * (loaded ? 0.018 : 0.032), -1, 0.112 + sway - trail));
      }
    }
    for (const { prop, out } of channels) if (out) out.push(...prop.toArray());
  }
  for (const { t, out } of channels)
    if (out) {
      t.values = out;
      t.same = false;
    }
}
