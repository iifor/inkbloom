// Ink creatures share two instanced shapes. The luminous throat or chest marking
// swells before a strike so the tell stays readable against the dark silhouette.
//
// The drawing stretches and squashes, but the monster's collision box (content/enemies.ts) does
// not: what the player has to hit stays the same through a wind-up.
import * as THREE from 'three';
import { color } from '@/content/palette';
import { makeInkAnimalMaterial, makeInkCreatureMaterial } from '@/engine/render/ink-material';
import type { EnemyDef } from '@/content/enemies';
import type { RestMotion } from '@/world/net/protocol';
import { FigureRenderer, type Part, RigBuilder, rigTop } from '@/systems/figures/figure';
import { bakeVatTemplate, VatCrowdBatch } from '@/engine/render/vat-crowd';
import { animalTemplate, isInkAnimal, InkAnimal, type InkAnimalKey } from './ink-animal';

/** What a monster is doing this frame, for posing. */
export interface Pose {
  readonly releaseSocket?: (node: THREE.Object3D) => void;
  readonly aimTarget?: THREE.Vector3;
  readonly aimPitch?: number;
  readonly aimDraw?: number;
  /** World actors use stable ids so a recycled skin never fades from a different monster. */
  readonly worldActor?: number;
  readonly groundSteps?: import('../figures/attack-footwork').GroundSteps;
  readonly nativeOnly?: boolean;
  readonly flying?: boolean;
  readonly swimming?: boolean;
  readonly onStroke?: (x: number, z: number) => void;
  readonly localEyes?: boolean;
  readonly x: number;
  readonly y: number;
  readonly z: number;
  readonly yaw: number;
  readonly roll?: number;
  readonly rest?: RestMotion;
  /** Walk cycle phase, radians. */
  readonly walk: number;
  /** 0..1: how much of the walk cycle shows (its speed over its top speed). */
  readonly stride: number;
  /** 0..1 through an attack (melee swing or spit), or -1. */
  readonly attack: number;
  /** 0..1 flinch from a hit, or 0. */
  readonly hurt: number;
  readonly air: boolean;
  /** 0..1 through melting into a puddle, or -1 while alive. */
  readonly dying: number;
  /** Seconds, for idle breathing. */
  readonly t: number;
  /** Primary and secondary marking colours as palette indices. */
  readonly colors: readonly number[];
  /** The primary marking briefly lights the silhouette on a hit. */
  readonly flash?: boolean;
  readonly emergence?: number;
  readonly height?: number;
  readonly washing?: boolean;
  /** Optional exact GLB clip name override (used by native clip preview). */
  readonly clipName?: string;
  /** True while casting a ranged ink bolt / ink bomb so models with Spell/Spit clips use them. */
  readonly variant?: import('@/content/role-combat').MoveVariant;
  readonly rangedAttack?: boolean;
}

/** The ink body carries a primary marking (a) and an optional secondary one (b). */
const trim = { slate: color('teal'), gold: color('yellow'), light: color('cream') };
type Paint = 'ink' | 'a' | 'b' | keyof typeof trim;

function surface(part: Part): number {
  if (part.paint === 'a' || part.paint === 'light') return 1;
  return part.paint === 'ink' ? 0 : 0.5;
}

interface Rig {
  readonly root: THREE.Object3D;
  readonly hips: THREE.Object3D;
  /** The ink body; stretched and squashed as a whole. */
  readonly body: THREE.Object3D;
  /** Rides on top of the body without being squashed (eyes, arms, neck). */
  readonly top: THREE.Object3D;
  readonly legL: THREE.Object3D;
  readonly legR: THREE.Object3D;
  readonly shinL: THREE.Object3D;
  readonly shinR: THREE.Object3D;
  readonly footL: THREE.Object3D;
  readonly footR: THREE.Object3D;
  /** A luminous marking that swells during the wind-up. */
  readonly glow: THREE.Object3D;
  readonly eyes: readonly THREE.Object3D[];
  readonly drips: readonly THREE.Object3D[];
  readonly hipsY: number;
  /** How high `top` sits above the hips at rest. */
  readonly topY: number;
  readonly parts: Part[];
  readonly kind: Brute | Spitter;
  /** Scale from the drawing to the enemy's collision height. */
  fit: number;
  /** A brute body that lunges (墨鼬) rather than slams. */
  lunge: boolean;
}

