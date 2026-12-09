import * as THREE from 'three';
import { WheelWater } from '../effects/wheel-water';
import { sharedGltfLoader } from '@/engine/render/gltf-loader';
import { color, PALETTE, type ColorKey } from '@/content/palette';
import type { PhysicsWorld } from '@/engine/physics/world';
import type { GeometryBuilder } from '@/engine/render/geometry-builder';
import type { CountryProp, CountrySite } from '@/world/wilderness/countryside';

const paints = [
  'brown',
  'bark',
  'sand',
  'limewash',
  'clayTile',
  'slateTile',
  'rock',
  'stone',
  'cream',
  'charcoal',
  'yellow',
  'orange',
  'green',
  'forest',
  'teal',
  'red',
] as const;
const swatches = paints.map((name) => ({ index: color(name), rgb: PALETTE[color(name)]!.rgb }));
const surfacePaint: Readonly<Record<string, ColorKey>> = {
  Timber: 'bark',
  Canvas: 'cream',
  Oars: 'brown',
  Rock: 'rock',
  Yellow: 'yellow',
  Orange: 'orange',
  Green: 'green',
  DarkGreen2: 'forest',
  Marble: 'stone',
  Statue: 'rock',
};
function pigment(r: number, g: number, b: number) {
  let index = color('stone'),
    best = Infinity;
  for (const p of swatches) {
    const d = (r - p.rgb[0]) ** 2 * 0.28 + (g - p.rgb[1]) ** 2 * 0.55 + (b - p.rgb[2]) ** 2 * 0.17;
    if (d < best) {
      best = d;
      index = p.index;
    }
  }
  return index;
}
/** Immutable templates share painted geometry. Scene-specific material is applied on cloning. */
const templates = new Map<CountryProp, Promise<THREE.Group>>();
export function countryTemplate(key: CountryProp) {
  let loaded = templates.get(key);
  if (!loaded) {
    loaded = sharedGltfLoader
      .loadAsync(`${import.meta.env.BASE_URL}models/countryside/${key}.glb`)
      .then(({ scene }) => {
        const pixel = new THREE.Color();
        scene.traverse((mesh) => {
          if (!(mesh instanceof THREE.Mesh)) return;
          const original = mesh.material as THREE.MeshStandardMaterial;
          const vertexColors = mesh.geometry.getAttribute('color');
          let painted = false;
          if (vertexColors) {
            for (let i = 0; i < vertexColors.count && !painted; i++) {
              painted = vertexColors.getX(i) !== 1 || vertexColors.getY(i) !== 1 || vertexColors.getZ(i) !== 1;
            }
          }
          // Surface treatments use discrete palette indices, one per triangle.
          if (mesh.geometry.index && painted) mesh.geometry = mesh.geometry.toNonIndexed();
          const geo = mesh.geometry,
            count = geo.getAttribute('position').count;
          const colors = geo.getAttribute('color');
          const indices = new Float32Array(count);
          if (painted && colors) {
            // Preserve the linear glTF vertex paint. The flat index still selects the
            // roof, timber or stone treatment and outlines in the world paint pass.
            let albedo = colors;
            if (original.color.r !== 1 || original.color.g !== 1 || original.color.b !== 1) {
              albedo = new THREE.BufferAttribute(new Float32Array(count * 3), 3);
              for (let i = 0; i < count; i++) {
                pixel.fromBufferAttribute(colors, i).multiply(original.color);
                albedo.setXYZ(i, pixel.r, pixel.g, pixel.b);
              }
            }
            geo.setAttribute('aPropAlbedo', albedo);
            for (let i = 0; i < count; i += 3) {
              pixel
                .setRGB(
                  (albedo.getX(i) + albedo.getX(i + 1) + albedo.getX(i + 2)) / 3,
                  (albedo.getY(i) + albedo.getY(i + 1) + albedo.getY(i + 2)) / 3,
                  (albedo.getZ(i) + albedo.getZ(i + 1) + albedo.getZ(i + 2)) / 3,
                )
                .convertLinearToSRGB();
              indices.fill(pigment(pixel.r, pixel.g, pixel.b), i, i + 3);
            }
          } else {
            pixel.copy(original.color).convertLinearToSRGB();
            const fixed = surfacePaint[original.name];
            indices.fill(fixed ? color(fixed) : pigment(pixel.r, pixel.g, pixel.b));
          }
          geo.setAttribute('aColor', new THREE.BufferAttribute(indices, 1));
          geo.setAttribute('aSurface', new THREE.BufferAttribute(new Float32Array(count).fill(-1), 1));
          geo.setAttribute('aPane', new THREE.BufferAttribute(new Float32Array(count * 2), 2));
        });
        const bounds = new THREE.Box3().setFromObject(scene, true);
        const center = bounds.getCenter(new THREE.Vector3()),
          size = bounds.getSize(new THREE.Vector3());
        scene.position.set(-center.x, -bounds.min.y, -center.z);
        const normalized = new THREE.Group();
        normalized.add(scene);
        normalized.scale.setScalar(1 / Math.max(size.x, size.z, 0.0001));
        return normalized;
      })
      .catch((error) => {
        templates.delete(key);
        throw error;
      });
    templates.set(key, loaded);
  }
  return loaded;
}

