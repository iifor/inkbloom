import * as THREE from 'three';
import { expect, it } from 'vitest';
import { makeInkMaterial, shared } from '@/engine/render/ink-material';
import { makeWindMap, sampleWindMap } from '@/engine/render/wind-map';

it('keeps field, camera, contact and wind coordinates precise across distant patches sharing a material', () => {
  const wind = makeWindMap(139079317 ^ 0x714d);
  const at = new THREE.Vector3(1460970.1, 1.1, 6577.5);
  const material = makeInkMaterial({
    wind,
    blades: true,
    field: {
      uField: { value: at },
      uFieldFade: { value: new THREE.Vector2(40, 48) },
      uDensity: { value: 1 },
    },
  });
  const geometry = new THREE.BufferGeometry();
  const mesh = new THREE.InstancedMesh(geometry, material, 1);
  const camera = new THREE.PerspectiveCamera();
  const renderer = { info: { render: { frame: 0 } } } as THREE.WebGLRenderer;
  const drift = shared.uWindDrift.value.clone(),
    rest = shared.uRestArea.value.clone();
  const shadow = shared.uShadowMatrix.value.clone();
  try {
    shared.uRestArea.value.set(at.x + 0.01, at.y, at.z, 0.75);
    shared.uShadowMatrix.value.makeTranslation(-at.x, 0, -at.z);
    for (const origin of [new THREE.Vector3(1460965.12, 0, 6571.52), new THREE.Vector3(-1460976, 0, -6576)]) {
      at.copy(origin).add(new THREE.Vector3(4.98, 1.1, 5.98));
      camera.position.copy(at).add(new THREE.Vector3(0, 1.6, 0));
      camera.rotation.set(-0.4, 1.1, 0);
      camera.updateMatrixWorld();
      shared.uRestArea.value.set(at.x + 0.01, at.y, at.z, 0.75);
      mesh.position.copy(origin);
      mesh.updateMatrixWorld();
      // Both signs, large accumulated wind travel, and crossing a repeat seam.
      for (const travel of [0, 95.99, 96.01, 1461000.01]) {
        shared.uWindDrift.value.set(travel, -travel);
        material.uniformsNeedUpdate = false;
        renderer.info.render.frame++;
        material.onBeforeRender(renderer, new THREE.Scene(), camera, geometry, mesh, {} as THREE.Group);
        const u = material.uniforms;
        expect(material.uniformsNeedUpdate).toBe(true);
        expect(u.uFieldCameraOffset!.value.clone().add(camera.position).distanceTo(at)).toBeLessThan(1e-8);
        expect(u.uFieldRestOffset!.value.x + camera.position.x).toBeCloseTo(at.x + 0.01, 8);
        expect(u.uFieldRestOffset!.value.w).toBe(0.75);
        const local = new THREE.Vector3(5.1234, 1, 3.9876);
        const modelView = new THREE.Matrix4().multiplyMatrices(camera.matrixWorldInverse, mesh.matrixWorld);
        const relativeShadow = local
          .clone()
          .applyMatrix4(modelView)
          .applyMatrix4(u.uFieldViewShadowMatrix!.value);
        const absoluteShadow = local.clone().add(origin).applyMatrix4(shared.uShadowMatrix.value);
        expect(relativeShadow.distanceTo(absoluteShadow)).toBeLessThan(1e-8);
        const expected = new THREE.Vector2(),
          actual = new THREE.Vector2();
        sampleWindMap(wind, origin.x + local.x - travel, origin.z + local.z + travel, expected);
        const offset = u.uFieldWindAtCamera!.value;
        expect(Math.abs(offset.x)).toBeLessThan(96);
        expect(Math.abs(offset.y)).toBeLessThan(96);
        const localCamera = new THREE.Vector3()
          .setFromMatrixPosition(modelView)
          .negate()
          .applyMatrix3(new THREE.Matrix3().setFromMatrix4(modelView).transpose());
        expect(localCamera.distanceTo(camera.position.clone().sub(origin))).toBeLessThan(1e-8);
        sampleWindMap(wind, local.x - localCamera.x + offset.x, local.z - localCamera.z + offset.y, actual);
        expect(actual.distanceTo(expected)).toBeLessThan(1e-8);
        material.uniformsNeedUpdate = false;
        material.onBeforeRender(renderer, new THREE.Scene(), camera, geometry, mesh, {} as THREE.Group);
        expect(material.uniformsNeedUpdate).toBe(false);
      }
    }
  } finally {
    shared.uWindDrift.value.copy(drift);
    shared.uRestArea.value.copy(rest);
    shared.uShadowMatrix.value.copy(shadow);
    mesh.dispose();
    geometry.dispose();
    material.dispose();
    wind.dispose();
  }
});