interface Brute {
  readonly type: 'brute';
  readonly tail?: THREE.Object3D;
  readonly armL: THREE.Object3D;
  readonly armR: THREE.Object3D;
  readonly foreL: THREE.Object3D;
  readonly foreR: THREE.Object3D;
}

interface Spitter {
  readonly type: 'spitter';
  readonly neck: THREE.Object3D;
  readonly head: THREE.Object3D;
  readonly jaw: THREE.Object3D;
  readonly wings: readonly THREE.Object3D[];
  readonly crest: THREE.Object3D;
  readonly tail: THREE.Object3D;
}

/** Neck angle at rest: leaning forward and up. Rotating a hanging limb by this about x points it
 * up (cos < 0) and forward (sin > 0 sends it to -z). */
const NECK = 2.55;

function legs(b: RigBuilder, hips: THREE.Object3D, apart: number, thigh: number, shin: number, r: number) {
  const leg = (sx: number) => {
    const t = b.joint(hips, sx * apart, 0, 0);
    const s = b.joint(t, 0, -thigh, 0);
    b.stroke(t, [0, r, 0], [0, -thigh - r, 0], r * 1.24, r * 1.4, 'ink');
    b.blob(s, 0, -shin * 0.42, 0, r * 0.67, shin * 0.7, r * 0.74, 'ink');
    const foot = b.joint(s, 0, -shin, 0);
    b.blob(foot, 0, r * 0.36, -r * 0.55, r * 1.12, r * 0.64, r * 1.6, 'ink');
    for (const side of [-1, 1]) {
      b.stroke(foot, [side * r * 0.36, r * 0.52, 0],
        [side * r * 1.13, -r * 0.25, -r * 2.75], r * 0.63, r * 0.5, 'ink', 'y');
    }
    return [t, s, foot] as const;
  };
  const [legL, shinL, footL] = leg(-1);
  const [legR, shinR, footR] = leg(1);
  return { legL, legR, shinL, shinR, footL, footR };
}

/** Drops of ink hanging under the body; they fall and grow back. */
function drips(b: RigBuilder, body: THREE.Object3D, spots: readonly [number, number, number][]) {
  return spots.map(([x, y, z]) => {
    const j = b.joint(body, x, y, z);
    b.blob(j, 0, 0, 0, 0.045, 0.07, 0.045, 'ink');
    j.userData.base = y;
    return j;
  });
}

