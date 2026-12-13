import { Vector3 } from 'three';
import { finishFor } from './paint.mjs';
import { ease } from './jaw.mjs';
import { mix } from './forms.mjs';

// Fitted geometry has non-uniform scales. Balance area weighting with corner
// angles on the actual triangles, so long cap fans do not pinch the highlights.
export function polishLocks(g, head, scale) {
  const { p, tri, normals } = g;
  const sums = p.map((_, i) => {
    const part = g.parts[g.regions[i]];
    const finish = g.finish[i] ?? finishFor(part, g.wash[i], false);
    if (finish === 'hair') return new Vector3();
  });
  const u = new Vector3(),
    v = new Vector3(),
    n = new Vector3();
  for (let k = 0; k < tri.length; k += 3) {
    const a = tri[k],
      b = tri[k + 1],
      c = tri[k + 2];
    if (!sums[a]) continue;
    u.subVectors(p[b], p[a]);
    v.subVectors(p[c], p[a]);
    n.crossVectors(u, v).normalize();
    const alpha = u.angleTo(v);
    const beta = u.negate().angleTo(v.subVectors(p[c], p[b]));
    sums[a].addScaledVector(n, alpha);
    sums[b].addScaledVector(n, beta);
    sums[c].addScaledVector(n, Math.PI - alpha - beta);
  }
  for (let i = 0; i < p.length; i++) {
    if (!sums[i]) continue;
    const normal = normals[i].normalize().lerp(sums[i].normalize(), 0.36).normalize();
    const part = g.parts[g.regions[i]];
    if (part !== 'HairBase' && part !== 'Fringe') continue;
    // Adjacent locks catch a common arc of light over the skull. Preserve
    // individual grooves, tips and underside normals.
    const x = p[i].x / scale[0],
      y = (p[i].y - head) / scale[1],
      z = p[i].z / scale[2];
    const mask = ease((y - 0.16) / 0.18) * (1 - ease((y - 0.568) / 0.1));
    n.set(x, (y - 0.28) * 0.82, z + 0.025).normalize();
    normal.lerp(n, 0.47 * mask * ease((normal.dot(n) + 0.31) / 0.78)).normalize();
    // In the crown region use a common vertical coordinate. A short wisp
    // crossing a large curl now shares its light ribbon even with different UV lengths.
    const height = 0.55 + (y - 0.435) * 1.52 + 0.41 * x * x;
    g.uv[2 * i + 1] = mix(g.uv[2 * i + 1], height, 0.87 * mask);
  }
}
