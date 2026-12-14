import type { Vector3 } from 'three';
import type { strokeMotion } from '@/content/attack-motion';
import { color } from '@/content/palette';
import { isAlternate, isHeavy, type ModelKey, type MoveVariant } from '@/content/role-combat';

type Point = readonly [number, number, number];
type Curve = readonly [Point, Point, Point, Point];
interface Blade {
  path: Curve;
  life: number;
  /** Separation of the heel and cutting edge of the blade. */
  heel: number;
}

// Cubic paths in the attacker's right/up/forward frame. The end of each stroke follows
// the model's weapon through contact while the hilt side trails the cutting edge.
const blades = {
  'inkbloom/Yanzhou': { path: [[0.78,0.21,0.89],[0.57,0.44,1.36],[-0.34,-0.32,1.58],[-0.76,-0.32,0.97]], life: 0.24, heel: 0.053 },
  yongchao: { path: [[-0.85,-0.56,0.8],[-0.47,-0.43,1.45],[0.38,0.1,1.56],[0.76,0.12,0.93]], life: 0.28, heel: 0.086 },
  rogue: { path: [[0.76,0.08,0.85],[0.50,0.19,1.30],[-0.28,-0.18,1.60],[-0.68,-0.41,1.04]], life: 0.19, heel: 0.036 },
  barbarian: { path: [[0.44,0.60,1.04],[0.64,0.18,1.48],[-0.12,-0.65,1.67],[-0.34,-0.54,0.81]], life: 0.32, heel: 0.125 },
  knight: { path: [[0.94,-0.28,0.85],[0.57,0.29,1.47],[-0.56,0.29,1.55],[-0.94,-0.18,0.93]], life: 0.25, heel: 0.066 },
  'rogue-hooded': { path: [[-0.68,-0.48,0.76],[-0.28,-0.42,1.36],[0.42,-0.24,1.47],[0.51,0.24,1.18]], life: 0.19, heel: 0.048 },
  'rpg/Warrior': { path: [[0.96,0.35,0.85],[0.48,0.43,1.56],[-0.31,-0.32,1.56],[-1.02,-0.25,0.88]], life: 0.27, heel: 0.09 },
  staff: { path: [[0.48,0.35,0.78],[0.42,0.14,1.23],[0.13,-0.28,1.63],[-0.22,-0.30,1.42]], life: 0.24, heel: 0.052 },
} satisfies Record<string, Blade>;

/** Orient the trails with the view, centred on the visible item when the rig is available. */
export function chargePoint(out: Vector3, motion: ReturnType<typeof strokeMotion>, side: number,
  t: number, fraction: number, clock: number, anchored = false, model?: ModelKey): Vector3 {
  const size = 0.085 + 0.12 * fraction;
  const wave = Math.sin(Math.PI * t);
  switch (motion.shape) {
    case 'arrow':
      if (model === 'archer') {
        // The heroes have a hand socket, independent of the Ranger's animated bow bones.
        const spread = side * (0.23 + 0.23 * fraction) * wave;
        out.set(spread * 0.15, spread, 0.055 - t * (0.19 + 0.32 * fraction));
        if (!anchored) out.set(out.x + 0.26, out.y - 0.17, out.z + 0.95);
        return out;
      }
      // The limbs stay out front while the nock moves towards the drawing hand.
      return out.set(0.26 + 0.08*t, -0.17 + side*(1-t)*size, 0.95 - t*(0.09 + fraction*0.34));
    case 'jab':
    case 'daggers': {
      if (anchored) return out.set(side*(0.05 + size*0.32*wave), 0.055 - 0.11*t, size*(0.5-t));
      const x = motion.shape === 'jab' ? 0.30 : side*0.29;
      return out.set(x + side*(0.04 + size*0.32*wave), -0.21 - 0.11*t, 0.91 - t*(0.10 + size));
    }
    case 'spell':
    case 'bolt': {
      const a = clock*4 + (side < 0 ? Math.PI : 0) + t*2.45;
      const electric = motion.shape === 'bolt';
      const radius = model === 'inkbloom/Zhutang' ? size * (1 + 0.29 * Math.cos(a * 6))
        : electric ? size*(0.72 + 0.55*t + 0.26*Math.cos(t*8*Math.PI)) : size*1.3;
      out.set(Math.cos(a)*radius, Math.sin(a)*radius*0.83, size*(t-0.5));
      if (!anchored) out.set(out.x + 0.29, out.y - 0.22, out.z + 0.82);
      return out;
    }
    default: {
      const edge = (t-0.5)*size*2;
      out.set(edge*Math.cos(motion.tilt), edge*Math.sin(motion.tilt) + side*size*0.26*wave, wave*size*0.46);
      if (!anchored) out.set(out.x + 0.30, out.y - 0.22, out.z + 0.82);
      return out;
    }
  }
}

export interface StrokePen {
  from(x: number, y: number, z: number): Vector3;
  add(sample: (t: number) => Vector3, tint: number, width: number, life: number, delay?: number, segments?: number): void;
}