/** 墨团 and its larger and more agile relatives. The crest and mantle show which is which. */
function buildBrute(key: string): Rig {
  const b = new RigBuilder();
  const root = new THREE.Object3D();
  const hipsY = 0.2;
  const hips = b.joint(root, 0, hipsY, 0);
  const feet = legs(b, hips, 0.206, 0.102, 0.071, 0.099);
  const body = b.joint(hips, 0, 0, 0);
  const giant = key === 'giant';
  const fast = key === 'weasel';
  b.stroke(body, [0, -0.072, 0.015], [0, 0.976, 0.054], fast ? 0.35 : giant ? 0.53 : 0.463, 0.421, 'ink');
  const glow = b.joint(body, 0, 0.312, -0.377);
  b.stroke(glow, [0, 0.156, 0.036], [0, -0.203, 0.019], 0.135, 0.077, 'gold');
  b.stroke(glow, [0, 0.13, 0], [0, -0.157, -0.028], 0.108, 0.067, 'a');
  b.blob(glow, -0.038, 0.067, -0.064, 0.018, 0.032, 0.01, 'light');
  const topY = 0.652;
  const top = b.joint(hips, 0, topY, 0);
  b.blob(top, 0, 0, -0.027, fast ? 0.33 : 0.387, fast ? 0.254 : 0.314, 0.387, 'ink');
  const eyes = [-1, 1].map((s) => {
    const ear = giant ? 0.42 : fast ? 0.26 : 0.394;
    const sweep = fast ? 0.59 : 0.096;
    const span = giant ? 0.56 : fast ? 0.31 : 0.409;
    b.stroke(top, [s * 0.153, 0.062, -0.06], [s * span, ear, sweep], 0.142, 0.145, 'ink');
    b.stroke(top, [s * 0.224, 0.128, -0.126], [s * span, ear, sweep], 0.078, 0.076, giant ? 'gold' : 'slate');
    b.stroke(top, [s * 0.16, -0.061, -0.202], [s * 0.531, 0.102, 0.179], 0.172, 0.137, 'ink');
    b.stroke(top, [s * 0.213, -0.057, -0.197], [s * 0.493, -0.266, 0.159], 0.125, 0.133, 'slate');
    b.stroke(top, [s * 0.056, -0.006, -0.391], [s * 0.393, 0.19, -0.152], 0.04, 0.048, 'gold');
    if (giant) {
      // Inward hook above the temple, with a broad mantle under the jaw.
      b.stroke(top,[s*.425,.28,.043],[s*.392,.56,-.085],.087,.076,'gold');
      b.stroke(top,[s*.18,-.285,-.05],[s*.7,-.073,.12],.2,.196,'ink');
      b.stroke(top,[s*.32,-.26,-.212],[s*.628,-.117,-.028],.051,.044,'gold');
      b.stroke(top, [s * 0.231, -0.184, -0.237], [s * 0.356, 0.003, -0.336], 0.064, 0.067, 'light');
    } else if (fast) {
      b.stroke(top,[s*.105,-.109,-.348],[s*.46,-.134,.185],.068,.052,'b');
    }
    const eye = b.joint(top, s * 0.153, -0.031, -0.377);
    eye.rotation.set(0, -s * 0.42, s * 0.39, 'YXZ');
    b.blob(eye, 0, 0, 0, 0.096, 0.045, 0.03, 'a');
    b.blob(eye, -s * 0.02, 0, -0.021, 0.019, 0.034, 0.013, 'light');
    return eye;
  });
  b.stroke(top, [0, 0.052, -0.423], [0, 0.281, -0.234], 0.046, 0.046, 'b');
  let tail: THREE.Object3D | undefined;
  if (fast) {
    b.blob(top,0,-.113,-.343,.135,.087,.166,'ink');
    b.blob(top,0,-.089,-.49,.047,.032,.036,'slate');
    tail=b.joint(body,0,.175,.265);
    b.stroke(tail,[0,0,-.12],[.28,.24,.77],.142,.15,'ink');
    b.stroke(tail,[.19,.14,.49],[.34,.68,.96],.15,.135,'ink');
    b.stroke(tail,[.296,.41,.736],[.25,.701,.954],.093,.1,'b');
  }
  const arm = (sx: number): [THREE.Object3D, THREE.Object3D] => {
    const up = b.joint(top, sx * 0.29, -0.088, 0);
    const fore = b.joint(up, 0, -0.36, 0);
    b.stroke(up, [0, 0.12, 0], [0, -0.525, 0], 0.144, 0.149, 'ink');
    b.stroke(fore, [0, -0.48, 0], [0, 0.146, 0], 0.166, 0.155, 'ink');
    b.blob(fore, 0, -0.235, 0, 0.175, 0.049, 0.169, 'gold');
    b.blob(fore, 0, -0.405, 0, 0.184, 0.175, 0.17, 'b');
    return [up, fore];
  };
  const [armL, foreL] = arm(-1);
  const [armR, foreR] = arm(1);
  const d = drips(b, body, [
    [-0.205, 0.018, -0.157],
    [0.204, 0.009, 0.099],
    [0.062, 0.007, -0.194],
  ]);
  return {
    root, hips, body, top, ...feet, glow, eyes,
    drips: d, hipsY, topY, parts: b.parts,
    kind: { type: 'brute', armL, armR, foreL, foreR, tail },
    fit: 1, lunge: false,
  };
}

