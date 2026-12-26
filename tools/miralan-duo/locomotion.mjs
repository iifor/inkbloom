import { Euler, Object3D, Quaternion, Vector3, MathUtils } from 'three';
import { aim, plant } from './stance.mjs';

const V = (...a) => new Vector3(...a),
  Q = () => new Quaternion();
const pos = (o) => o.getWorldPosition(V());
const { sin, cos, PI, sqrt, min, max } = Math;
const tau = 2 * PI;
const ease = MathUtils.smoothstep;
const turn = (x = 0, y = 0, z = 0) => Q().setFromEuler(new Euler(x, y, z, 'YXZ'));
// Hermite knots include velocity in model units per cycle. In particular,
// swing ends at the same velocity as the planted foot, not at rest.
function path(p, knots) {
  const i = Math.min(
    knots.length - 2,
    knots.findLastIndex(([t]) => t <= p),
  );
  const [a, x, v = 0] = knots[i],
    [b, y, w = 0] = knots[i + 1];
  const t = (p - a) / (b - a);
  return x + (y - x) * t * t * (3 - 2 * t) + (b - a) * t * (1 - t) * ((1 - t) * v - t * w);
}

// At 10 m/s a 450 ms stride covers 4.5 m. The short contact segment
// rolls from the ball of the foot onto the toe. Recovery starts with
// heel lift, followed by knee drive, extension and a backward sweep.
function sprintFoot(p, female) {
  const dz = (-4.5 * 2.69) / (female ? 1.1566 : 1.1159);
  const toeOff = 0.162;
  const z = path(p, [
    [0, 0.694, dz],
    [0.09, 0.694 + 0.09 * dz, dz],
    [toeOff, 0.694 + toeOff * dz + 0.067, dz + 2.1],
    [0.251, -1.368],
    [0.39, -1.046, 3.67],
    [0.61, -0.165, 4.81],
    [0.8, 0.855, 4.47],
    [0.913, 1.117],
    [1, 0.694, dz],
  ]);
  const pitch = path(p, [
    [0, 0.027, -1.01],
    [0.045, 0],
    [0.066, 0],
    [toeOff, 0.82, 6.85],
    [0.282, 1.31],
    [0.518, 0.916, -3.11],
    [0.788, -0.058],
    [0.935, 0.079],
    [1, 0.027, -1.01],
  ]);
  const clearance = path(p, [
    [0, 0],
    [toeOff, 0],
    [0.228, 0.411, 6.21],
    [0.374, 0.856],
    [0.612, 0.613, -1.32],
    [0.85, 0.398, -1.64],
    [0.954, 0.103, -3.99],
    [1, 0],
  ]);
  return { z, pitch, clearance };
}

function stride(p, run) {
  const contact = run ? 0.335 : 0.603;
  const dz = run ? -3.56 : -2.69;
  const start = run ? 0.474 : 0.79;
  const end = start + contact * dz;
  const z = path(p, [
    [0, start, dz],
    [contact, end, dz],
    ...(run
      ? [
          [0.47, -1.041],
          [0.68, -0.485, 5.66],
          [0.905, 0.652],
        ]
      : [
          [0.658, -0.917],
          [0.811, -0.012, 9.02],
          [0.951, 0.844],
        ]),
    [1, start, dz],
  ]);
  const pitch = path(
    p,
    run
      ? [
          [0, -0.059],
          [0.059, 0],
          [0.179, 0],
          [0.335, 0.76, 4.63],
          [0.486, 1.18],
          [0.746, 0.145, -3.19],
          [0.939, -0.129],
          [1, -0.059],
        ]
      : [
          [0, -0.193],
          [0.083, 0],
          [0.449, 0],
          [0.603, 0.625, 3.08],
          [0.667, 0.718],
          [0.829, 0.014, -1.63],
          [0.956, -0.226],
          [1, -0.193],
        ],
  );
  const clearance = path(
    p,
    run
      ? [
          [0, 0],
          [contact, 0],
          [0.453, 0.463, 4.06],
          [0.537, 0.655],
          [0.762, 0.335, -0.729],
          [0.926, 0.122, -2.094],
          [1, 0],
        ]
      : [
          [0, 0],
          [contact, 0],
          [0.676, 0.102, 1.39],
          [0.734, 0.132],
          [0.843, 0.094],
          [0.919, 0.065],
          [1, 0],
        ],
  );
  return { z, pitch, clearance };
}

