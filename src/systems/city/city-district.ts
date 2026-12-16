import * as THREE from 'three';
import type { Building, CityLayout } from '@/world/city/layout';
import { buildDistrictHouses } from './build-city';

// Keep the original 105 m LOD switch. Begin building ahead of it and keep a wider
// buffer on the return trip so walking back and forth never rebuilds the same street.
const SHELL = 105;
const PREPARE = 132;
const RELEASE = 175;
const DETAIL_MS = 2;

/** The collision world never depends on these visual levels. Both render passes see
 * the same level, selected by the player camera even when rendering sun shadows. */
export class CityDistrict {
  readonly root = new THREE.Group();
  private readonly near = new THREE.Group();
  private readonly shell: THREE.Mesh;
  private readonly landmark?: THREE.Vector3;
  private houses?: THREE.Mesh[];
  private building?: ReturnType<typeof buildDistrictHouses>;
  private unlight: () => void;

  constructor(
    private readonly city: CityLayout,
    private readonly buildings: readonly Building[],
    private readonly center: THREE.Vector3,
    private readonly material: THREE.Material,
    base: THREE.BufferGeometry,
    far: THREE.BufferGeometry,
    private readonly light: (geometry: THREE.BufferGeometry) => () => void,
  ) {
    this.root.position.set(center.x, 0, center.z);
    const h = city.cathedral;
    if (h) {
      const half = city.size / city.chunks / 2;
      if (h.x >= center.x - half && h.x < center.x + half &&
          h.z >= center.z - half && h.z < center.z + half) {
        this.landmark = new THREE.Vector3(h.x, h.base, h.z);
      }
    }
    this.near.add(new THREE.Mesh(base, material));
    this.near.visible = false;
    this.shell = new THREE.Mesh(far, material);
    this.unlight = light(far);
    this.root.add(this.near, this.shell);
  }

  addDetail(object: THREE.Object3D): void {
    this.near.add(object);
  }

  /** Return the priority distance for work that remains, or Infinity if none. */
  select(position: THREE.Vector3, zoom: number): number {
    // The nave can cross into a neighbouring district. Keep its furnishings
    // loaded while standing at either end, even if the tile centre is behind us.
    const distance = Math.min(this.center.distanceTo(position), this.landmark?.distanceTo(position) ?? Infinity) / zoom;
    if (distance > RELEASE) {
      this.building = undefined;
      if (this.houses) {
        this.unlight();
        this.unlight = this.light(this.shell.geometry);
        for (const mesh of this.houses) {
          mesh.removeFromParent();
          mesh.geometry.dispose();
        }
        this.houses = undefined;
      }
    }
    const ready = this.houses || !this.buildings.length;
    this.near.visible = !!ready && distance < SHELL * (this.near.visible ? 1 : 0.92);
    this.shell.visible = !this.near.visible;
    return !ready && distance <= PREPARE ? distance : Infinity;
  }

  build(until: number): void {
    // The distance check uses terrain height, but the district root only offsets X/Z.
    this.building ??= buildDistrictHouses(this.city, this.buildings, this.root.position);
    do {
      const step = this.building.next();
      if (step.done) {
        this.houses = step.value.map((geometry) => new THREE.Mesh(geometry, this.material));
        this.near.add(...this.houses);
        this.unlight();
        const releases = step.value.map(this.light);
        this.unlight = () => { for (const release of releases) release(); };
        this.building = undefined;
        return;
      }
    } while (performance.now() < until);
  }

  dispose(): void {
    this.unlight();
    this.building = undefined;
    // The remaining meshes and shared material are disposed by the city root.
  }
}

/** A single shared time budget per town, even at a four-district junction. */
export function updateDistricts(districts: readonly CityDistrict[], position: THREE.Vector3, zoom: number): boolean {
  let next: CityDistrict | undefined;
  let nearest = Infinity;
  for (const district of districts) {
    const distance = district.select(position, zoom);
    if (distance < nearest) {
      nearest = distance;
      next = district;
    }
  }
  next?.build(performance.now() + DETAIL_MS);
  return nearest >= SHELL;
}
