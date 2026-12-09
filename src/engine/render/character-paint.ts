import * as THREE from 'three';
import { color, PALETTE } from '@/content/palette';

const albedoMaterials = new WeakMap<THREE.ShaderMaterial, Map<THREE.Texture, THREE.ShaderMaterial>>();

// The palette export splits vertices at face-colour boundaries. Rejoin the
// dye at matching atlas corners so a continuous garment has a continuous wash.
// Separate UV islands, meshes and rigid accessories keep their own colours.
const dyeSeams = new WeakMap<THREE.BufferGeometry, number[][]>();
function softenDyeSeams(geometry: THREE.BufferGeometry, tint: THREE.BufferAttribute): void {
  const uv = geometry.getAttribute('uv');
  if (!uv) return;
  let seams = dyeSeams.get(geometry);
  if (!seams) {
    const position = geometry.getAttribute('position');
    const corners = new Map<string, number | number[]>();
    seams = [];
    for (let i = 0; i < position.count; i++) {
      const key = `${position.getX(i)},${position.getY(i)},${position.getZ(i)},${uv.getX(i)},${uv.getY(i)}`;
      const prev = corners.get(key);
      if (prev === undefined) corners.set(key, i);
      else if (typeof prev === 'number') {
        const group = [prev, i];
        corners.set(key, group);
        seams.push(group);
      } else prev.push(i);
    }
    dyeSeams.set(geometry, seams);
  }
  for (const group of seams) {
    let r = 0, g = 0, b = 0;
    for (const i of group) {
      r += tint.getX(i);
      g += tint.getY(i);
      b += tint.getZ(i);
    }
    for (const i of group) tint.setXYZ(i, r / group.length, g / group.length, b / group.length);
  }
}

/** Convert a change of palette swatch into a multiplier for the authored colour. */
export function updateCharacterTint(geometry: THREE.BufferGeometry): void {
  const original = geometry.getAttribute('_inkcolor');
  const dyed = geometry.getAttribute('aColor');
  if (!original || !dyed || dyed === original) return;
  let tint = geometry.getAttribute('aCharacterTint') as THREE.BufferAttribute | undefined;
  if (tint) tint.array.fill(1);
  for (let i = 0; i < dyed.count; i++) {
    const from = original.getX(i), to = dyed.getX(i);
    if (from === to || !PALETTE[from] || !PALETTE[to]) continue;
    if (!tint) {
      tint = new THREE.BufferAttribute(new Float32Array(3 * dyed.count).fill(1), 3);
      geometry.setAttribute('aCharacterTint', tint);
    }
    for (let c = 0; c < 3; c++) {
      tint.array[3 * i + c] = PALETTE[to]!.rgb[c]! / Math.max(0.05, PALETTE[from]!.rgb[c]!);
    }
  }
  if (tint) {
    softenDyeSeams(geometry, tint);
    tint.needsUpdate = true;
  }
}

/** Keep the imported base colour on the game's skinned G-buffer material. */
export function characterAlbedoMaterial(mesh: THREE.Mesh, base: THREE.Material): THREE.Material {
  const source = mesh.material;
  const textured = source instanceof THREE.MeshStandardMaterial || source instanceof THREE.MeshBasicMaterial;
  if (!(base instanceof THREE.ShaderMaterial) || !textured || !source.map ||
      !mesh.geometry.hasAttribute('uv') || !mesh.geometry.hasAttribute('_inkcolor')) return base;
  updateCharacterTint(mesh.geometry);
  let variants = albedoMaterials.get(base);
  if (!variants) {
    const owned = new Map<THREE.Texture, THREE.ShaderMaterial>();
    variants = owned;
    albedoMaterials.set(base, owned);
    base.addEventListener('dispose', () => {
      for (const material of owned.values()) material.dispose();
      owned.clear();
    });
  }
  let material = variants.get(source.map);
  if (!material) {
    material = new THREE.ShaderMaterial({
      vertexShader: base.vertexShader,
      fragmentShader: base.fragmentShader,
      defines: { ...base.defines, CHARACTER_ALBEDO: '' },
      uniforms: { ...base.uniforms, uCharacterAlbedo: { value: source.map } },
      side: base.side,
      depthTest: base.depthTest,
      depthWrite: base.depthWrite,
    });
    Object.assign(material.defaultAttributeValues, base.defaultAttributeValues, { aCharacterTint: [1, 1, 1] });
    material.onBeforeRender = base.onBeforeRender;
    variants.set(source.map, material);
  }
  return material;
}

// One generated atlas shared by all imported characters, including camera hands.
// Top: linen / leather. Bottom: skin / hair. No change to saved palette indices.
const neutral = new THREE.DataTexture(new Uint8Array([128, 128, 128, 255]), 1, 1);
neutral.needsUpdate = true;
export const characterPaintUniforms = {
  uCharacterPaint: { value: neutral as THREE.Texture },
  uCharacterPaintReady: { value: 0 },
};
let requested = false;
export function enableCharacterPaint(material: THREE.ShaderMaterial): void {
  material.uniforms.uInfectionHeight = { value: -1e8 };
  material.defines.CHARACTER_PAINT = '';
  Object.assign(material.uniforms, characterPaintUniforms);
  material.needsUpdate = true;
  if (requested || typeof document === 'undefined') return;
  requested = true;
  new THREE.TextureLoader().load(
    `${import.meta.env.BASE_URL}textures/characters/painted-materials-v1.png`,
    (texture) => {
      texture.colorSpace = THREE.NoColorSpace; // Atlas channels encode pigment variation, not lighting.
      texture.minFilter = THREE.LinearMipmapLinearFilter;
      texture.magFilter = THREE.LinearFilter;
      texture.anisotropy = 4;
      characterPaintUniforms.uCharacterPaint.value = texture;
      characterPaintUniforms.uCharacterPaintReady.value = 1;
    },
    undefined,
    (error) => {
      requested = false;
      console.warn('人物材质贴图未加载，暂用基础绘画材质。', error);
    },
  );
}

export function characterMaterial(slot: string, pigment: number): number {
  if (slot === 'eye' || slot === 'ink' || pigment === color('ink')) return 4;
  if (slot === 'skin' || [color('skinLight'), color('skinWarm'), color('skinDeep')].includes(pigment))
    return 2;
  if (slot === 'hair') return 3;
  if (['bag', 'boots', 'bootTrim', 'belt', 'pouch', 'brown', 'bark'].includes(slot)) return 1;
  return 0;
}
