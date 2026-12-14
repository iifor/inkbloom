// Build one decorative plant, rock or shell cluster for distance-based streaming.
import * as THREE from 'three';
import { SCENERY_TYPES } from '@/content/scenery';
import { ALWAYS_COLOR, GeometryBuilder } from '@/engine/render/geometry-builder';
import { lumpGeometry } from '@/engine/render/soft-shapes';
import { Rng } from '@/world/math/rng';
import { hashString } from '@/world/math/hash';
import type { ScenerySite } from '@/world/wilderness/sources';

import type { Wilderness } from '@/world/wilderness/generator';
import { addWildflowers } from './scenery-flowers';
import { addBerryBushes } from './scenery-berries';
import { buildReedBed } from './scenery-reeds';
import { addOreOutcrop } from './scenery-ore';

export function buildScenery(
  site: ScenerySite,
  ground: Wilderness['heightAt'],
  origin?: { readonly x: number; readonly z: number },
): THREE.BufferGeometry {
  const def = SCENERY_TYPES[site.kind]!;
  const rng = new Rng(hashString(site.id));
  if (def.key === 'reeds') return buildReedBed(site, ground, rng, origin);
  const g = new GeometryBuilder();
  const m = new THREE.Matrix4();
  const at = (x: number, y: number, z: number, sx: number, sy: number, sz: number, rot = 0): THREE.Matrix4 =>
    m.compose(
      new THREE.Vector3(site.x + x, site.y + y, site.z + z),
      new THREE.Quaternion().setFromEuler(new THREE.Euler(0, rot, 0)),
      new THREE.Vector3(sx, sy, sz),
    );
  switch (def.key) {
    case 'flowers':
    case 'snowlotus':
      addWildflowers(g, site, ground, rng);
      break;
    case 'berries':
      addBerryBushes(g, site, ground, rng);
      break;
    case 'ore':
    case 'ochre':
    case 'coral':
      addOreOutcrop(g, site, ground, rng);
      break;
    case 'shells':
      for (let i = 0; i < 7; i++) {
        const x = rng.range(-1.3, 1.3),
          z = rng.range(-1, 1),
          yaw = rng.next() * Math.PI * 2;
        const ox = site.x + x,
          oz = site.z + z,
          y = ground(ox, oz) + 0.04,
          size = rng.range(0.4, 0.78);
        const hinge = new THREE.Vector3(ox, y, oz);
        const rim = (rib: number) => {
          const a = yaw + (rib - 4) * 0.29;
          return new THREE.Vector3(
            ox + size * Math.sin(a),
            y + size * (rib % 2 ? 0.35 : 0.21),
            oz + size * Math.cos(a),
          );
        };
        for (let rib = 0; rib < 8; rib++) {
          const left = rim(rib),
            right = rim(rib + 1);
          const normal = left.clone().sub(hinge).cross(right.clone().sub(hinge)).normalize();
          g.quad(hinge, left, right, right, normal, rib % 2 ? site.color : def.base, ALWAYS_COLOR);
        }
      }
      break;
    default:
      g.meshSmooth(lumpGeometry(hashString(site.id)), at(0, 0.6, 0, 1, 1, 1), site.color, ALWAYS_COLOR);
  }
  return g.build(origin);
}