/** The brush first cuts diagonally, curls back through the palm, then traces a wide seal. */
export function brushRelease({ from, add }: StrokePen, variant: MoveVariant | undefined, tint: number, width: number) {
  const pearl = color('cream');
  if (isHeavy(variant)) {
    // A broad sweep with a foreshortened rim, never a filled disc across the target.
    const sweep = (t: number, inset: number) => {
      const angle = (0.5 - t) * 2.78;
      const pressure = Math.sin(t * Math.PI);
      const r = 1.56 + 0.42 * pressure - inset;
      return from(Math.sin(angle) * r, -0.43 + 0.18 * Math.cos(Math.PI * t) - 0.17 * pressure + 0.41 * inset,
        Math.cos(angle) * r);
    };
    add(t => sweep(t, 0), tint, width, 0.34);
    add(t => sweep(0.03 + 0.94 * t, 0.115), pearl, width * 0.24, 0.30, 0.018);
    add(t => sweep(0.14 + 0.76 * t, 0.35), color('sky'), width * 0.37, 0.31, 0.051);
    // Rising and falling peaks behind the stroke echo the mountain on the seal.
    add(t => {
      const peak = Math.sin(Math.PI * t) * (0.35 + 0.14 * Math.cos(6 * Math.PI * t));
      return from(1.35 - 2.7 * t, -0.67 + peak, 1.25 + 0.34 * Math.sin(Math.PI * t));
    }, tint, width * 0.37, 0.31, 0.034);
  } else if (variant === 'follow') {
    // Two converging bristle tracks and an open loop just beyond the outstretched hand.
    for (const side of [-1, 1]) {
      add(t => from(-0.31 * (1 - t) + side * (0.025 + 0.093 * Math.sin(Math.PI * t)),
        -0.32 + 0.19 * t + side * 0.047, 0.45 + 1.3 * t),
        side === 1 ? tint : pearl, width * (side === 1 ? 0.74 : 0.31), 0.19, 0, 12);
    }
    add(t => {
      const angle = -0.85 + 5.42 * t;
      const r = 0.15 + 0.25 * t;
      return from(Math.sin(angle) * r, -0.15 + Math.cos(angle) * r, 1.46 + 0.41 * t);
    }, tint, width * 0.63, 0.23, 0.016);
  } else {
    bladeRelease({ from, add }, 'inkbloom/Yanzhou', tint, width, false, false);
  }
}

/** Short, staggered echoes follow a thrust, a returning slash or two crossing strokes. */
export function shadowRelease({ from, add }: StrokePen, variant: MoveVariant | undefined, width: number) {
  const heavy = isHeavy(variant);
  const thrust = !heavy && variant !== 'follow';
  const reach = heavy ? 0.79 : 0.57;
  const slash = (side: number, t: number, offset: number) => {
    const arch = Math.sin(Math.PI * t);
    if (thrust) return from((0.31 + offset) * (1 - t), -0.27 + 0.18 * t - offset * arch, 0.49 + 1.34 * t);
    return from(side * (2 * t - 1) * reach, -0.48 + 0.66 * t - offset + 0.043 * arch,
      0.82 + 0.67 * arch - offset);
  };
  const draw = (side: number, delay: number) => {
    add(t => slash(side, t, 0), color('purple'), width, 0.16, delay, 14);
    add(t => slash(side, 0.04 + 0.91 * t, 0.086), color('sky'), width * 0.46, 0.17, delay + 0.021, 14);
    add(t => slash(side, 0.14 + 0.72 * t, 0.16), color('blue'), width * 0.26, 0.18, delay + 0.042, 10);
  };
  draw(1, 0);
  if (heavy) draw(-1, 0.046);
}

export function bladeRelease(pen: StrokePen, model: ModelKey, tint: number, width: number, heavy: boolean, reverse: boolean): void {
  const blade: Blade = model === 'rpg/Cleric' || model === 'rpg/Wizard' ? blades.staff
    : blades[model as keyof typeof blades];
  const [a,b,c,d] = blade.path;
  const hand = reverse ? -1 : 1;
  const sample = (t: number, offset: number) => {
    const u = 1 - t, p = u*u*u, q = 3*u*u*t, r = 3*u*t*t, s = t*t*t;
    const bulge = Math.sin(Math.PI*t) * offset;
    return pen.from(hand*(p*a[0]+q*b[0]+r*c[0]+s*d[0]), p*a[1]+q*b[1]+r*c[1]+s*d[1]+bulge,
      p*a[2]+q*b[2]+r*c[2]+s*d[2]-bulge*0.6);
  };
  pen.add(t => sample(t, 0), tint, width, blade.life);
  pen.add(t => sample(0.03 + 0.92*t, blade.heel), color('cream'), width*0.31, blade.life*0.93, 0.012);
  if (heavy || model === 'barbarian' || model === 'rpg/Warrior')
    pen.add(t => sample(0.12 + 0.82*t, -blade.heel), tint, width*0.38, blade.life, 0.035);
}