// The arm on the trailing leg swings forward. Let the shoulder brake
// first, then let elbow flexion carry the wrist past the reversal.
function walkingArm({ s, shoulder, upper, lower, hand }, phase, female) {
  const t = phase + (s > 0 ? PI : 0);
  const p = (t / tau) % 1;
  // Heel contact, load, passing, toe-off and recovery have different
  // durations. The upper arm returns before the wrist finishes its arc.
  const swing = path(p, [
    [0, 0.986, 1.32],
    [0.024, 1],
    [0.24, 0.176, -5.62],
    [0.42, -0.819, -3.94],
    [0.511, -1],
    [0.678, -0.612, 5.01],
    [0.823, 0.354, 6.33],
    [1, 0.986, 1.32],
  ]);
  const flex = path(p, [
    [0, 0.54, 0.48],
    [0.072, 0.562],
    [0.277, 0.356, -1.15],
    [0.466, 0.22],
    [0.639, 0.256, 0.55],
    [0.825, 0.424, 0.95],
    [1, 0.54, 0.48],
  ]);
  const arm = -0.154 + (female ? 0.235 : 0.261) * swing;
  const fore = arm + flex;
  const wrist = fore - 0.099 + 0.094 * sin(t - 0.47);
  // Drop the shoulder and let the hand drift inward after it passes
  // the belt. The leading elbow stays loose instead of flaring outward.
  const reach = 0.5 + 0.5 * cos(t - 0.35);
  const open = (female ? 0.23 : 0.226) - 0.024 * swing + 0.016 * sin(t - 0.63);
  const pass = sin(t - 0.08) ** 2;
  // The layered skirt sits farther out when the arm sweeps back.
  // Spread the clearance over the whole pass instead of deflecting on contact.
  const clearance = 0.052 + (female ? 0.029 * max(0, sin(t)) ** 2 : 0);
  const spread = (female ? 0.226 : 0.205) - 0.119 * reach ** 4 + 0.025 * sin(t + 0.96) + clearance * pass;
  shoulder.rotateX(0.059 * cos(t + 0.24));
  shoulder.rotateZ(-s * (0.054 - 0.052 * sin(t + 0.66)));
  aim(upper, lower.position, V(s * open, -1, 0));
  aim(upper, lower.position, V(s * open, -cos(arm), sin(arm)));
  aim(lower, hand.position, V(s * spread, -cos(fore), sin(fore)));
  const axis = V(s * (0.074 - 0.11 * reach + 0.088 * pass), -cos(wrist), sin(wrist)).normalize();
  aim(hand, V(0, 1, 0), axis);
  // Distribute palm twist down the forearm. Local X points toward the
  // index knuckle on the left hand and away from it on the right.
  const index = V(s, 0, 0).applyQuaternion(hand.getWorldQuaternion(Q()));
  const forward = V(-s * (0.239 + 0.123 * cos(t - 0.72) - 0.049 * pass), 0, 1)
    .projectOnPlane(axis)
    .normalize();
  const twist = Math.atan2(axis.dot(index.clone().cross(forward)), index.dot(forward));
  lower.rotateY(0.72 * twist);
  hand.rotateY(0.28 * twist);
  aim(hand, V(0, 1, 0), axis);
}

