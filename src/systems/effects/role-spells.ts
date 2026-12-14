import { Vector3 } from 'three';
import { color } from '@/content/palette';
import { roleArea } from '@/content/role-area';
import { isHeavy, type MoveVariant } from '@/content/role-combat';
import type { StrokePen } from './role-stroke-patterns';

const tau = Math.PI * 2;
const cream = color('cream'), sky = color('sky'), purple = color('purple');
type Draw = StrokePen['add'];

/** Irregular corners stay fixed in the world through the flash, including on secondary arcs. */
export function lightning(add: Draw, start: Vector3, end: Vector3, right: Vector3, up: Vector3, heavy: boolean) {
  const size = Math.min(start.distanceTo(end) * 0.07, heavy ? 0.64 : 0.38);
  const knots = Array.from({ length: 15 }, (_, i) => {
    const t = i / 14, r = size * Math.sin(Math.PI * t);
    return start.clone().lerp(end, t).addScaledVector(right, Math.sin(i * 2.68) * r)
      .addScaledVector(up, Math.cos(i * 4.2) * r);
  });
  const bolt = (t: number) => {
    const k = t * 14, i = Math.min(13, Math.floor(k));
    return knots[i]!.clone().lerp(knots[i+1]!, k-i);
  };
  add(bolt, sky, heavy ? 0.078 : 0.052, 0.26);
  add(t => bolt(t).addScaledVector(up, 0.04 * Math.sin(t * Math.PI)), cream, 0.025, 0.20);
  for (const sign of [-1, 1]) {
    const base = knots[sign < 0 ? 4 : 8]!;
    add(t => base.clone().lerp(end, t * 0.32).addScaledVector(right, sign * size * (1.55*t + Math.sin(11*t)*0.32))
      .addScaledVector(up, -size*t), purple, 0.036, 0.24, 0.025);
  }
}

export function starfall(add: Draw, end: Vector3, variant?: MoveVariant) {
  const radius = roleArea('rpg/Wizard', variant)!.radius;
  const heavy = isHeavy(variant);
  const ring = (a: number, r: number, h: number) =>
    new Vector3(end.x + Math.cos(a)*r, end.y + h, end.z + Math.sin(a)*r);
  for (const side of [-1, 1]) {
    add(t => ring(Math.PI * t * side, radius, 0.11), purple, 0.065, 0.47);
    add(t => ring(Math.PI * t * side, radius * 0.86, 0.14), cream, 0.028, 0.43);
  }
  for (let i = 0; i < 5; i++) {
    const a = tau * i / 5;
    const corner = ring(a, radius * 0.86, 0.13);
    const next = ring(a + tau*2/5, radius * 0.86, 0.13);
    add(t => corner.clone().lerp(next, t), color('pink'), 0.032, 0.38, 0.03);
    add(t => ring(a + t * 0.18, radius * (0.86 + t * 0.12), 0.12 + t * (heavy ? 1.65 : 0.85)),
      cream, 0.044, 0.32, 0.10);
  }
  add(t => ring(0, 0, 7 * (1-t)), cream, heavy ? 0.21 : 0.13, 0.32, 0.04);
  for (const sign of [-1, 1]) add(t => ring(sign * Math.PI/2 + tau*t, radius * 0.23 * (1-t),
    6.5*(1-t)), color('pink'), 0.09, 0.33, 0.04);
}

export function blessing(add: Draw, end: Vector3, right: Vector3, up: Vector3, heavy: boolean) {
  const r = heavy ? 0.78 : 0.52;
  for (const axis of [right, up]) add(t => end.clone().addScaledVector(axis, (2*t-1)*r*0.68), cream, 0.068, 0.34);
  for (const sign of [-1,1]) add(t => end.clone().addScaledVector(right, r*Math.cos(Math.PI*t))
    .addScaledVector(up, sign*r*Math.sin(Math.PI*t)), color('yellow'), 0.043, 0.42);
}

/** The mage's field opens once at the resolved location, including when several targets are hit. */
export function flowerRelease({ from, add }: StrokePen, start: Vector3, end: Vector3,
  beside: Vector3, above: Vector3, variant: MoveVariant | undefined, simulated: boolean, missed: boolean) {
  const red = color('red'), pink = color('pink'), gold = color('yellow');
  const heavy = isHeavy(variant);
  const size = heavy ? 0.24 : 0.14;
  for (const sign of [-1, 1]) {
    add(t => from(sign * size * Math.sin(Math.PI * t), size * Math.sin(t * tau), 0.07 + t * 0.42),
      sign === 1 ? red : gold, 0.021, 0.21, 0, 12);
  }
  if (simulated) return;
  const lift = Math.min(heavy ? 0.29 : 0.13, start.distanceTo(end) * 0.028);
  add(t => start.clone().lerp(end, t).addScaledVector(above, lift * Math.sin(Math.PI * t))
    .addScaledVector(beside, lift * 0.45 * Math.sin(tau * t)), red, heavy ? 0.032 : 0.022, 0.18, 0, 16);
  const radius = roleArea('inkbloom/Zhutang', variant)?.radius;
  if (missed || !radius) return;
  // Twin half circles indicate the exact game radius. Each petal curls up from its centre.
  for (const side of [-1, 1]) {
    add(t => new Vector3(end.x + radius * Math.cos(Math.PI * t), end.y + 0.09,
      end.z + side * radius * Math.sin(Math.PI * t)), side > 0 ? red : pink, heavy ? 0.041 : 0.031, 0.41, 0.018, 18);
  }
  const count = heavy ? 8 : 5;
  for (let i = 0; i < count; i++) {
    const a = tau * i / count + 0.23, c = Math.cos(a), s = Math.sin(a);
    add(t => {
      const arch = Math.sin(Math.PI * t);
      const length = radius * (0.08 + 0.81 * arch), width = radius * 0.16 * Math.sin(tau * t);
      return new Vector3(end.x + c * length - s * width, end.y + 0.11 + (heavy ? 0.42 : 0.26) * arch * arch,
        end.z + s * length + c * width);
    }, i % 2 ? red : pink, heavy ? 0.049 : 0.036, 0.39, 0.025 + 0.009 * i, 14);
  }
  add(t => new Vector3(end.x + radius * 0.2 * t * Math.cos(tau * t), end.y + 0.12 + t * 0.21,
    end.z + radius * 0.2 * t * Math.sin(tau * t)), gold, 0.046, 0.32, 0.045, 15);
}

/** A compact, broken ring follows the arrowhead to its destination. */
export function arrowBurst(add: Draw, end: Vector3, flightTime: number) {
  const radius = roleArea('archer', 'heavy')?.radius;
  if (!radius) return;
  for (let i = 0; i < 4; i++) {
    const angle = i * Math.PI * 0.5;
    add(t => {
      const a = angle + 1.44 * t;
      return new Vector3(end.x + radius * Math.cos(a), end.y + 0.08, end.z + radius * Math.sin(a));
    }, i % 2 ? color('teal') : color('yellow'), 0.044, 0.16, flightTime, 10);
    add(t => new Vector3(end.x + radius * t * Math.cos(angle), end.y + 0.09 + 0.23 * t,
      end.z + radius * t * Math.sin(angle)), color('yellow'), 0.025, 0.12, flightTime, 4);
  }
}
