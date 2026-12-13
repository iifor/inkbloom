import * as THREE from 'three';
import { makeWingMaterial } from '@/engine/render/ink-material';
import type { PlayerPose } from './player-pose';

// A right wing in metres, rooted between the shoulder blades. Mirror it for the left.
// Cambered vanes overlap like roof tiles. Their shared ridge catches a thin gold stroke.
function plumage() {
  const vertices: number[] = [],
    colors: number[] = [],
    uv: number[] = [],
    indices: number[] = [];
  const dark = new THREE.Color(0x111d35),
    jade = new THREE.Color(0x12b9ac);
  const pale = new THREE.Color(0xa8fff0),
    gold = new THREE.Color(0xffd984);
  function quill(
    x: number,
    y: number,
    z: number,
    ex: number,
    ey: number,
    ez: number,
    width: number,
    bow: number,
    layer: number,
  ) {
    const start = vertices.length / 3;
    const length = Math.hypot(ex - x, ey - y);
    const nx = -(ey - y) / length,
      ny = (ex - x) / length;
    const lanes = [-1, -0.88, -0.08, 0, 0.08, 0.88, 1];
    for (let j = 0; j <= 20; j++) {
      const t = j / 20,
        arc = Math.sin(Math.PI * t);
      const w = width * Math.pow(arc, 0.72) * (1.28 - 0.63 * t);
      for (let k = 0; k < lanes.length; k++) {
        const u = lanes[k]!;
        const d = bow * arc + w * u;
        uv.push(u, t);
        vertices.push(
          x + (ex - x) * t + nx * d,
          y + (ey - y) * t + ny * d,
          z + (ez - z) * t + 0.07 * arc + 0.32 * w * (1 - Math.abs(u)),
        );
        const c = dark.clone().lerp(jade, (0.025 + 0.065 * layer + 0.67 * t * t * t) * (u < 0 ? 0.58 : 1));
        if (t > 0.84) c.lerp(pale, (t - 0.84) * 4.6);
        if (k === 3 && t < 0.84) c.lerp(layer === 2 ? gold : jade, 0.57);
        if (k === 6 && layer === 2) c.copy(gold);
        if (k === 0) c.lerp(dark, 0.45);
        colors.push(c.r, c.g, c.b);
        if (j && k) {
          const i = start + j * lanes.length + k;
          // Each end converges to a single point. Emit only the live half
          // of the end quad and keep its normal well defined.
          const row = lanes.length;
          if (j > 1) indices.push(i - row - 1, i - row, i);
          if (j < 20) indices.push(i - row - 1, i, i - 1);
        }
      }
    }
  }
  for (let i = 0; i < 10; i++) {
    const s = i / 9;
    quill(
      0.52 - 0.47 * s,
      0.29 - 0.26 * s,
      0.13,
      2.04 - 1.54 * s ** 1.48,
      0.77 - 1.37 * s,
      0.39 + 0.46 * s,
      0.165 - 0.062 * s,
      0.12 - 0.24 * s,
      0,
    );
  }
  for (let i = 0; i < 8; i++) {
    const s = i / 7;
    quill(
      0.045,
      0,
      0.015,
      1.55 - 1.16 * s ** 1.4,
      0.72 - 1.08 * s,
      0.47 + 0.26 * s,
      0.145 - 0.044 * s,
      0.08 - 0.2 * s,
      1,
    );
  }
  for (let i = 0; i < 5; i++) {
    const s = i / 4;
    quill(0, 0, 0, 1.12 - 0.78 * s, 0.59 - 0.73 * s, 0.51 + 0.06 * s, 0.105, -0.09, 2);
  }
  quill(0, 0, 0, 1.71, 0.86, 0.53, 0.062, -0.095, 2);
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.Float32BufferAttribute(vertices, 3));
  g.setAttribute('uv', new THREE.Float32BufferAttribute(uv, 2));
  g.setAttribute('aCharacterTint', new THREE.Float32BufferAttribute(colors, 3));
  const count = vertices.length / 3;
  g.setAttribute('aSurface', new THREE.BufferAttribute(new Float32Array(count).fill(-2), 1));
  g.setAttribute('aColor', new THREE.BufferAttribute(new Float32Array(count), 1));
  g.setAttribute('aPane', new THREE.BufferAttribute(new Float32Array(count * 2), 2));
  g.setIndex(indices);
  g.computeVertexNormals();
  g.computeBoundingBox();
  return g;
}

