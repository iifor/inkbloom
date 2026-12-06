// Shared per-vertex garment-zone classifier for single-material (ResidentPigments / VillagePigment)
// and multi-material character meshes. Used by both player Look customization and NPC random dyes.
import * as THREE from 'three';
import { color } from '@/content/palette';

/**
 * 0 = keep original (eyes, face details, metal/props)
 * 1 = upper garment (coat / shirt)
 * 2 = lower garment / trim (pants / skirt)
 * 3 = hair / hat
 * 4 = footwear (boots / shoes)
 * 5 = skin
 */
export type DyeRole = 0 | 1 | 2 | 3 | 4 | 5;

const SKIN_SET = new Set<number>([color('skinLight'), color('skinWarm'), color('skinDeep')]);
const INK_INDEX = color('ink');

/** Classify a multi-material slot name into a garment dye role. */
export function slotDyeRole(slot: string): DyeRole {
  if (slot === 'skin') return 5;
  if (slot === 'hair') return 3;
  if (slot === 'trousers' || slot === 'charcoal') return 2;
  if (slot === 'boots' || slot === 'bootTrim' || slot === 'bark' || slot === 'brown') return 4;
  if (
    slot === 'coat' ||
    slot === 'limewash' ||
    slot === 'teal' ||
    slot === 'blue' ||
    slot === 'red' ||
    slot === 'green' ||
    slot === 'orange' ||
    slot === 'purple' ||
    slot === 'pink' ||
    slot === 'sky' ||
    slot === 'cream'
  ) {
    return 1;
  }
  return 0;
}

function boneRole(name: string): DyeRole {
  const n = name.toLowerCase();
  if (/foot|toe|ankle|boot|shoe/.test(n)) return 4;
  if (/thigh|calf|shin|knee|leg|pelvis|hip/.test(n)) return 2;
  if (/head|hair|hat|helmet|ear|jaw/.test(n)) return 3;
  if (/spine|chest|torso|shoulder|clavicle|upperarm|lowerarm|arm|cape|cloak|body/.test(n)) return 1;
  return 0;
}

/**
 * Classify each vertex of a single-material baked-color mesh into a garment dye role
 * using its skeleton weights (when skinned) with height fallback, while protecting eyes & skin.
 */
export function classifySkinnedZones(
  mesh: THREE.Mesh,
  pigments?: THREE.BufferAttribute | THREE.InterleavedBufferAttribute,
): Uint8Array {
  const geo = mesh.geometry;
  const pos = geo.getAttribute('position');
  const count = pos.count;
  const zones = new Uint8Array(count);
  geo.computeBoundingBox();
  const bb = geo.boundingBox!;
  const minY = bb.min.y;
  const spanY = Math.max(0.01, bb.max.y - minY);

  const skinned = mesh instanceof THREE.SkinnedMesh ? mesh : null;
  const skinIndex = skinned ? geo.getAttribute('skinIndex') : null;
  const skinWeight = skinned ? geo.getAttribute('skinWeight') : null;
  const boneRoles = skinned ? skinned.skeleton.bones.map((b) => boneRole(b.name)) : null;

  for (let i = 0; i < count; i++) {
    const col = pigments ? Math.round(pigments.getX(i)) : -1;
    const ny = (pos.getY(i) - minY) / spanY;

    // Protect eyes / dark facial features on the head.
    if (col === INK_INDEX && ny > 0.65) {
      zones[i] = 0;
      continue;
    }
    // Skin-toned vertices stay skin (role 5) so hands/faces never get dyed shirt color.
    if (SKIN_SET.has(col)) {
      zones[i] = 5;
      continue;
    }

    let role: DyeRole = 0;
    if (boneRoles && skinIndex && skinWeight) {
      // Pick the dominant bone's garment role.
      let bestW = -1;
      let bestB = 0;
      for (let k = 0; k < 4; k++) {
        const w =
          k === 0
            ? skinWeight.getX(i)
            : k === 1
              ? skinWeight.getY(i)
              : k === 2
                ? skinWeight.getZ(i)
                : skinWeight.getW(i);
        if (w > bestW) {
          bestW = w;
          bestB =
            k === 0
              ? skinIndex.getX(i)
              : k === 1
                ? skinIndex.getY(i)
                : k === 2
                  ? skinIndex.getZ(i)
                  : skinIndex.getW(i);
        }
      }
      role = boneRoles[Math.round(bestB)] ?? 0;
    }
    if (role === 0) {
      if (ny < 0.13) role = 4;
      else if (ny < 0.48) role = 2;
      else if (ny < 0.78) role = 1;
      else role = 3;
    }
    zones[i] = role;
  }
  return zones;
}
