// The wild packs are borrowed toys in their own browns and greens. As ink monsters they all wear
// the coat of the four original creatures in monster-figure.ts: a wet blue-black body, a few teal
// and gold markings, paper-white teeth and horns, and eyes that glow in the monster's own accent.
// The same models keep their natural colours when they live in the world as animals.
import * as THREE from 'three';
import { color } from '@/content/palette';

/** Stand-ins for a monster's two accent colours, filled in by whoever wears the coat. */
export const ACCENT = -1;
export const SECOND_ACCENT = -2;

const INK = color('ink');
const PALE = new Set([color('rock'), color('stone'), color('sand'), color('cream'), color('snow'), color('limewash'), color('skinLight')]);
/** Above this share of the skin, a colour belongs to the body and not to a marking. */
const BODY_SHARE = 0.25;
/** Eyes and bellies are often one pale colour, so a pale patch may grow larger and stay pale. */
const PALE_SHARE = 0.32;
/** Gold is for trim. A larger patch would outshine the eyes. */
const GOLD_SHARE = 0.12;

/** Choose a coat from each colour's share of the skin, so no model needs its own table. A `textured`
 * model's baked colours are only a rough guess at its picture: its second colour is a ragged edge
 * rather than a marking, and goes into the ink with the first. */
export function inkCoat(shares: ReadonlyMap<number, number>, textured = false): Map<number, number> {
  const total = [...shares.values()].reduce((sum, v) => sum + v, 0) || 1;
  const ranked = [...shares].sort((a, b) => b[1] - a[1]);
  const coat = new Map<number, number>();
  let mark = 0;
  ranked.forEach(([pigment, area], rank) => {
    const body = area / total >= BODY_SHARE;
    if (rank === 0) coat.set(pigment, INK);
    // Pupils are the only black on these models, unless the whole body already was.
    else if (pigment === INK) coat.set(pigment, body ? INK : ACCENT);
    else if (PALE.has(pigment)) coat.set(pigment, area / total >= PALE_SHARE ? color('charcoal') : color('cream'));
    else if (body) coat.set(pigment, textured ? INK : color('teal'));
    else if (area / total >= GOLD_SHARE) coat.set(pigment, color('teal'));
    else coat.set(pigment, [color('yellow'), color('teal'), SECOND_ACCENT][mark++ % 3]!);
  });
  return coat;
}

const coats = new WeakMap<THREE.Object3D, Map<number, number>>();
/** The coat of an imported model, measured once from the triangles of its template. */
export function modelInkCoat(model: THREE.Object3D): Map<number, number> {
  let coat = coats.get(model);
  if (coat) return coat;
  const shares = new Map<number, number>();
  let textured = false;
  const a = new THREE.Vector3(), b = new THREE.Vector3(), c = new THREE.Vector3();
  model.traverse((part) => {
    if (!(part instanceof THREE.Mesh)) return;
    const { index } = part.geometry as THREE.BufferGeometry;
    const position = part.geometry.getAttribute('position'), pigment = part.geometry.getAttribute('_inkcolor');
    if (!pigment) return;
    textured ||= !!(part.material as THREE.MeshStandardMaterial).map;
    for (let i = 0; i < (index?.count ?? position.count); i += 3) {
      const [p, q, r] = index ? [index.getX(i), index.getX(i + 1), index.getX(i + 2)] : [i, i + 1, i + 2];
      a.fromBufferAttribute(position, p);
      b.fromBufferAttribute(position, q).sub(a);
      c.fromBufferAttribute(position, r).sub(a);
      const key = pigment.getX(p);
      shares.set(key, (shares.get(key) ?? 0) + b.cross(c).length());
    }
  });
  coats.set(model, coat = inkCoat(shares, textured));
  return coat;
}