/** 墨吐. A crested ink bird with tucked flight feathers and a luminous throat. */
function buildSpitter(): Rig {
  const b = new RigBuilder();
  const root = new THREE.Object3D();
  const hipsY = 0.41;
  const hips = b.joint(root, 0, hipsY, 0);
  const feet = legs(b, hips, 0.135, 0.202, 0.19, 0.061);
  const body = b.joint(hips, 0, 0, 0);
  b.stroke(body, [0, -0.065, 0.068], [0, 1.151, -0.137], 0.33, 0.326, 'ink');
  const tail = b.joint(body, 0, 0.34, 0.21);
  b.stroke(tail, [0, -0.03, -0.16], [0, 0.04, 0.79], 0.17, 0.105, 'ink', 'y');

  const wings = [-1, 1].map((s) => {
    b.stroke(tail, [s * 0.076, 0, -0.07], [s * 0.255, -0.106, 0.625], 0.104, 0.066, 'ink', 'y');
    b.stroke(tail,[s*.028,.059,.052],[s*.164,.045,.725],.06,.043,'slate','y');
    const wing = b.joint(body, s * 0.206, 0.492, -0.054);
    // The tips separate as the wing lifts, while the coverts stay buried in the shoulder.
    b.stroke(wing, [0, 0.016, -0.044], [s * 0.16, -0.557, 0.443], 0.158, 0.08, 'ink', 'x');
    b.stroke(wing, [0, 0.074, -0.082], [s * 0.224, -0.411, 0.596], 0.174, 0.096, 'ink', 'x');
    b.stroke(wing, [0, 0.132, -0.034], [s * 0.25, -0.213, 0.602], 0.158, 0.104, 'ink', 'x');
    b.stroke(wing, [s * 0.045, 0.095, -0.038], [s * 0.212, -0.26, 0.325], 0.148, 0.084, 'slate', 'x');
    b.stroke(wing, [s * 0.124, 0.058, -0.056], [s * 0.218, -0.235, 0.28], 0.063, 0.053, 'ink', 'x');
    b.stroke(wing, [s * 0.109, 0.031, -0.097], [s * 0.201, -0.157, 0.26], 0.038, 0.038, 'gold', 'x');
    b.stroke(wing, [0, 0.149, -0.062], [s * 0.219, -0.066, 0.324], 0.109, 0.114, 'ink', 'x');
    b.stroke(wing,[s*.23,-.14,.185],[s*.274,-.422,.58],.048,.032,'b','x');
    // The bib sweeps behind the breast, framing the glowing throat.
    b.stroke(body, [s * 0.156, 0.657, -0.137], [s * 0.107, 0.15, -0.298], 0.108, 0.087, 'slate');
    b.stroke(body, [s * 0.195, 0.582, -0.209], [0, 0.257, -0.319], 0.024, 0.036, 'gold');
    return wing;
  });

  const topY = 0.69;
  const top = b.joint(hips, 0, topY, -0.064);
  const neck = b.joint(top, 0, 0, 0);
  neck.rotation.x = NECK;
  b.stroke(neck, [0, 0.227, 0], [0, -0.594, -0.028], 0.187, 0.184, 'ink');
  const glow = b.joint(neck, 0, -0.105, 0.146);
  b.stroke(glow, [0, -0.126, 0], [0, 0.2, 0.064], 0.095, 0.069, 'gold');
  b.stroke(glow, [0, -0.108, 0.039], [0, 0.164, 0.096], 0.078, 0.054, 'a');
  b.blob(glow, -0.023, -0.064, 0.095, 0.015, 0.026, 0.009, 'light');
  const head = b.joint(neck, 0, -0.444, 0);
  head.rotation.x = -NECK;
  b.blob(head, 0, 0.018, -0.028, 0.24, 0.201, 0.246, 'ink');
  const crest = b.joint(head, 0, 0.135, 0);
  b.stroke(crest, [0, -0.021, -0.123], [0, 0.232, 0.487], 0.093, 0.082, 'ink', 'y');
  b.stroke(crest, [0, 0.024, -0.115], [0, 0.213, 0.347], 0.038, 0.062, 'a', 'y');
  const eyes = [-1, 1].map((s) => {
    b.stroke(crest, [s * 0.071, -0.063, -0.095], [s * 0.323, 0.185, 0.305], 0.111, 0.086, 'ink');
    b.stroke(crest, [s * 0.111, -0.007, -0.104], [s * 0.291, 0.156, 0.207], 0.058, 0.058, 'slate');
    b.stroke(head, [s * 0.121, 0.031, -0.131], [s * 0.347, -0.058, 0.235], 0.11, 0.073, 'ink', 'y');
    b.stroke(head, [s * 0.115, -0.034, -0.154], [s * 0.259, -0.201, 0.139], 0.082, 0.066, 'slate');
    b.stroke(head, [s * 0.041, 0.049, -0.26], [s * 0.266, 0.144, -0.119], 0.025, 0.02, 'gold');
    const eye = b.joint(head, s * 0.111, 0.012, -0.236);
    eye.rotation.set(0, -s * 0.51, s * 0.29, 'YXZ');
    b.blob(eye, 0, 0, 0, 0.068, 0.031, 0.02, 'a');
    b.blob(eye, -s * 0.013, 0.002, -0.015, 0.019, 0.025, 0.011, 'light');
    return eye;
  });
  b.stroke(head, [0, 0.071, -0.262], [0, 0.212, -0.154], 0.034, 0.03, 'a');
  b.stroke(head, [0, -0.047, -0.174], [0, -0.122, -0.525], 0.074, 0.048, 'gold', 'y');
  const jaw = b.joint(head, 0, -0.096, -0.192);
  b.stroke(jaw, [0, 0, 0], [0, -0.027, -0.295], 0.058, 0.031, 'b', 'y');
  return {
    root, hips, body, top, ...feet, glow, eyes,
    drips: drips(b, body, [[-0.069, -0.001, 0.036], [0.098, 0.026, 0.13]]),
    hipsY, topY, parts: b.parts,
    kind: { type: 'spitter', neck, head, jaw, wings, crest, tail },
    fit: 1, lunge: false,
  };
}

