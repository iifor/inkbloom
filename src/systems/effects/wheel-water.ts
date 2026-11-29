import * as THREE from 'three';
import { color } from '@/content/palette';
import { makeInkMaterial } from '@/engine/render/ink-material';
import { WATER_LEVEL } from '@/world/wilderness/water-level';

const blades = 16;
const lanes = 5;
const foam = color('snow'), film = color('sky');
const up = new THREE.Vector3(0, 1, 0);

/** A water film rides the outside lip. Successive parcels leave the lip at different
 * angles, so a short connected pour stretches out and breaks into falling drops. */
export class WheelWater {
  readonly mesh = new THREE.InstancedMesh(
    new THREE.IcosahedronGeometry(1, 1),
    makeInkMaterial(),
    blades * lanes * 4,
  );
  private readonly stamp = new THREE.Object3D();
  private readonly tint = new THREE.Color();
  private readonly axis = new THREE.Vector3();
  private readonly line: number;

  constructor(origin: THREE.Vector3, yaw: number, private radius: number, private width: number, private offset = 0) {
    const mesh = this.mesh;
    const vertices = mesh.geometry.getAttribute('position').count;
    mesh.geometry.setAttribute('aColor', new THREE.Float32BufferAttribute(new Float32Array(vertices), 1));
    mesh.geometry.setAttribute('aSurface', new THREE.Float32BufferAttribute(new Float32Array(vertices).fill(-1), 1));
    mesh.geometry.setAttribute('aPane', new THREE.Float32BufferAttribute(new Float32Array(vertices * 2), 2));
    mesh.position.copy(origin);
    mesh.rotation.y = yaw;
    mesh.name = 'waterwheel:lifted-water';
    mesh.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
    mesh.setColorAt(0, this.tint);
    mesh.instanceColor!.setUsage(THREE.DynamicDrawUsage);
    mesh.count = 0;
    mesh.boundingSphere = new THREE.Sphere(new THREE.Vector3(), radius * 2 + width);
    this.line = WATER_LEVEL - origin.y;
  }

  private parcel(x: number, y: number, z: number, w: number, h: number, depth: number, pigment: number) {
    const stamp = this.stamp, i = this.mesh.count++;
    stamp.position.set(x, y, z);
    stamp.scale.set(w, h, depth);
    stamp.updateMatrix();
    this.mesh.setMatrixAt(i, stamp.matrix);
    this.mesh.setColorAt(i, this.tint.setRGB(pigment, 0, 0));
  }

  update(angle: number, speed: number, viewer: THREE.Vector3) {
    const mesh = this.mesh, r = this.radius, width = this.width;
    mesh.count = 0;
    if (Math.abs(this.line) >= r || !speed || mesh.position.distanceToSquared(viewer) > 90 ** 2) return;
    const sign = Math.sign(speed), crossing = -sign * Math.acos(this.line / r);
    for (let blade = 0; blade < blades; blade++) {
      const phase = angle + this.offset + blade * Math.PI * 2 / blades;
      const travel = THREE.MathUtils.euclideanModulo(sign * (phase - crossing), Math.PI * 2);
      if (travel > 2.4) continue;
      for (let lane = 0; lane < lanes; lane++) {
        const x = (lane - 2) * width * 0.18;
        const release = 0.74 + 0.35 * (0.5 + 0.5 * Math.sin(blade * 7 + lane * 3.7));
        // Lift the film clear of the wooden edge on the rising side, even at grazing views.
        const lift = Math.min(travel * 3, 1) * width * 0.075;
        const lip = r + lift;
        if (travel < release) {
          const y = Math.max(this.line + 0.005, r * Math.cos(phase) + lift);
          this.stamp.rotation.set(phase, 0, 0);
          this.parcel(x, y, lip * Math.sin(phase), width * 0.14, width * 0.055, width * 0.09, film);
        }
        // Three staggered parcels per strip drain over the lip rather than all detaching at once.
        for (let drop = 0; drop < 3; drop++) {
          const start = release - (2 - drop) * 0.15;
          const t = (travel - start) / Math.abs(speed);
          if (t < 0) continue;
          const a = crossing + sign * start;
          const vy = -r * speed * Math.sin(a), vz = lip * speed * Math.cos(a) - sign * width * 0.32;
          const y0 = r * Math.cos(a) + lift;
          const fall = (vy + Math.sqrt(vy * vy + 19.6 * Math.max(0, y0 - this.line))) / 9.8;
          const z0 = lip * Math.sin(a);
          if (t > fall) {
            const age = (t - fall) / 0.32;
            if (age >= 1) continue;
            this.stamp.quaternion.identity();
            this.parcel(x, this.line + 0.025, z0 + vz * fall, width * (0.08 + age * 0.10),
              0.025 * (1 - age), width * (0.07 + age * 0.14), foam);
          } else {
            this.axis.set(0, vy - 9.8 * t, vz).normalize();
            this.stamp.quaternion.setFromUnitVectors(up, this.axis);
            const bead = width * (drop === 2 ? 0.037 : 0.055);
            this.parcel(x, y0 + vy * t - 4.9 * t * t, z0 + vz * t,
              bead * (1.5 + Math.max(0, 1 - 4 * t)), bead * (1.1 + Math.min(2.8, t * 6)), bead, drop === 2 ? foam : film);
          }
        }
      }
    }
    mesh.instanceMatrix.needsUpdate = true;
    mesh.instanceColor!.needsUpdate = true;
  }

  dispose() {
    this.mesh.removeFromParent();
    this.mesh.geometry.dispose();
    this.mesh.material.dispose();
    this.mesh.dispose();
  }
}