/** Hit accents are centred on the confirmed contact. Each is oriented in the strike plane. */
export function contactMark(pen: StrokePen, model: ModelKey, variant: MoveVariant | undefined, tint: number, heavy: boolean): void {
  const {from, add} = pen;
  const size = heavy ? 0.77 : 0.48, cream = color('cream');
  const arc = (start: number, span: number, radius: number, squash: number, delay = 0) =>
    add(t => {
      const a = start + t*span, r = size*radius*(0.6 + 0.4*t);
      return from(Math.cos(a)*r, Math.sin(a)*r*squash, -0.06-t*0.06);
    }, tint, heavy ? 0.042 : 0.031, 0.24, delay);
  const chip = (dx: number, dy: number, dz: number, fall = 0, delay = 0) =>
    add(t => from(size*dx*t, size*(dy*t-fall*t*t), size*dz*t), delay ? cream : tint,
      heavy ? 0.045 : 0.031, 0.19 + delay, delay);
  switch (model) {
    case 'inkbloom/Yanzhou':
      if (heavy) {
        arc(0.18, 2.65, 0.87, 0.48);
        arc(3.32, 2.65, 0.87, 0.48, 0.012);
      } else if (variant === 'follow') {
        chip(-0.53, 0.39, 0.8); chip(0.42, -0.24, 0.84, 0.12, 0.017);
      } else {
        chip(-0.94, -0.45, -0.12); chip(-0.49, -0.72, -0.14, 0.06, 0.019);
      }
      break;
    case 'rogue':
      chip(-0.92,-0.41,-0.15); chip(0.55,0.27,-0.25,0,0.015); chip(-0.45,-0.39,-0.18,0,0.032); break;
    case 'barbarian':
      for (const x of [-0.82,-0.4,0.32,0.74]) chip(x,1.1-Math.abs(x)*0.32,-0.33,0.75,Math.abs(x)*0.04);
      chip(0.12,-0.75,-0.12); break;
    case 'knight':
      arc(0.1,2.9,0.92,0.55); arc(Math.PI,2.7,0.74,0.55,0.025); chip(-0.9,0.08,-0.24); break;
    case 'animated/BaseCharacter':
      arc(0,2*Math.PI,0.81,0.87); arc(0.6,Math.PI*1.65,1.14,0.87,0.045); break;
    case 'assassin':
      for (const side of [-1, 1]) add(t => from(side * 0.17 * t, side * 0.27 * t, 0.32 * t),
        side > 0 ? color('purple') : color('sky'), 0.029, 0.14, 0, 4);
      break;
    case 'archer':
      for (const side of [-1, 1]) add(t => from(side * 0.16 * t, 0.04 * t, -0.46 * t),
        side > 0 ? color('teal') : color('yellow'), 0.023, 0.14, 0, 4);
      break;
    case 'rpg/Ranger':
      for (const side of [-1,1]) { chip(side*0.32,0.22,-1); chip(side*0.19,-0.12,-0.65,0.12,0.03); }
      break;
    case 'inkbloom/Zhutang':
      // A field may report several contacts. Only its single release draws the flower.
      for (const side of [-1, 1]) {
        add(t => from(side * t * 0.18, 0.31 * t - 0.14 * t * t, -0.09 * t),
          side > 0 ? color('yellow') : color('pink'), 0.032, 0.17, 0, 6);
      }
      break;
    case 'feiling':
    case 'mage':
      for (let i=0; i<3; i++) {
        const a=i*Math.PI*2/3;
        add(t => {const kink=0.22*Math.sin(t*2*Math.PI); return from(size*(Math.cos(a)*t-Math.sin(a)*kink),
          size*(Math.sin(a)*t+Math.cos(a)*kink),-0.2*t);}, i ? tint : cream, 0.039, 0.20);
      } break;
    case 'yongchao':
    case 'rogue-hooded':
      arc(3.55,1.48,1.1,0.73); chip(0.66,0.76,-0.2); chip(0.21,0.48,-0.4,0,0.027); break;
    case 'rpg/Rogue': {
      const sign = variant === 'follow' || heavy ? -1 : 1;
      for (const side of [-1,1]) add(t=>from(sign*size*(t-0.65),size*(0.48*t+0.12*side),-0.15*t),
        side>0 ? cream : tint,0.028,0.17,side>0 ? 0.027 : 0);
      break;
    }
    case 'rpg/Warrior': {
      const hand = variant === 'follow' || heavy ? -1 : 1;
      chip(-hand,-0.48,-0.16); chip(hand*0.68,0.32,-0.29,0,0.018);
      arc(hand>0 ? 2.8 : -0.6,1.25,0.9,0.8,0.03); break;
    }
    case 'rpg/Cleric':
    case 'rpg/Wizard': {
      const spell = (model === 'rpg/Cleric') === isAlternate(variant);
      if (spell) {
        const petals = model === 'rpg/Cleric' ? 4 : 3;
        for (let i=0;i<petals;i++) arc(i*Math.PI*2/petals,Math.PI*2/petals*0.88,1,1,i*0.012);
      } else { arc(0.4,Math.PI*1.65,0.66,0.7); chip(-0.42,-0.72,-0.2); chip(0.38,0.62,-0.24,0.2,0.025); }
      break;
    }
  }
}