/** Eases 0..1 in and out. */
const ease = (x: number): number => {
  const c = Math.min(1, Math.max(0, x));
  return c * c * (3 - 2 * c);
};

function pose(r: Rig, p: Pose, fit = r.fit): void {
  const s = Math.sin(p.walk);
  const w = p.stride;
  const brute = r.kind.type === 'brute';
  for (const j of [r.legL, r.legR, r.shinL, r.shinR, r.body, r.top]) j.rotation.set(0, 0, 0);
  // Bend each knee during recovery, then set the lower foot flat on the ground.
  const step = Math.cos(p.walk);
  r.legL.rotation.x = s * (brute ? 0.6 : 0.75) * w;
  r.legR.rotation.x = -s * (brute ? 0.6 : 0.75) * w;
  r.shinL.rotation.x = -(0.06 + 0.96 * Math.max(0, step)) * w;
  r.shinR.rotation.x = -(0.06 + 0.96 * Math.max(0, -step)) * w;
  const left = r.legL.rotation.x + r.shinL.rotation.x;
  const right = r.legR.rotation.x + r.shinR.rotation.x;
  r.footL.rotation.x = -left - 0.25 * Math.max(0, step) * w;
  r.footR.rotation.x = -right - 0.25 * Math.max(0, -step) * w;
  r.hips.position.y = r.hipsY + r.shinL.position.y * (1 - Math.cos(r.legL.rotation.x))
    + r.footL.position.y * (1 - Math.max(Math.cos(left), Math.cos(right)));
  r.body.rotation.z = s * (brute ? 0.12 : 0.08) * w;
  r.body.rotation.x = -(brute ? 0.08 : 0.14) * w;
  // at rest it slumps and breathes
  const breath = Math.sin(p.t * 2.2 + p.x);
  let sy = (brute ? 0.96 : 1) + 0.035 * breath;
  let sxz = (brute ? 1.03 : 1) - 0.02 * breath;
  let glow = 1;
  let eyes = 1;

  if (r.kind.type === 'brute' && r.lunge) {
    const k = r.kind;
    // a weasel: crouches flat and wide, then springs out long and low, forelimbs reaching
    let crouch = 0;
    let reach = 0;
    if (p.attack >= 0) {
      const a = p.attack;
      crouch = a < 0.42 ? ease(a / 0.42) : 0;
      reach = a < 0.42 ? 0 : Math.max(0, 1 - Math.max(0, a - 0.75) / 0.25);
    }
    sy *= 1 - 0.35 * crouch - 0.3 * reach;
    if (k.tail) k.tail.rotation.set(.12*breath-.35*crouch+.53*reach,
      .51+.26*Math.sin(p.t*2.8+p.x)+.32*s*w, .09*breath);
    sxz *= 1 + 0.18 * crouch;
    r.body.rotation.x += -0.25 * crouch - 0.85 * reach;
    glow = 1 + 0.5 * crouch;
    eyes = 1 + 0.5 * crouch;
    for (const [arm, fore, side] of [
      [k.armL, k.foreL, -1],
      [k.armR, k.foreR, 1],
    ] as const) {
      arm.scale.setScalar(Math.max(0.001, reach * 0.8));
      arm.rotation.set(1.5 * reach, 0, side * 0.25);
      fore.rotation.set(0.2 * reach, 0, 0);
    }
  } else if (r.kind.type === 'brute') {
    const k = r.kind;
    // arms only exist to strike: they grow out of the sides, go up, slam down and sink back
    let up = 0;
    let slam = 0;
    if (p.attack >= 0) {
      const a = p.attack;
      up = a < 0.55 ? ease(a / 0.55) : Math.max(0, 1 - (a - 0.55) / 0.15);
      slam = a < 0.55 ? 0 : Math.max(0, 1 - (a - 0.7) / 0.3);
    }
    const grow = p.air ? 0.5 : Math.max(up, slam);
    sy *= 1 + 0.32 * up - 0.15 * slam;
    sxz *= 1 - 0.13 * up + 0.12 * slam;
    glow = 1 + 0.6 * up;
    eyes = 1 + 0.4 * up;
    for (const [arm, fore, side] of [
      [k.armL, k.foreL, -1],
      [k.armR, k.foreR, 1],
    ] as const) {
      arm.scale.setScalar(Math.max(0.001, grow));
      arm.rotation.set(up * 2.8 + slam * 1.1 + (p.air ? 2.2 : 0), 0, side * (0.3 + 0.2 * up));
      fore.rotation.set(up * 0.5 - slam * 0.2, 0, 0);
    }
    r.body.rotation.x += -slam * 0.3;
  } else {
    const k = r.kind;
    // rear back, the throat swelling and brightening, then throw the head forward to spit
    const a = p.attack;
    // Pass through level with the bill open when the shot leaves at phase 0.45.
    const release = ease((a - 0.34) / 0.22);
    const back = ease(a / 0.34) * (1 - release);
    const fling = release * (1 - ease((a - 0.56) / 0.44));
    const swing = Math.sin(2 * p.walk - 0.5) * w;
    const neck = NECK + 0.044 * Math.sin(p.t * 1.7 + p.z) + back * 0.47 - fling * 0.45;
    k.neck.rotation.set(neck, 0, 0);
    k.head.rotation.set(-neck + back * 0.26 - fling * 0.12 + swing * 0.044, 0, 0);
    k.jaw.rotation.x = -0.16 * back - 0.51 * fling;
    k.crest.rotation.x = 0.064 * breath + 0.114 * swing + 0.22 * fling;
    k.tail.rotation.set(0.073 * breath - 0.116 * swing + 0.3 * back, 0.155 * s * w, 0);
    const spread = 0.026 * (1 + breath) + 0.105 * w + 0.51 * back + 0.31 * fling + (p.air ? 0.71 : 0);
    for (let i = 0; i < k.wings.length; i++) {
      const side = i === 0 ? -1 : 1;
      k.wings[i]!.rotation.set(-0.19 * back + 0.063 * swing, side * spread, side * spread * 0.43);
    }
    r.body.rotation.x += back * 0.15 - fling * 0.17;
    glow = 1 + 0.72 * back + 0.18 * fling;
    eyes = 1 + 0.24 * back;
  }

  if (p.hurt > 0) {
    // Elastic squash-and-stretch on impact: flattens sharply then rebounds like living ink.
    const impact = Math.sin(p.hurt * Math.PI);
    const rebound = Math.sin(p.hurt * Math.PI * 2.2) * p.hurt * 0.12;
    r.body.rotation.x += p.hurt * 0.42;
    r.body.rotation.z += p.hurt * (brute ? 0.16 : 0.36);
    sy *= 1 - 0.26 * impact + rebound;
    sxz *= 1 + 0.24 * impact - rebound * 0.8;
  }
  if (p.air) {
    r.legL.rotation.x = r.legR.rotation.x = 0.9;
    r.shinL.rotation.x = r.shinR.rotation.x = -1.3;
    r.footL.rotation.x = r.footR.rotation.x = 0.1;
    r.hips.position.y = r.hipsY;
    sy *= 1.08;
    sxz *= 0.94;
  }

  r.body.scale.set(sxz, sy, sxz);
  // what rides on top follows the body's height and roll without being squashed
  r.top.position.set(0, r.topY * sy, brute ? 0 : -0.064 * sxz).applyQuaternion(r.body.quaternion);
  r.top.rotation.copy(r.body.rotation);
  // Scale the marking and both pupils around their local sockets.
  r.glow.userData.base ??= r.glow.scale.clone();
  r.glow.scale.copy(r.glow.userData.base as THREE.Vector3).multiplyScalar(glow);
  for (const e of r.eyes) {
    e.userData.base ??= e.scale.clone();
    e.scale.copy(e.userData.base as THREE.Vector3).multiplyScalar(eyes);
  }
  // drips slide down, fall away and grow back
  r.drips.forEach((d, i) => {
    const phase = p.t * 0.7 + i * 0.37 + p.x * 0.1;
    const f = phase - Math.floor(phase);
    d.position.y = (d.userData.base as number) - f * 0.14;
    d.scale.setScalar(f < 0.85 ? 0.6 + 0.5 * f : Math.max(0.001, (1 - f) * 6));
  });

  r.root.position.set(p.x, p.y, p.z);
  r.root.rotation.set(-(p.roll ?? 0), p.yaw, 0, 'YXZ');
  if (p.roll) {
    const radius = r.hipsY * fit;
    r.root.position.y += radius * (1 - Math.cos(p.roll));
    r.root.translateZ(radius * Math.sin(p.roll));
  }
  if (p.dying >= 0) {
    // melt into a puddle: sink and spread
    const d = Math.min(1, p.dying);
    r.root.scale.set(1 + 0.8 * d, Math.max(0.05, 1 - 0.95 * d), 1 + 0.8 * d);
  } else r.root.scale.set(1, 1, 1);
  r.root.scale.multiplyScalar(fit);
  if (p.rest && p.dying < 0) {
    const { sitting, lying, groundPitch, groundRoll } = p.rest;
    const blend = sitting + lying;
    r.legL.rotation.x += 1.35 * sitting;
    r.legR.rotation.x += 1.35 * sitting;
    r.shinL.rotation.x -= 0.65 * sitting;
    r.shinR.rotation.x -= 0.65 * sitting;
    r.hips.position.y -= r.hipsY * 0.65 * sitting;
    r.body.scale.y *= 1 - 0.16 * sitting;
    r.top.position.y *= 1 - 0.16 * sitting;
    r.root.rotation.x += groundPitch * blend + 0.16 * sitting + Math.PI * 0.49 * lying;
    r.root.rotation.z += groundRoll * blend;
    // Rest the rounded back on the surface as the feet swing forward.
    r.root.position.y += 0.43 * fit * lying;
  }
}