function leap(t) {
  const launch = 0.24,
    land = 0.72;
  const u = MathUtils.clamp((t - launch) / (land - launch), 0, 1);
  const lift = 4 * 1.098 * u * (1 - u);
  const airborne = sin(PI * u) ** 2;
  const dip =
    t < launch
      ? path(t, [
          [0, -0.061],
          [0.147, -0.457],
          [launch, 0.09, 9.15],
        ])
      : t > land
        ? path(t, [
            [land, 0.09, -9.15],
            [0.804, -0.485],
            [0.967, -0.056],
            [1, -0.061],
          ])
        : 0.09;
  const load = path(t, [
    [0, 0],
    [0.157, 1],
    [0.249, 0],
    [0.71, 0],
    [0.805, 1],
    [1, 0],
  ]);
  const toe = path(t, [
    [0, 0],
    [0.187, 0],
    [0.24, 0.437, 6.89],
    [0.339, 0.757],
    [0.6, 0.578],
    [0.724, 0.421, -5.95],
    [0.785, 0],
    [1, 0],
  ]);
  const arm = path(t, [
    [0, -0.206],
    [0.149, -1.08],
    [0.263, 0.64, 9.14],
    [0.356, 1.07],
    [0.622, 0.155, -3.72],
    [0.736, -0.481],
    [0.843, 0.178],
    [1, -0.206],
  ]);
  return { lift, airborne, dip, load, toe, arm };
}