export class InkWings {
  private mesh?: THREE.InstancedMesh<THREE.BufferGeometry, THREE.ShaderMaterial>;
  private used = 0;
  private readonly pivot = new THREE.Object3D();
  private readonly hinge = new THREE.Object3D();
  private readonly matrix = new THREE.Matrix4();
  constructor(private readonly parent: THREE.Object3D) {}
  begin() {
    this.used = 0;
  }
  draw(p: PlayerPose, anchor: THREE.Vector3, crimson: boolean) {
    const f = p.flight;
    if (!f || f.blend <= 0 || p.dying >= 0) return;
    if (!this.mesh || this.used + 2 > this.mesh.instanceMatrix.count) {
      const old = this.mesh;
      const mat = old?.material ?? makeWingMaterial();
      const m = (this.mesh = new THREE.InstancedMesh(
        old?.geometry ?? plumage(),
        mat,
        (old?.instanceMatrix.count ?? 4) * 2,
      ));
      m.name = 'ink-feather-wings';
      m.frustumCulled = false;
      m.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
      if (old) {
        m.position.copy(old.position);
        m.instanceMatrix.array.set(old.instanceMatrix.array);
        m.setColorAt(0, this.tint);
        m.instanceColor!.array.set(old.instanceColor!.array);
        old.removeFromParent();
        old.dispose();
      }
      this.parent.add(m);
    }
    const unfold = THREE.MathUtils.smoothstep(f.blend, 0, 1);
    const pace = f.drive ?? 0;
    const phase = p.t * 5.2;
    const amplitude = 0.16 - 0.11 * pace;
    const beat = Math.sin(phase) * amplitude;
    // A world-space Float32 instance loses entire feather widths on distant
    // continents. Let Three cancel the batch origin against the camera in
    // double precision, before any instance data reaches the GPU.
    if (!this.used) this.mesh.position.copy(anchor).divideScalar(64).round().multiplyScalar(64);
    this.pivot.position.subVectors(anchor, this.mesh.position);
    this.pivot.rotation.set(f.pitch * unfold, p.yaw, f.bank * unfold, 'YXZ');
    this.pivot.updateMatrix();
    // R selects the palette. GB carry the two coefficients of a delayed
    // tip bend, shared by both wings and interpolated with the hinge.
    this.tint.setRGB(crimson ? 1 : 0, -Math.cos(phase) * amplitude * 1.03, -beat * 0.26);
    for (const side of [-1, 1]) {
      this.hinge.rotation.set(
        0,
        -side * (0.95 * (1 - unfold) + 0.13 * pace),
        side * (beat + 0.14 + 0.42 * (1 - unfold)),
        'YZX',
      );
      this.hinge.scale.set(side * unfold, unfold, unfold);
      this.hinge.updateMatrix();
      this.mesh.setMatrixAt(this.used, this.matrix.multiplyMatrices(this.pivot.matrix, this.hinge.matrix));
      this.mesh.setColorAt(this.used++, this.tint);
    }
  }
  private readonly tint = new THREE.Color();
  end() {
    if (!this.mesh) return;
    this.mesh.count = this.used;
    if (this.used) {
      this.mesh.instanceMatrix.needsUpdate = true;
      this.mesh.instanceColor!.needsUpdate = true;
    }
  }
  dispose() {
    this.mesh?.removeFromParent();
    this.mesh?.geometry.dispose();
    this.mesh?.material.dispose();
    this.mesh?.dispose();
  }
}