const INK = color('ink');
/** Spread synchronous SkeletonUtils clones across frames so large hordes never hitch on arrival. */
const MAX_ANIMAL_CLONES_PER_FRAME = 1;
const MAX_VAT_BAKES_PER_FRAME = 1;
/** Cap simultaneous skinned InkAnimal draw calls; distant/excess monsters use GPU-instanced VAT batches. */
const MAX_ANIMALS_DRAWN = 10;
const SKINNED_DETAIL_DIST_SQ = 26 * 26;
const ANIMAL_DETAIL_DIST_SQ = 75 * 75;
const ANIMAL_SHADOW_DIST_SQ = 38 * 38;

/** Every monster of a group, drawn via skinned meshes up close and GPU-instanced VAT batches in hordes/distance. */
export class MonsterFigures {
  private readonly rigs = new Map<string, Rig>();
  private ink?: THREE.ShaderMaterial;
  private animalInk?: THREE.ShaderMaterial;
  private figures?: FigureRenderer;
  private readonly animals = new Map<InkAnimalKey, { instances: InkAnimal[]; used: number }>();
  private readonly vatBatches = new Map<InkAnimalKey, VatCrowdBatch>();
  private animalClones = 0;
  private vatBakes = 0;
  private animalsUsed = 0;

  constructor(
    private readonly parent: THREE.Object3D,
    private readonly material: THREE.Material,
  ) {}