// Use bind lengths, not a uniform character-height ratio. In this rig
// the ankle target is a sibling of Body. It must meet the end of the
// shin even during the airborne part of a jump.
export function locomotion(nodes, tracks, phases, soles, f, name) {
  const sprint = name === 'Sprint',
    run = sprint || name.startsWith('Run'),
    jump = name.startsWith('Jump'),
    carry = name.endsWith('_Carry'),
    walk = name === 'Walk';
  const joint = {},
    links = nodes.map((n, i) => {
      const o = new Object3D();
      if (n.translation) o.position.fromArray(n.translation);
      if (n.rotation) o.quaternion.fromArray(n.rotation);
      if (n.scale) o.scale.fromArray(n.scale);
      o.userData.index = i;
      joint[n.name] = o;
      return o;
    });
  nodes.forEach((n, i) => {
    for (const j of n.children ?? []) links[i].add(links[j]);
  });
  const channels = [];
  function drive(o, path = 'rotation', keep = false) {
    const node = o.userData.index;
    let track = tracks.find((t) => t.node === node && t.path === path);
    const prop = path === 'rotation' ? o.quaternion : o.position;
    if (!track) tracks.push((track = { node, path, same: true, values: prop.toArray() }));
    channels.push({ prop, bind: prop.clone(), track, keep, out: [] });
  }
  for (const k of ['Body', 'Hips', 'Abdomen', 'Torso', 'Neck', 'Head']) {
    drive(joint[k]);
    drive(joint[k], 'translation');
  }
  const legs = soles.map(({ node, points }) => {
    const foot = links[node],
      lr = nodes[node].name.slice(-2),
      s = lr === '_L' ? 1 : -1;
    const [thigh, shin, shoulder, upper, lower, hand] = [
      'UpperLeg',
      'LowerLeg',
      'Shoulder',
      'UpperArm',
      'LowerArm',
      'Fist',
    ].map((k) => joint[k + lr]);
    for (const o of [thigh, shin, foot, shoulder, upper, lower, hand]) {
      drive(o, 'translation');
      drive(o, 'rotation', carry && [shoulder, upper, lower, hand].includes(o));
    }
    return {
      s,
      foot,
      thigh,
      shin,
      shoulder,
      upper,
      lower,
      hand,
      points,
      reach: shin.position.length() + shin.children[0].position.length(),
    };
  });
  const { Body: body, Hips: hips, Abdomen: abd, Torso: chest, Neck: neck, Head: head } = joint;
  const unit = legs[0].reach / 1.9163;
  const y0 = body.position.y;
  const v = V();
  for (let i = 0; i < phases.length; i++) {
    for (const { prop, bind, track, keep } of channels) {
      if (keep) prop.fromArray(track.values, track.same ? 0 : 4 * i);
      else prop.copy(bind);
    }
    const phase = i === phases.length - 1 && !jump ? 0 : phases[i];
    const t =
      name === 'Jump_Start'
        ? 0.48 * phase
        : name === 'Jump_Loop'
          ? 0.48
          : name === 'Jump_End'
            ? 0.48 + 0.52 * phase
            : phase;
    const a = t * tau;
    const J = jump ? leap(t) : null;
    const strideYaw = jump ? 0.082 * J.airborne : (run ? 0.143 : 0.133) * cos(a - 0.134);
    const roll = jump ? -0.019 * J.airborne : (run ? 0.045 : 0.054) * sin(a - 0.396);
    // The pelvis is lowest about 7% into each stride. Let the chest load
    // just after that, then open on toe-off. The independent foot targets
    // and their support timing stay untouched.
    const lean = jump
      ? 0.04 + 0.457 * J.load + 0.147 * J.airborne
      : sprint
        ? 0.402 + 0.044 * cos(2 * a - 1.2)
        : run
          ? 0.214 + 0.026 * sin(2 * a - 0.48)
          : walk
            ? 0.098 + 0.019 * sin(2 * a + 0.2)
            : 0.055 + 0.014 * sin(2 * a);
    const transfer = run ? 0.033 : walk ? 0.071 : 0.075;
    body.position.x += unit * (jump ? 0.019 * J.airborne : transfer * sin(a - 0.326));
    body.position.z += unit * (jump ? -0.229 * J.load : 0.009 * sin(2 * a - 0.61));
    // Start absorbing weight before heel strike, avoiding a sharp change
    // in vertical speed as the supporting leg approaches full extension.
    const rise = walk ? -0.091 - 0.049 * cos(2 * a - 0.37) : -0.083 - 0.052 * cos(2 * a - 0.636);
    body.position.y +=
      unit *
      (jump
        ? J.lift + J.dip
        : sprint
          ? -0.124 - 0.084 * cos(2 * a - 0.915)
          : run
            ? -0.117 - 0.109 * cos(2 * a - 1.972)
            : rise);
    body.quaternion.premultiply(turn(0, -strideYaw, roll));
    hips.quaternion.premultiply(turn(0.35 * lean, 0.31 * strideYaw, -0.264 * roll));
    // Counter-rotate through the ribcage while the head stays over the support foot.
    // In a sprint the leading shoulder turns a little before the hand,
    // while the hips follow the opposite leg.
    // At full speed the planted foot sweeps under the hips around
    // phase 0.08. Pass the hands then, rather than at a quarter-cycle.
    const armPhase = sprint ? a + 1.04 : a - 0.416;
    const twist = sprint
      ? 0.18 * cos(armPhase + 0.17)
      : walk
        ? (f ? 0.102 : 0.112) * cos(a + 0.16)
        : strideYaw;
    abd.quaternion.premultiply(turn(0.38 * lean, 0.69 * (strideYaw - twist) + 0.917 * twist, -0.554 * roll));
    const settle = walk ? 0.023 * sin(2 * a - 0.84) : 0;
    chest.quaternion.premultiply(
      turn(0.27 * lean + settle, (carry ? 0.22 : 0.872) * twist, (walk ? -0.946 : -0.588) * roll),
    );
    neck.quaternion.premultiply(turn(-0.341 * lean - 0.7 * settle, -0.288 * twist, 0.14 * roll));
    head.quaternion.premultiply(
      turn(-(sprint ? 0.55 : 0.5) * lean + 0.017, (carry ? -0.048 : -0.641) * twist, (walk ? 0.601 : 0.25) * roll),
    );
    for (const { s, thigh, foot, points, reach } of legs) {
      const p = (t + (s < 0 ? 0.5 : 0)) % 1;
      const { z, clearance, pitch } = jump
        ? {
            z: s * 0.076 + (0.055 + s * 0.341) * J.airborne,
            clearance: J.lift + (0.347 + s * 0.079) * J.airborne,
            pitch: J.toe - (0.344 + 0.197 * s) * J.airborne,
          }
        : sprint
          ? sprintFoot(p, f)
          : stride(p, run);
      const swing = jump ? J.airborne : sin(PI * ease(p, sprint ? 0.162 : run ? 0.334 : 0.603, 1));
      foot.position.x += s * unit * (jump ? 0.019 + 0.065 * swing : (run ? -0.058 : -0.034) + 0.039 * swing);
      foot.position.z += unit * z;
      foot.quaternion.premultiply(turn(pitch, s * (jump ? 0.108 : run ? 0.046 : 0.082), 0));
      let bottom = Infinity;
      for (const pt of points) bottom = min(bottom, v.copy(pt).applyQuaternion(foot.quaternion).y);
      foot.position.y = unit * clearance - foot.parent.position.y - bottom - 0.002;
      // Limit the pelvis by both support legs with a soft knee near
      // extension. Keep the heel above ground throughout the swing.
      const delta = pos(foot).sub(pos(thigh));
      const margin = sqrt(max(0, (reach - 0.009) ** 2 - delta.x ** 2 - delta.z ** 2)) + delta.y;
      const soft = 0.033;
      body.position.y += margin < -soft ? margin : margin < soft ? -((soft - margin) ** 2) / (4 * soft) : 0;
    }
    for (const leg of legs) {
      const { s, foot, thigh, shin, upper, lower, hand, shoulder } = leg;
      plant(thigh, shin, foot, s);
      if (carry) continue;
      if (walk) {
        walkingArm(leg, a, f);
        continue;
      }
      const pump = -s * cos(armPhase);
      // Leave room for the belt across the whole backswing, including
      // both reversals. A contact-only push would kick the wrist sideways.
      const pass = sprint ? 1 - ease(pump, 0.04, 0.951) : 0;
      const alpha = jump ? J.arm + s * 0.381 * J.airborne : -0.394 + (sprint ? 0.77 : 0.685) * pump;
      const flex = jump
        ? 0.372 + 0.555 * J.airborne + 0.164 * J.load
        : 1.412 + 0.218 * pump + (sprint ? 0.082 * s * sin(armPhase - 0.055) : 0);
      const open = jump
        ? 0.321 +
          0.201 * Math.exp(-(((t - 0.082) / 0.048) ** 2)) +
          0.174 * Math.exp(-(((t - 0.64) / 0.073) ** 2)) +
          0.374 * J.airborne +
          0.361 * J.load +
          ease(t, 0.68, 0.771) * (0.197 - 0.101 * ease(t, 0.887, 0.994))
        : 0.275 + 0.116 * pass;
      const fore = alpha + flex;
      shoulder.rotateX(jump ? 0.093 * J.arm : 0.054 * pump);
      // First adduct the T-pose arm, then swing it in the sagittal
      // plane. A single shortest arc to a raised arm twists the palm.
      aim(upper, lower.position, V(s * open, -1, 0));
      aim(upper, lower.position, V(s * open, -cos(alpha), sin(alpha)));
      // Keep the fingers outside the width of the free overpanel as
      // the arms pass it on the way down. Lead with the forearm, then
      // relax the wrist once the pelvis has absorbed the landing.
      const clear = jump ? ease(t, 0.523, 0.634) * (1 - 0.5 * J.load) : 0;
      aim(
        lower,
        hand.position,
        V(s * (jump ? 0.033 + 0.223 * J.load + 0.213 * clear : -0.193 + 0.543 * pass), -cos(fore), sin(fore)),
      );
      const wrist = fore - (jump ? 0.173 : 0.121);
      aim(hand, V(0, 1, 0), V(s * (-0.104 + 0.139 * clear + 0.143 * pass), -cos(wrist), sin(wrist)));
    }
    if (!Number.isFinite(body.position.y) || body.position.y < 0.56 * y0)
      throw Error('Unreachable stance ' + name);
    for (const { prop, out } of channels) out.push(...prop.toArray());
  }
  for (const { track, out } of channels) {
    const width = track.path === 'rotation' ? 4 : 3;
    track.same = out.every((v, i) => Math.abs(v - out[i % width]) < 1e-7);
    track.values = track.same ? out.slice(0, width * 2) : out;
  }
}