function buildMarket(
  ground: GeometryBuilder,
  site: CountrySite,
  counter: NonNullable<CountrySite['counter']>,
  heightAt: (x: number, z: number) => number,
  physics: PhysicsWorld,
  group: string,
): void {
  const { x, z, top, produce } = counter;
  const plank = color('brown'),
    leg = color('bark');
  const timber = (x0: number, y0: number, z0: number, x1: number, y1: number, z1: number, tint: number) =>
    ground.box(
      { x: x0, y: y0, z: z0 },
      { x: x1, y: y1, z: z1 },
      { px: tint, nx: tint, py: tint, ny: tint, pz: tint, nz: tint },
    );
  for (const sx of [-1, 1])
    for (const sz of [-1, 1]) {
      const lx = x + sx * 0.93,
        lz = z + sz * 0.27;
      timber(lx - 0.055, heightAt(lx, lz) - 0.08, lz - 0.055, lx + 0.055, top - 0.07, lz + 0.055, leg);
    }
  timber(x - 1.1, top - 0.08, z - 0.41, x + 1.1, top, z + 0.41, plank);
  const ridge = top + 2.05,
    eave = top + 1.52;
  for (const side of [-1.5, 1.5])
    for (const end of [-1.25, 1.25]) {
      const px = site.x + side,
        pz = site.z + end,
        base = heightAt(px, pz) - 0.08;
      timber(px - 0.065, base, pz - 0.065, px + 0.065, eave, pz + 0.065, leg);
      physics.addBox(
        group,
        { x: px - 0.065, y: base, z: pz - 0.065 },
        { x: px + 0.065, y: eave, z: pz + 0.065 },
        {},
      );
    }
  for (const end of [-1.25, 1.25])
    timber(x - 1.56, eave - 0.09, site.z + end - 0.06, x + 1.56, eave, site.z + end + 0.06, leg);
  for (let i = 0; i < 8; i++) {
    const left = x - 1.8 + i * 0.45,
      right = left + 0.45;
    const tint = color(i % 2 ? 'cream' : 'forest');
    for (const end of [-1, 1]) {
      const outer = site.z + end * 1.55;
      const frontZ = end > 0 ? outer : site.z,
        backZ = end > 0 ? site.z : outer;
      const frontY = end > 0 ? eave : ridge,
        backY = end > 0 ? ridge : eave;
      const a = { x: left, y: frontY, z: frontZ },
        b = { ...a, x: right };
      const d = { x: left, y: backY, z: backZ },
        c = { ...d, x: right };
      ground.quad(a, b, c, d, { x: 0, y: 0.95, z: end * 0.32 }, tint);
      ground.quad(d, c, b, a, { x: 0, y: -0.95, z: -end * 0.32 }, tint);
      timber(left, eave - 0.16, outer - 0.015, right, eave, outer + 0.015, tint);
    }
  }
  const fruit = new THREE.SphereGeometry(1, 7, 4);
  const transform = new THREE.Matrix4();
  const pumpkin = produce === 'Pumpkin';
  for (const tray of [-0.68, 0, 0.68]) {
    const cx = x + tray;
    for (const edge of [-0.29, 0.29]) {
      timber(cx + edge - 0.02, top, z - 0.3, cx + edge + 0.02, top + 0.09, z + 0.3, leg);
      timber(cx - 0.28, top, z + edge - 0.02, cx + 0.28, top + 0.09, z + edge + 0.02, plank);
    }
    for (const row of [-1, 1])
      for (const col of [-1, 1]) {
        const px = cx + col * 0.135,
          pz = z + row * 0.13;
        const ry = pumpkin ? 0.115 : 0.055;
        transform.makeScale(pumpkin ? 0.13 : 0.055, ry, 0.13).setPosition(px, top + ry, pz);
        ground.mesh(fruit, transform, color(pumpkin ? 'orange' : produce === 'Corn' ? 'yellow' : 'sand'));
        if (pumpkin)
          timber(px - 0.013, top + ry * 1.9, pz - 0.013, px + 0.013, top + ry * 2.22, pz + 0.013, leg);
      }
  }
  fruit.dispose();
  physics.addBox(group, { x: x - 1.1, y: top - 1.1, z: z - 0.41 }, { x: x + 1.1, y: top, z: z + 0.41 }, {});
}