  private rig(def: EnemyDef): Rig {
    let r = this.rigs.get(def.key);
    if (!r) {
      r = monsterRig(def);
      this.rigs.set(def.key, r);
    }
    return r;
  }

  begin(): void {
    this.animalClones = 0;
    this.vatBakes = 0;
    this.animalsUsed = 0;
    for (const pool of this.animals.values()) pool.used = 0;
    for (const batch of this.vatBatches.values()) batch.begin();
    this.figures?.begin();
  }

  draw(def: EnemyDef, p: Pose, distanceSquared = 0): InkAnimal | undefined {
    const nativeModel = isInkAnimal(def.key);
    if (nativeModel) {
      const source = animalTemplate(def.key);
      if (source) {
        const activeCombat = p.attack >= 0 || p.hurt > 0 || p.dying >= 0;
        const useSkinned =
          p.nativeOnly ||
          (this.animalsUsed < MAX_ANIMALS_DRAWN &&
            (distanceSquared <= SKINNED_DETAIL_DIST_SQ || (activeCombat && distanceSquared <= ANIMAL_DETAIL_DIST_SQ)));
        if (useSkinned) {
          let pool = this.animals.get(def.key);
          if (!pool) {
            pool = { instances: [], used: 0 };
            this.animals.set(def.key, pool);
          }
          let animal = pool.instances[pool.used];
          if (!animal && this.animalClones < MAX_ANIMAL_CLONES_PER_FRAME) {
            this.animalClones++;
            animal = new InkAnimal(def.key, source,
              // A player's own body keeps the material its owner passed in.
              p.worldActor === undefined ? this.material : (this.animalInk ??= makeInkAnimalMaterial()), { inked: true });
            pool.instances.push(animal);
            this.parent.add(animal.root);
          }
          if (animal) {
            pool.used++;
            this.animalsUsed++;
            animal.setShadow(distanceSquared <= ANIMAL_SHADOW_DIST_SQ);
            if (p.localEyes) animal.firstPersonAnchor();
            animal.pose({ ...p, nativeOnly: true }, (p.height ?? def.height) * (p.emergence ?? 1), undefined, distanceSquared);
            return animal;
          }
        } else {
          // Distant or excess horde member: draw via single-draw-call GPU-instanced VAT batch.
          let batch = this.vatBatches.get(def.key);
          if (!batch && this.vatBakes < MAX_VAT_BAKES_PER_FRAME) {
            this.vatBakes++;
            const template = bakeVatTemplate(def.key, source);
            if (template) {
              batch = new VatCrowdBatch(this.parent, template);
              this.vatBatches.set(def.key, batch);
            }
          }
          if (batch) {
            const clipIndex: 0 | 1 | 2 = p.stride > 0.8 ? 2 : p.stride > 0.1 ? 1 : 0;
            const phase = clipIndex === 0 ? p.t / batch.template.clipDurations[0] : p.walk / (2 * Math.PI);
            batch.add(
              p.x,
              p.y,
              p.z,
              p.yaw,
              (p.height ?? def.height) * (p.emergence ?? 1),
              clipIndex,
              phase,
              p.flash ? 1 : 0,
              p.dying,
            );
            return;
          }
        }
      }
    }
    if (p.nativeOnly) return;
    const r = this.rig(def);
    const fit = r.fit * ((p.height ?? def.height) / def.height);
    if (!nativeModel) {
      pose(r, p, fit);
    } else {
      // Imported creatures use this static proxy outside the native model budget.
      r.root.position.set(p.x, p.y, p.z);
      r.root.rotation.set(0, p.yaw, 0);
      r.root.scale.setScalar(fit);
    }
    r.root.scale.multiplyScalar(p.emergence ?? 1);
    r.root.updateMatrixWorld(true);
    const a = p.colors[0] ?? INK;
    const b = p.colors[1] ?? a;
    this.ink ??= makeInkCreatureMaterial();
    this.figures ??= new FigureRenderer(this.parent, this.ink);
    this.figures.add(r.parts, (part) => {
      if (p.flash) return a;
      const paint = part.paint as Paint;
      if (p.washing && paint === 'ink' && part.node.matrixWorld.elements[13]! >
          p.y + (p.height ?? def.height) * (p.emergence ?? 1) ** 2) return color('slateTile');
      return paint === 'ink' ? INK : paint === 'a' ? a : paint === 'b' ? b : trim[paint];
    }, p.flash ? undefined : surface);
  }

