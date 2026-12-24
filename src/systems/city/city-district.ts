import * as THREE from 'three';
import { NO_SHADOW_LAYER, SHADOW_ONLY_LAYER } from '@/engine/render/ink-material';
import type { Building, CityLayout } from '@/world/city/layout';
import { buildDistrictHouses } from './build-city';

// Switch to the lightweight shell once window boxes and ivy are sub-pixel (70 m).
// Begin building ahead of it and keep a wide release buffer so walking back and forth
// never rebuilds the same street.
const SHELL = 70;
const PREPARE = 96;
const RELEASE = 175;
const DETAIL_MS = 2;

/** The collision world never depends on these visual levels. Detailed house meshes stay off
 * the sun-shadow layer while the lightweight shell casts identical silhouettes on SHADOW_ONLY_LAYER. */
export class CityDistrict {
  readonly root = new THREE.Group();
  private readonly near = new THREE.Group();
  private readonly shell: THREE.Mesh;
  private readonly shadowProxy: THREE.Mesh;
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
    // Cast sun shadows from the low-poly shell while detailed houses are shown, avoiding
    // ~10x redundant triangle work (ivy, window boxes, trim) in the shadow pass.
    this.shadowProxy = new THREE.Mesh(far, material);
    this.shadowProxy.layers.set(SHADOW_ONLY_LAYER);
    this.shadowProxy.visible = false;
    this.unlight = light(far);
    this.root.add(this.near, this.shell, this.shadowProxy);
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
    this.shadowProxy.visible = this.near.visible && !!this.houses;
    return !ready && distance <= PREPARE ? distance : Infinity;
  }

  build(until: number): void {
    // The distance check uses terrain height, but the district root only offsets X/Z.
    this.building ??= buildDistrictHouses(this.city, this.buildings, this.root.position);
    do {
      const step = this.building.next();
      if (step.done) {
        this.houses = step.value.map((geometry) => {
          const mesh = new THREE.Mesh(geometry, this.material);
          mesh.layers.set(NO_SHADOW_LAYER);
          return mesh;
        });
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
