import { Vector3 } from 'three';
import { clamp, mix } from './forms.mjs';

// This is the construction block used by the existing clothing, face,
// sculpted hands and their secondary rigs. Fit everything in the same
// bind frame, then derive skin matrices and animation translations from it.
const block = { hip: 1.706, shoulder: 2.657, head: 3.048, axilla: 0.319, wrist: 1.506 };
export function proportions(f) {
  const leg = f ? 1.106 : 1.163,
    spine = f ? 0.902 : 0.972,
    shoulder = f ? 0.873 : 1.014,
    arm = f ? 0.886 : 0.965;
  const side = f ? 0.815 : 0.907,
    neck = f ? 1.04 : 1.133;
  const hip = block.hip * leg;
  const head = hip + 1.197 * spine + 0.144 * neck;
  const face = [f ? 0.735 : 0.726, f ? 0.792 : 0.809, f ? 0.778 : 0.79];
  const clavicle = block.axilla * shoulder;
  const scale = (name) => {
    if (name === 'Body') return [side, 1.68 * leg, 1.68 * leg];
    if (/^(Foot|UpperLeg|PoleTarget)_/.test(name)) return [0.756 * side, 1.68 * leg, 1.68 * leg];
    if (/^LowerLeg_/.test(name)) return Array(3).fill(1.68 * leg);
    if (/^(LowerArm|Fist)_/.test(name)) return Array(3).fill(1.245 * arm);
    if (/^(Shoulder|UpperArm)_/.test(name)) return Array(3).fill(shoulder);
    if (/^(Abdomen|Torso|Neck|Hips)$/.test(name)) return Array(3).fill(1.175 * spine);
    if (name === 'Head') return Array(3).fill(1.08 * neck);
    return [1, 1, 1];
  };
  return { f, leg, spine, shoulder, side, arm, neck, hip, head, face, clavicle, scale };
}
const bell = (u) => Math.exp(-u * u);
const smooth = (v) => clamp(v) ** 2 * (3 - 2 * clamp(v));
export function tailor(g, f, headStart) {
  const { leg, spine, shoulder, side, arm, hip, head, face, clavicle } = proportions(f);
  const armY = hip + 0.638 * spine + 0.313 * shoulder;
  const armTags = ['Arms', 'Hands', 'Gloves', 'Sleeves', 'Bracers', 'Epaulet'];
  function fit(p, tag, isHead) {
    const { x, y, z } = p,
      s = Math.sign(x),
      a = Math.abs(x);
    if (isHead) {
      // Keep the skull and all features in register. The long locks
      // retain their fall independently of the smaller skull.
      const fall = tag === 'Locks' ? Math.max(0, 3.389 - y) * (f ? 0.64 : 0) : 0;
      p.set(
        x * face[0],
        head + (y - block.head) * face[1] - fall,
        0.006 + (z - 0.006) * face[2] - 0.11 * fall,
      );
    } else if (armTags.includes(tag)) {
      const end = smooth((a - 1.23) / 0.263);
      const wrist = f ? 0.791 : 0.862;
      const girth = mix((f ? 0.814 : 0.87) * (1 - 0.087 * bell((a - 0.862) / 0.227)), wrist, end);
      const offset =
        clavicle +
        arm * (Math.min(a, block.wrist) - block.axilla) +
        Math.max(0, a - block.wrist) * (f ? 1.046 : 1.072);
      p.set(s * offset, armY + (y - block.shoulder) * girth, -0.023 + (z + 0.023) * girth);
    } else if (tag === 'Boots' || tag === 'Trousers') {
      const boot = tag === 'Boots',
        toe = smooth((0.37 - y) / 0.175);
      const center = 0.1995 * (1 - 0.27 * smooth((y - 1.36) / 0.49));
      let width = boot ? (f ? 0.758 : 0.786) : f ? 0.875 : 0.88;
      width *=
        1 -
        0.094 * bell((y - 0.268) / 0.13) -
        0.131 * bell((y - 0.864) / 0.112) +
        0.084 * bell((y - 0.585) / 0.15);
      const depth = boot ? mix(width, f ? 0.887 : 0.946, toe) : width;
      const thighX = x * width + s * center * (side - width) * (boot ? 1 : smooth(a / 0.081));
      const tx = mix(thighX, x * (f ? 0.833 : 0.88), smooth((y - 1.46) / 0.24));
      p.set(
        tx,
        boot
          ? y * (f ? 0.858 : 0.907) + Math.max(0, y - 0.195) * (leg - (f ? 0.858 : 0.907)) * 1.347
          : y * leg,
        -0.034 + (z + 0.034) * depth,
      );
    } else {
      const collar = tag === 'Mantle',
        neck = tag === 'Neck';
      const waist = bell((y - 2.058) / 0.289),
        rib = bell((y - 2.535) / 0.185);
      const lower = smooth((1.95 - y) / 0.46);
      let w = mix((f ? 0.872 : 0.963) - (f ? 0.022 : 0.064) * waist, f ? 0.86 : 0.843, lower);
      let d = mix((f ? 0.811 : 0.858) - 0.092 * waist + 0.052 * rib, 0.81, lower);
      let yy = hip + (y - block.hip) * (y < block.hip ? leg : spine);
      if (tag === 'Overpanel' && y < 1.78) yy += 0.051 * smooth((1.78 - y) / 0.53);
      if (tag === 'Coattails') yy -= 0.164 * smooth((1.79 - y) / 1.2);
      if (collar) {
        w = f ? 0.936 : 0.941;
        d = f ? 0.841 : 0.872;
        yy += 0.046 - 0.041 * bell((y - 2.734) / 0.151);
      }
      if (neck) {
        w = f ? 0.863 : 0.936;
        d = w;
        yy += (head - (hip + 1.342 * spine)) * smooth((y - 2.72) / 0.27);
      }
      // Slight S curve through the centre line. All trims follow the cloth.
      const curve = collar || neck ? 0 : 0.021 * rib - 0.028 * bell((y - 1.731) / 0.21);
      p.set(x * w, yy, z * d + curve);
    }
    return p;
  }
  for (let i = 0; i < g.p.length; i++) fit(g.p[i], g.parts[g.regions[i]], i >= headStart);
  for (const exp of g.expressions) for (let i = 0; i < exp.values.length; i++) exp.values[i] *= face[i % 3];
  for (const ctrl of g.controls) {
    const role = ctrl.spring?.role;
    const tag =
      ctrl.j != null
        ? 'Hands'
        : {
            Lock: 'Locks',
            Panel: 'Coattails',
            Charm: 'Belt',
            Skirt: 'Hem',
            Silk: 'Mantle',
            Bow: 'Mantle',
            Streamer: 'Mantle',
          }[role];
    ctrl.at = fit(new Vector3(...ctrl.at), tag, tag === 'Locks' || !tag).toArray();
  }
  g.cheek = [0.249 * (f ? 0.551 : 0.581) * face[0], head + (3.16 - block.head) * face[1]];
  g.eyeHeight = 0.619 * 0.249 * face[1];
  return { head, face, hip };
}
