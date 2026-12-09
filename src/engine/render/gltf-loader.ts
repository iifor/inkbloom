// Shared GLTF loader with Three.js's built-in MeshoptDecoder so every model pack
// (countryside, wild, quaternius, kaykit) reuses one loader and supports EXT_meshopt_compression.
import { GLTFLoader, type GLTF } from 'three/examples/jsm/loaders/GLTFLoader.js';
import { MeshoptDecoder } from 'three/examples/jsm/libs/meshopt_decoder.module.js';
import { Texture } from 'three';

export type { GLTF };

const loader = new GLTFLoader();
loader.setMeshoptDecoder?.(MeshoptDecoder);
// Geometry/animation consumers can inspect the same GLB in Node without a browser image decoder.
if (typeof document === 'undefined' && typeof createImageBitmap === 'undefined') {
  loader.register?.(() => ({ name: 'headless-textures', loadTexture: async () => new Texture() }));
}
export const sharedGltfLoader = loader;