type MillMotion = { site: CountrySite; rotor: THREE.Object3D; water?: WheelWater };

export class CountrysideProps {
  private readonly plots = new Set<{ x0: number; x1: number; z0: number; z1: number }>();
  clearFootprint(x: number, z: number, hw: number, hd: number) {
    const plot = { x0: x - hw, x1: x + hw, z0: z - hd, z1: z + hd };
    this.plots.add(plot);
    return () => {
      this.plots.delete(plot);
    };
  }
  cultivated(x: number, z: number): boolean {
    for (const p of this.plots) if (x >= p.x0 && x <= p.x1 && z >= p.z0 && z <= p.z1) return true;
    return false;
  }
  private readonly motion = new Set<MillMotion>();
  private paintedMaterial?: THREE.ShaderMaterial;
  constructor(
    private readonly root: THREE.Group,
    private readonly material: THREE.Material,
    private readonly physics: PhysicsWorld,
  ) {}

  private materialFor(mesh: THREE.Mesh): THREE.Material {
    if (!mesh.geometry.hasAttribute('aPropAlbedo') || !(this.material instanceof THREE.ShaderMaterial))
      return this.material;
    if (!this.paintedMaterial) {
      const base = this.material;
      const material = new THREE.ShaderMaterial({
        vertexShader: base.vertexShader,
        fragmentShader: base.fragmentShader,
        defines: { ...base.defines, PROP_ALBEDO: '' },
        uniforms: base.uniforms,
        side: base.side,
      });
      base.addEventListener('dispose', () => material.dispose());
      this.paintedMaterial = material;
    }
    return this.paintedMaterial;
  }

