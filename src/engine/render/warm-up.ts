// Shader warm-up. A browser compiles a shader program the first time something is drawn with
// it, and that can take a few hundred milliseconds. The wilderness alone never draws some of
// the variants a city or an effect needs (instanced meshes with and without per-instance
// colour, double-sided, and their shadow-pass versions), so the first city entered or the
// first burst of colour would stall on them. Drawing one throwaway frame with a tiny mesh of
// each kind at start-up (behind the start menu) compiles them all up front. The materials are
// kept: three.js frees a program as soon as no material uses it, which would undo the work.
import * as THREE from 'three';
import { SurfaceStateTexture, makeInkMaterial, makeVatAnimalMaterial, makeWingMaterial } from './ink-material';
import { characterAlbedoMaterial, enableCharacterPaint } from './character-paint';
import type { InkRenderer } from './renderer';
import type { WorkProgress } from '@/game/loading';

/** A single small triangle with the attributes the ink material reads. */
function triangle(): THREE.BufferGeometry {
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.Float32BufferAttribute([0, 0, 0, 0.01, 0, 0, 0, 0.01, 0], 3));
  g.setAttribute('normal', new THREE.Float32BufferAttribute([0, 1, 0, 0, 1, 0, 0, 1, 0], 3));
  g.setAttribute('uv', new THREE.Float32BufferAttribute([0, 0, 1, 0, 0, 1], 2));
  g.setAttribute('aColor', new THREE.Float32BufferAttribute([0, 0, 0], 1));
  g.setAttribute('aSurface', new THREE.Float32BufferAttribute([-1, -1, -1], 1));
  g.setAttribute('aPane', new THREE.Float32BufferAttribute(new Float32Array(6), 2));
  g.setAttribute('aCharacterMaterial', new THREE.Float32BufferAttribute([0, 0, 0], 1));
  g.setAttribute('aReedRoot', new THREE.Float32BufferAttribute(new Float32Array(12), 4));
  g.setAttribute('skinIndex', new THREE.Uint16BufferAttribute(new Uint16Array(12), 4));
  g.setAttribute('skinWeight', new THREE.Float32BufferAttribute([1, 0, 0, 0, 1, 0, 0, 0, 1, 0, 0, 0], 4));
  return g;
}

/** Kept alive for the life of the page so their programs stay compiled. */
const keep: THREE.Material[] = [];

