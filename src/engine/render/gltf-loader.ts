// Shared GLTF loader with Three.js's built-in MeshoptDecoder so every model pack
// (countryside, wild, quaternius, kaykit) reuses one loader and supports EXT_meshopt_compression.
import { GLTFLoader, type GLTF } from 'three/examples/jsm/loaders/GLTFLoader.js';
import { MeshoptDecoder } from 'three/examples/jsm/libs/meshopt_decoder.module.js';
import { Texture } from 'three';
import { modelLoading } from './model-loading';
import { modelResources } from './resource-stream';

export type { GLTF };

class TrackedGLTFLoader extends GLTFLoader {
  override loadAsync(url: string, onProgress?: (event: ProgressEvent) => void): Promise<GLTF> {
    // Preserve Three's normal loader for non-browser consumers and non-GLB assets.
    if (typeof window === 'undefined' || !url.endsWith('.glb'))
      return modelLoading.track(super.loadAsync(url, onProgress));
    const report = onProgress && ((loaded: number, total: number) =>
      onProgress(new ProgressEvent('progress', { lengthComputable: true, loaded, total })));
    return modelLoading.track(modelResources.demand(url, report).then(bytes => {
      report?.(bytes.byteLength, bytes.byteLength);
      return this.parseAsync(bytes, url.slice(0, url.lastIndexOf('/') + 1));
    }));
  }
}
const loader = new TrackedGLTFLoader();
loader.setMeshoptDecoder?.(MeshoptDecoder);
// Geometry/animation consumers can inspect the same GLB in Node without a browser image decoder.
if (typeof document === 'undefined' && typeof createImageBitmap === 'undefined') {
  // Under this name it also replaces Three's WebP plugin, which probes for support with an <img>.
  loader.register?.(() => ({ name: 'EXT_texture_webp', loadTexture: async () => new Texture() }));
}
export const sharedGltfLoader = loader;