  add(
    sites: readonly CountrySite[],
    group: string,
    ground: GeometryBuilder,
    heightAt: (x: number, z: number) => number,
  ): () => void {
    for (const site of sites) {
      if (site.counter) buildMarket(ground, site, site.counter, heightAt, this.physics, group);
      if (!site.landing) continue;
      const { dx, dz, deck } = site.landing;
      const timber = (
        along: number,
        side: number,
        length: number,
        width: number,
        bottom: number,
        top: number,
        tint: number,
      ) => {
        const x = site.x + dx * along + dz * side,
          z = site.z + dz * along - dx * side;
        const hx = (Math.abs(dx) * length + Math.abs(dz) * width) / 2;
        const hz = (Math.abs(dz) * length + Math.abs(dx) * width) / 2;
        ground.box(
          { x: x - hx, y: bottom, z: z - hz },
          { x: x + hx, y: top, z: z + hz },
          { px: tint, nx: tint, py: tint, ny: tint, pz: tint, nz: tint },
        );
      };
      for (let i = 0; i < 13; i++)
        timber(1.8 + i * 0.28, 0, 0.27, 1.35, deck - 0.13, deck, color(i % 4 ? 'brown' : 'bark'));
      for (const along of [1.9, 4.65])
        for (const side of [-0.52, 0.52]) {
          const bed = heightAt(site.x + dx * along + dz * side, site.z + dz * along - dx * side);
          const bollard = along === 1.9 && side === 0.52;
          const top = deck + (bollard ? 0.38 : 0.04);
          timber(along, side, 0.17, 0.17, Math.min(bed - 0.12, deck - 0.2), top, color('bark'));
          if (bollard) {
            const x = site.x + dx * along + dz * side, z = site.z + dz * along - dx * side;
            this.physics.addBox(group, { x: x - 0.085, y: deck, z: z - 0.085 },
              { x: x + 0.085, y: top, z: z + 0.085 });
          }
        }
      const x = site.x + dx * 3.48,
        z = site.z + dz * 3.48;
      const hx = Math.abs(dx) * 1.82 + Math.abs(dz) * 0.675,
        hz = Math.abs(dz) * 1.82 + Math.abs(dx) * 0.675;
      this.physics.addBox(
        group,
        { x: x - hx, y: deck - 0.15, z: z - hz },
        { x: x + hx, y: deck, z: z + hz },
        { tag: 'walk-surface' },
      );
    }
    const crops = sites.filter((s) => /_[1-4]$/.test(s.model));
    const rowWidth = crops[0]?.model.startsWith('Wheat') ? 0.2 : 0.43;
    const plot = crops.length
      ? {
          x0: Math.min(...crops.map((s) => s.x)) - rowWidth,
          x1: Math.max(...crops.map((s) => s.x)) + rowWidth,
          z0: Math.min(...crops.map((s) => s.z)) - 0.45,
          z1: Math.max(...crops.map((s) => s.z)) + 0.45,
        }
      : null;
    if (plot) {
      this.plots.add(plot);
      const rows = [...new Set(crops.map(c => c.x))].sort((a, b) => a - b);
      const spacing = rows.length > 1 ? rows[1]! - rows[0]! : rowWidth * 2;
      const sections = Math.ceil((plot.z1 - plot.z0) / 0.32);
      // Each shared furrow uses identical vertices. Only the outside fades into turf.
      const point = (row: number, across: number, j: number) => {
        const u = row + across;
        const t = j / sections;
        const z = plot.z0 + (plot.z1 - plot.z0) * t +
          0.14 * Math.sin(u * 1.7 + plot.x0) + 0.06 * Math.cos(u * 3.2 - t * 2.5);
        const x = rows[row]! + across * spacing + 0.055 * Math.sin(z * 2.8 + u);
        const edge = Math.min(1, j, sections - j, (u + 0.5) * 4, (rows.length - 0.5 - u) * 4);
        const crown = Math.cos(across * Math.PI) ** 2;
        const rise = 0.018 + edge * (0.025 + crown * (0.062 + 0.022 * Math.sin(z * 3 + row)));
        return { x, y: heightAt(x, z) + rise, z };
      };
      for (let row = 0; row < rows.length; row++) {
        for (let j = 0; j < sections; j++) {
          for (let k = 0; k < 4; k++) {
            const u = k / 4 - 0.5;
            const a = point(row, u, j), b = point(row, u, j + 1);
            const c = point(row, u + 0.25, j + 1), d = point(row, u + 0.25, j);
            const normal = new THREE.Vector3().crossVectors(
              new THREE.Vector3(b.x - a.x, b.y - a.y, b.z - a.z),
              new THREE.Vector3(d.x - a.x, d.y - a.y, d.z - a.z)).normalize();
            ground.quad(a, b, c, d, normal, color('brown'), -3);
          }
        }
      }
    }
    const batch = new THREE.Group();
    const active: MillMotion[] = [];
    let released = false;
    if (sites.length) this.root.add(batch);
    for (const site of sites) {
      if (site.counter || site.model.startsWith('sea_')) continue;
      void countryTemplate(site.model)
        .then((base) => {
          if (released) return;
          const root = new THREE.Group(),
            model = base.clone(true);
          root.add(model);
          root.name = site.model;
          let rotor: THREE.Object3D | undefined;
          model.traverse((obj) => {
            if (obj instanceof THREE.Mesh) obj.material = this.materialFor(obj);
            if (/_wheel_|_fan_/.test(obj.name)) rotor = obj;
          });
          root.scale.setScalar(site.width);
          const sink = site.abandoned ? -0.14 : 0;
          root.position.set(site.x, site.y + sink + (/_[1-4]$/.test(site.model) ? 0.07 : 0), site.z);
          if (rotor || ['market', 'Column_Broken', 'Column', 'Statue_Horse'].includes(site.model)) {
            const box = new THREE.Box3().setFromObject(root, true);
            this.physics.addBox(group, box.min, box.max, {}, site.yaw);
          }
          root.rotation.y = site.yaw;
          if (site.abandoned) {
            // Weathered abandoned mill: visibly tilted/sunken, stopped wheel with no splash.
            root.rotation.z = 0.09;
            root.rotation.x = 0.04;
            if (rotor) {
              rotor.rotation.x = 0.14;
              rotor.rotation.z = (site.x * 0.7 + site.z * 0.3) % (Math.PI * 2);
            }
          }
          batch.add(root);
          if (rotor && !site.abandoned) {
            const item: MillMotion = { site, rotor };
            if (site.model === 'watermill' && rotor instanceof THREE.Mesh) {
              rotor.geometry.computeBoundingBox();
              const size = rotor.geometry.boundingBox!.getSize(new THREE.Vector3());
              const scale = rotor.getWorldScale(new THREE.Vector3()).x;
              const center = rotor.getWorldPosition(new THREE.Vector3());
              // The imported blades are offset half a pitch around the local Z axle.
              item.water = new WheelWater(center, site.yaw - Math.PI / 2, size.y * scale / 2, size.z * scale, Math.PI / 16);
              batch.add(item.water.mesh);
            }
            this.motion.add(item);
            active.push(item);
          }
        })
        .catch((error) => console.warn('Unable to place countryside model', site.model, error));
    }
    return () => {
      released = true;
      if (plot) this.plots.delete(plot);
      batch.removeFromParent();
      for (const m of active) {
        m.water?.dispose();
        this.motion.delete(m);
      }
    };
  }
  update(time: number, viewer: THREE.Vector3) {
    for (const { site, rotor, water } of this.motion) {
      const phase = time + site.x * 0.21 + site.z * 0.34;
      const speed = site.model === 'watermill' ? 0.38 * (site.wheelDirection ?? 1) : 0.54;
      rotor.rotation.z = phase * speed;
      water?.update(rotor.rotation.z, speed, viewer);
    }
  }
}