export async function warmShaders(
  renderer: InkRenderer,
  progress: WorkProgress,
  yieldFrame: () => Promise<void>,
): Promise<void> {
  const group = new THREE.Group();
  const geometry = triangle();
  geometry.setAttribute('_inkcolor', geometry.getAttribute('aColor'));
  geometry.setAttribute('aCharacterTint', new THREE.Float32BufferAttribute(new Float32Array(9).fill(1), 3));
  const byteSkin = geometry.clone();
  byteSkin.setAttribute('skinIndex', new THREE.Uint8BufferAttribute(new Uint8Array(12), 4));
  const materials = keep;
  const skeletons: THREE.Skeleton[] = [];
  const skinned = (material: THREE.Material): void => {
    // Imported rigs use both byte and short joint indices. ANGLE can compile a separate
    // vertex-input pipeline for each, even when the GLSL program is already linked.
    for (const source of [geometry, byteSkin]) {
      const mesh = new THREE.SkinnedMesh(source, material);
      const bone = new THREE.Bone();
      mesh.add(bone);
      const skeleton = new THREE.Skeleton([bone]);
      mesh.bind(skeleton);
      skeletons.push(skeleton);
      group.add(mesh);
    }
  };
  // just in front of the camera, so nothing culls it before it is drawn
  group.position.set(0, 0, -1);
  renderer.camera.add(group);
  // a city's surfaces read their colour state from a small texture of their own; the first
  // such texture also costs a one-off setup, so give it one here
  const state = new SurfaceStateTexture(4, 0);
  // A summit flag can be the first cloth in view long after spawn; hero gear, wildlife
  // and un-painted characters use FrontSide cloth (rigid and skinned).
  const cloth = makeInkMaterial({ cloth: true, side: THREE.DoubleSide });
  const clothFront = makeInkMaterial({ cloth: true });
  const viewModel = makeInkMaterial({ cloth: true, viewModel: true });
  const inkPool = new THREE.MeshBasicMaterial({ transparent: true, depthWrite: false });
  materials.push(cloth, clothFront, viewModel, inkPool);
  group.add(new THREE.Mesh(geometry, cloth));
  group.add(new THREE.Mesh(geometry, clothFront));
  skinned(clothFront);
  group.add(new THREE.Mesh(geometry, viewModel));
  group.add(new THREE.Mesh(geometry, inkPool));
  const wind = new THREE.DataTexture(new Uint8Array([128, 128, 128, 255]), 1, 1);
  wind.needsUpdate = true;
  // Precompile GPU-instanced VAT crowd shader so the first distant horde does not hitch.
  const vatTex = new THREE.DataTexture(new Float32Array(12), 3, 1, THREE.RGBAFormat, THREE.FloatType);
  vatTex.needsUpdate = true;
  const vatMat = makeVatAnimalMaterial(vatTex, 3, 1);
  materials.push(vatMat);
  const vatGeo = geometry.clone();
  vatGeo.setAttribute('aVatVertex', new THREE.Float32BufferAttribute([0, 1, 2], 1));
  vatGeo.setAttribute('aVatAnim', new THREE.InstancedBufferAttribute(new Float32Array(4), 4));
  const vatMesh = new THREE.InstancedMesh(vatGeo, vatMat, 1);
  vatMesh.setMatrixAt(0, new THREE.Matrix4());
  group.add(vatMesh);
  // A single rig can mix rigid accessories with skinned limbs. Both programs
  // must stay referenced after the last wearer leaves the streamed area.
  const source = new THREE.MeshBasicMaterial({ map: wind });
  const textured = new THREE.Mesh(geometry, source);
  // Duo-finish hero meshes (e.g. Yanzhou) carry vertex colours and weather attributes.
  const duoGeo = geometry.clone();
  duoGeo.setAttribute('color', new THREE.Float32BufferAttribute(new Float32Array(9).fill(1), 3));
  duoGeo.setAttribute('_inkweather', new THREE.Float32BufferAttribute(new Float32Array(3), 1));
  const duoTextured = new THREE.Mesh(duoGeo, source);
  const duoByteSkin = duoGeo.clone();
  duoByteSkin.setAttribute('skinIndex', new THREE.Uint8BufferAttribute(new Uint8Array(12), 4));
  const skinnedWith = (material: THREE.Material, shortGeo: THREE.BufferGeometry, byteGeo: THREE.BufferGeometry): void => {
    for (const src of [shortGeo, byteGeo]) {
      const mesh = new THREE.SkinnedMesh(src, material);
      const bone = new THREE.Bone();
      mesh.add(bone);
      const skeleton = new THREE.Skeleton([bone]);
      mesh.bind(skeleton);
      skeletons.push(skeleton);
      group.add(mesh);
    }
  };
  for (const kind of ['wild', 'crew', 'resident'] as const) {
    const character = makeInkMaterial({ cloth: kind === 'resident' });
    materials.push(character);
    if (kind !== 'wild') {
      enableCharacterPaint(character);
      group.add(new THREE.Mesh(geometry, character));
      skinned(character);
    }
    const albedo = characterAlbedoMaterial(textured, character);
    materials.push(albedo);
    group.add(new THREE.Mesh(geometry, albedo));
    skinned(albedo);
    if (kind === 'resident') {
      // Quaternius RPG residents use FADED_ALBEDO; duo heroes use DUO_FINISH.
      const fadedBase = makeInkMaterial({ cloth: true });
      enableCharacterPaint(fadedBase);
      const faded = characterAlbedoMaterial(textured, fadedBase, 'faded');
      const duoBase = makeInkMaterial({ cloth: true });
      enableCharacterPaint(duoBase);
      const duo = characterAlbedoMaterial(duoTextured, duoBase);
      materials.push(fadedBase, faded, duoBase, duo);
      group.add(new THREE.Mesh(geometry, faded));
      skinned(faded);
      group.add(new THREE.Mesh(duoGeo, duo));
      skinnedWith(duo, duoGeo, duoByteSkin);
    }
  }
  source.dispose();
  // First takeoff should not compile the double-sided wing variant.
  const wing = makeWingMaterial();
  materials.push(wing);
  const wings = new THREE.InstancedMesh(geometry, wing, 1);
  wings.setMatrixAt(0, new THREE.Matrix4());
  wings.setColorAt(0, new THREE.Color(0, 0, 0));
  group.add(wings);
  // Tree batches can first become visible far from spawn. Their TREE program is
  // distinct from the generic instanced ink mesh.
  const tree = makeInkMaterial({ tree: true });
  materials.push(tree);
  const treeMesh = new THREE.InstancedMesh(geometry, tree, 1);
  treeMesh.setMatrixAt(0, new THREE.Matrix4());
  group.add(treeMesh);
  const reeds = makeInkMaterial({ wind, reeds: true, side: THREE.DoubleSide });
  // Lakeside reed beds use WIND without REEDS; deer and countryside mills use PROP_ALBEDO.
  const windFoliage = makeInkMaterial({ wind, side: THREE.DoubleSide });
  const propBase = makeInkMaterial();
  const propAlbedo = new THREE.ShaderMaterial({
    vertexShader: propBase.vertexShader,
    fragmentShader: propBase.fragmentShader,
    defines: { ...propBase.defines, PROP_ALBEDO: '' },
    uniforms: propBase.uniforms,
    side: propBase.side,
  });
  materials.push(reeds, windFoliage, propBase, propAlbedo);
  group.add(new THREE.Mesh(geometry, reeds));
  group.add(new THREE.Mesh(geometry, windFoliage));
  group.add(new THREE.Mesh(geometry, propAlbedo));
  const propInstanced = new THREE.InstancedMesh(geometry, propAlbedo, 1);
  propInstanced.setMatrixAt(0, new THREE.Matrix4());
  group.add(propInstanced);
  // These can first enter view far from the spawn point. Match their actual geometry
  // and instance-colour variants, not just their material defines.
  const boat = makeInkMaterial({ boat: true });
  const weed = makeInkMaterial({ waterweed: true, side: THREE.DoubleSide });
  const fish = makeInkMaterial({ fishPaint: wind, side: THREE.DoubleSide });
  materials.push(boat, weed, fish);
  group.add(new THREE.Mesh(geometry, boat));
  for (const material of [weed, fish]) {
    const mesh = new THREE.InstancedMesh(geometry, material, 1);
    mesh.setMatrixAt(0, new THREE.Matrix4());
    if (material === fish) mesh.setColorAt(0, new THREE.Color(0, 0, 0));
    group.add(mesh);
  }
  // Wilderness spider webs use the line program rather than the ink mesh program.
  const web = new THREE.LineBasicMaterial({ transparent: true, opacity: 0.42, depthWrite: false });
  materials.push(web);
  group.add(new THREE.LineSegments(geometry, web));
  for (const side of [THREE.FrontSide, THREE.DoubleSide]) {
    const material = makeInkMaterial({ side, state });
    materials.push(material);
    group.add(new THREE.Mesh(geometry, material));
    const instanced = new THREE.InstancedMesh(geometry, material, 1);
    instanced.setMatrixAt(0, new THREE.Matrix4());
    group.add(instanced);
    const coloured = new THREE.InstancedMesh(geometry, material, 1);
    coloured.setMatrixAt(0, new THREE.Matrix4());
    coloured.setColorAt(0, new THREE.Color(0, 0, 0));
    group.add(coloured);
    skinned(material);
  }
  for (const o of group.children) o.frustumCulled = false;
  // the camera hides itself from the shadow pass; let the warm-up show there too
  const shadowed = group.clone();
  renderer.scene.add(shadowed);
  shadowed.position.copy(renderer.camera.position);
  try {
    await renderer.prepareShaders(progress, yieldFrame);
  } finally {
    group.removeFromParent();
    shadowed.removeFromParent();
    for (const o of group.children) if (o instanceof THREE.InstancedMesh) o.dispose();
    for (const o of shadowed.children) if (o instanceof THREE.InstancedMesh) o.dispose();
    for (const skeleton of skeletons) skeleton.dispose();
    vatGeo.dispose();
    duoByteSkin.dispose();
    duoGeo.dispose();
    byteSkin.dispose();
    geometry.dispose();
  }
}