  end(): void {
    for (const { instances, used } of this.animals.values())
      for (let i = used; i < instances.length; i++) instances[i]!.root.visible = false;
    for (const batch of this.vatBatches.values()) batch.end();
    this.figures?.end();
  }

  dispose(): void {
    for (const { instances } of this.animals.values()) for (const animal of instances) animal.dispose();
    for (const batch of this.vatBatches.values()) batch.dispose();
    this.vatBatches.clear();
    this.figures?.dispose();
    this.ink?.dispose();
    this.animalInk?.dispose();
  }
}

/** A monster's rig, fitted to its collision height. Exported for tests. */
export function monsterRig(def: EnemyDef): Rig {
  const r = def.attack.kind === 'spit' ? buildSpitter() : buildBrute(def.key);
  if (r.kind.type === 'brute') {
    // Static stand-ins skip posing, including the retract animation.
    r.kind.armL.scale.setScalar(0.001);
    r.kind.armR.scale.setScalar(0.001);
  }
  r.lunge = def.attack.kind === 'lunge';
  r.fit = def.height / rigTop(r.root, r.parts);
  return r;
}

/** Pose a rig and measure its top, for tests: how tall the drawing stands in this pose. */
export function posedTop(r: Rig, p: Pose): number {
  pose(r, p);
  const fit = r.fit;
  r.root.position.set(0, 0, 0);
  return rigTop(r.root, r.parts) * fit;
}
