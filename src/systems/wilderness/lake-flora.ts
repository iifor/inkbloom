// Dense lakeside reed beds (芦苇荡), floating lotus pads & water lilies (荷叶睡莲),
// and weathered waterside mooring pilings (残破木桩) rendered as lightweight instanced meshes.
import * as THREE from 'three';
import { color, MAX_COLORS } from '@/content/palette';
import { ALWAYS_COLOR, GeometryBuilder } from '@/engine/render/geometry-builder';
import { makeInkMaterial, NO_SHADOW_LAYER } from '@/engine/render/ink-material';
import { hashAt } from '@/world/math/hash';
import { Rng } from '@/world/math/rng';
import type { WildChunk } from '@/world/wilderness/chunk';
import { WATER_LEVEL, type Wilderness } from '@/world/wilderness/generator';
import { aridityAt, treelineAt, waterKindAt } from '@/world/wilderness/ecology-rules';
import { pathsOf } from '@/world/wilderness/paths';
import { place, sheet } from './plant-geometry';

const VIEW = 92;
const TAU = Math.PI * 2;

// Broad arching leaves. Folded at the shoulder, tapering to a single point.
// The wind material is double-sided. One strip per leaf is sufficient.
function buildSedge(): THREE.BufferGeometry {
  const vertices: number[] = [],
    normals: number[] = [],
    indices: number[] = [];
  const rng = new Rng(9176);
  for (let i = 0; i < 21; i++) {
    const angle = 2.4 * i,
      x = Math.cos(angle),
      z = Math.sin(angle);
    const reach = rng.range(0.14, 0.62),
      height = rng.range(0.55, 1.05) - reach * 0.55;
    const width = rng.range(0.01, 0.026);
    const joint = (t: number, side: number) => {
      const r = reach * (0.18 + t * t);
      vertices.push(r * x - z * side, height * t * (1.68 - t * (0.46 + reach)), r * z + x * side);
      normals.push(x * 0.58, 0.34 + t, z * 0.58);
    };
    const a = vertices.length / 3;
    joint(0, -width * 0.5);
    joint(0, width * 0.5);
    joint(0.63, -width);
    joint(0.63, width);
    joint(1, 0);
    for (let j = a; j < a + 3; j++) indices.push(j, j + 1, j + 2);
  }
  const mesh = new THREE.BufferGeometry();
  mesh.setAttribute('position', new THREE.Float32BufferAttribute(vertices, 3));
  mesh.setAttribute('normal', new THREE.Float32BufferAttribute(normals, 3));
  mesh.setIndex(indices);
  const count = vertices.length / 3;
  const hue = Float32Array.from({ length: count }, (_, i) =>
    Math.floor(i / 5) % 3 ? color('sprout') : color('canopy'),
  );
  mesh.setAttribute('aColor', new THREE.BufferAttribute(hue, 1));
  mesh.setAttribute('aSurface', new THREE.BufferAttribute(new Float32Array(count).fill(-1), 1));
  return mesh;
}

function reedCentre(t: number): [number, number, number] {
  return [0.024 * t + 0.28 * t ** 3, t - 0.08 * t ** 4, 0.04 * t * t];
}

/** Graceful botanical lakeside reed tuft: curved tapered canes, arching sword leaves,
 *  and feathery watercolor-washed cream/wheat panicles. */
function buildReedClump(distant = false): THREE.BufferGeometry {
  const g = new GeometryBuilder();
  const rng = new Rng(719);

  const stem = new THREE.LatheGeometry(
    [0, 0.25, 0.5, 0.72, 0.86, 1].map((t) => new THREE.Vector2(0.014 * (1 - t) + 0.002, t)),
    distant ? 3 : 5,
  );
  const pos = stem.getAttribute('position');
  for (let i = 0; i < pos.count; i++) {
    const [x, y, z] = reedCentre(pos.getY(i));
    pos.setXYZ(i, pos.getX(i) + x, y, pos.getZ(i) + z);
  }
  stem.computeVertexNormals();

  const leaf = sheet(distant ? 2 : 5, distant ? 1 : 2, (t, side) => {
    const width = 0.001 + 0.028 * Math.sin(Math.PI * t) ** 0.82;
    return new THREE.Vector3(
      0.48 * t,
      0.18 * Math.sin(2.8 * t) - 0.05 * t * t - Math.abs(side) * width * 0.55,
      side * width + 0.035 * t * t,
    );
  });

  const wash: number[] = [];
  const spray = sheet(distant ? 2 : 4, distant ? 1 : 2, (t, side) => {
    const width = 0.0008 + 0.015 * Math.sin(Math.PI * t) * (1.3 - 0.7 * t);
    wash.push(0.28 + 0.52 * t + 0.14 * (1 - Math.abs(side)));
    return new THREE.Vector3(
      0.16 * t,
      0.11 * t + 0.046 * Math.sin(Math.PI * t) - Math.abs(side) * width * 0.6,
      side * width,
    );
  });

  const sprout = color('sprout');
  const grass = color('grass');
  const green = color('green');
  const straw = color('sand');
  const cream = color('cream');

  for (let i = 0; i < 7; i++) {
    const a = (i / 7) * TAU + rng.range(-0.35, 0.35);
    const r = i === 0 ? rng.range(0.04, 0.14) : rng.range(0.18, 0.66);
    const h = rng.range(1.15, 2.05);
    const x = Math.cos(a) * r;
    const z = Math.sin(a) * r;
    const yaw = a + rng.range(-0.7, 0.7);
    const tilt = rng.range(-0.1, 0.12);
    const plant = place([x, 0, z], [0, yaw, tilt], [h, h, h]);

    // Curved tapered cane
    g.meshSmooth(stem, plant, i % 3 === 0 ? grass : sprout, ALWAYS_COLOR);

    // 3 gracefully arching sword leaves fanning out along the lower half
    const twist = rng.range(0, TAU);
    for (let j = 0; j < 3; j++) {
      const size = rng.range(0.75, 1.08) - 0.1 * j;
      const pose = place(
        reedCentre(0.15 + 0.17 * j),
        [0, twist + j * 2.1, rng.range(-0.22, 0.44)],
        [size, size, size],
      );
      g.meshSmooth(leaf, pose.premultiply(plant), j === 0 && i % 3 === 0 ? green : sprout, ALWAYS_COLOR);
    }

    // Feathery nodding reed flower plume (芦花穗) at the upper quarter
    const openness = rng.range(0.7, 1.12);
    for (let j = 0; j < 8; j += distant ? 2 : 1) {
      const t = j / 8;
      const scale = 0.52 + 0.54 * Math.sin(Math.PI * (0.2 + 0.8 * t));
      const branch = place(
        reedCentre(0.72 + 0.28 * t),
        [0, twist + 2.35 * j, 0.06 + 0.48 * t],
        [scale * openness, scale, scale],
      );
      const plumeCol = (i + j) % 3 === 0 ? straw : cream;
      g.meshSmooth(spray, branch.premultiply(plant), MAX_COLORS + plumeCol, ALWAYS_COLOR, wash);
    }
  }

  stem.dispose();
  leaf.dispose();
  spray.dispose();
  return g.build();
}

/** A cluster of 3 floating lotus pads with an optional pink/cream water-lily bloom. */
function buildLotusCluster(withFlower: boolean): THREE.BufferGeometry {
  const g = new GeometryBuilder();
  const rng = new Rng(withFlower ? 913 : 911);
  const pad = new THREE.CylinderGeometry(0.42, 0.42, 0.025, 9, 1, false, 0.25, Math.PI * 1.85);
  const green = color('green');
  const leaf = color('grass');
  const m = new THREE.Matrix4();
  const q = new THREE.Quaternion();
  const e = new THREE.Euler();
  const s = new THREE.Vector3();
  const p = new THREE.Vector3();

  for (let i = 0; i < 3; i++) {
    const a = (i / 3) * Math.PI * 2 + rng.range(-0.4, 0.4);
    const r = i === 0 ? 0.1 : rng.range(0.42, 0.72);
    const sc = rng.range(0.68, 1.15);
    q.setFromEuler(e.set(0, rng.range(0, Math.PI * 2), 0));
    m.compose(p.set(Math.cos(a) * r, 0.02, Math.sin(a) * r), q, s.set(sc, 1, sc));
    g.mesh(pad, m, i % 2 === 0 ? green : leaf, ALWAYS_COLOR);
  }
  pad.dispose();

  if (withFlower) {
    const petal = new THREE.ConeGeometry(0.08, 0.22, 4);
    const pink = color('pink');
    const cream = color('cream');
    const gold = color('yellow');
    for (let i = 0; i < 6; i++) {
      const a = (i / 6) * Math.PI * 2;
      q.setFromEuler(e.set(0.65, a, 0));
      m.compose(p.set(0.1 + Math.cos(a) * 0.09, 0.11, Math.sin(a) * 0.09), q, s.set(1, 1, 1));
      g.meshSmooth(petal, m, i % 2 === 0 ? pink : cream, ALWAYS_COLOR);
    }
    const core = new THREE.SphereGeometry(0.065, 5, 4);
    m.makeTranslation(0.1, 0.12, 0);
    g.meshSmooth(core, m, gold, ALWAYS_COLOR);
    petal.dispose();
    core.dispose();
  }
  return g.build();
}

/** A pair of weathered old wooden mooring pilings poking out of calm shallows. */
function buildPilings(): THREE.BufferGeometry {
  const g = new GeometryBuilder();
  const post = new THREE.CylinderGeometry(0.11, 0.14, 1.5, 6);
  const bark = color('bark');
  const worn = color('brown');
  const m = new THREE.Matrix4();
  const q = new THREE.Quaternion();
  const e = new THREE.Euler();
  const s = new THREE.Vector3();
  const p = new THREE.Vector3();

  q.setFromEuler(e.set(0.06, 0, -0.05));
  m.compose(p.set(0, 0.45, 0), q, s.set(1, 1.1, 1));
  g.mesh(post, m, bark, ALWAYS_COLOR);
  q.setFromEuler(e.set(-0.08, 0.4, 0.07));
  m.compose(p.set(0.55, 0.3, 0.28), q, s.set(0.88, 0.85, 0.88));
  g.mesh(post, m, worn, ALWAYS_COLOR);
  post.dispose();
  return g.build();
}

export class LakeFlora {
  private readonly reedGeo = buildReedClump();
  private readonly farReedGeo = buildReedClump(true);
  private readonly sedgeGeo = buildSedge();
  private readonly lotusGeo = buildLotusCluster(false);
  private readonly lilyGeo = buildLotusCluster(true);
  private readonly pilingGeo = buildPilings();
  private readonly reedMat: THREE.ShaderMaterial;
  private readonly solidMat = makeInkMaterial();
  private readonly groups = new Map<THREE.Group, WildChunk>();

  constructor(
    private readonly root: THREE.Group,
    windMap?: THREE.Texture,
  ) {
    this.reedMat = makeInkMaterial({ side: THREE.DoubleSide, wind: windMap });
  }

  update(p: THREE.Vector3): void {
    for (const [group, c] of this.groups) {
      const size = c.n * c.cell;
      const dx = Math.max(c.x0 - p.x, p.x - (c.x0 + size), 0);
      const dz = Math.max(c.z0 - p.z, p.z - (c.z0 + size), 0);
      group.visible = dx * dx + dz * dz < VIEW * VIEW;
      if (!group.visible) continue;
      for (const obj of group.children) {
        if (!(obj instanceof THREE.InstancedMesh) || !obj.boundingSphere) continue;
        const { center, radius } = obj.boundingSphere;
        const distance = Math.hypot(center.x + c.x0 - p.x, center.z + c.z0 - p.z) - radius;
        obj.visible = distance < (obj.geometry === this.sedgeGeo ? 60 : VIEW);
        if (obj.geometry === this.reedGeo || obj.geometry === this.farReedGeo) {
          // The two variants share every root and tip. Keep the bounds of
          // the full one as a conservative envelope for the simpler sprays.
          const near = distance < (obj.geometry === this.reedGeo ? 34 : 29);
          obj.geometry = near ? this.reedGeo : this.farReedGeo;
        }
      }
    }
  }

  add(chunk: WildChunk, w: Wilderness): () => void {
    if (!chunk.hasWater) return () => {};
    // Small local groups let even a 128 m river chunk shed its far plumes.
    const sedges = new Map<number, THREE.Matrix4[]>(),
      reeds = new Map<number, THREE.Matrix4[]>();
    const add = (groups: Map<number, THREE.Matrix4[]>, m: THREE.Matrix4) => {
      const key = Math.floor(m.elements[12] / 32) * 16 + Math.floor(m.elements[14] / 32);
      let list = groups.get(key);
      if (!list) groups.set(key, (list = []));
      list.push(m.clone());
    };
    const lotuses: THREE.Matrix4[] = [];
    const lilies: THREE.Matrix4[] = [];
    const pilings: THREE.Matrix4[] = [];
    const pose = new THREE.Object3D();
    const paths = pathsOf(w);

    for (let iz = 0; iz < chunk.n; iz++) {
      for (let ix = 0; ix < chunk.n; ix++) {
        const cx = chunk.x0 + (ix + 0.5) * chunk.cell;
        const cz = chunk.z0 + (iz + 0.5) * chunk.cell;
        const y = chunk.heights[iz * chunk.n + ix]!;
        // Quick height prefilter: only shoreline & calm shallow water.
        if (y < WATER_LEVEL - 1.9 || y > WATER_LEVEL + 0.55) continue;
        // The exposed side of an ocean beach is also salt-washed. Water
        // type alone labels the dry sand a few metres inland as fresh.
        if (w.planet && (waterKindAt(w, cx, cz) !== 'fresh' || w.planet.beachCover(cx, cz) > 0.05)) continue;
        const arid = aridityAt(w, cx, cz);
        if (arid >= 0.46 || WATER_LEVEL > treelineAt(w, cx, cz) - 6) continue;
        if (w.townAt(cx, cz, 4)) continue;

        const seed = hashAt(w.seed, 'lake-flora', chunk.cx * chunk.n + ix, chunk.cz * chunk.n + iz);
        const rng = new Rng(seed);
        const basin = w.waterGuidesAt(cx, cz).basin;
        const isLake = basin > 0.12;

        // A lower fringe along wet shelves. Independent random stream keeps
        // reeds, lilies and mooring sites identical in existing worlds.
        if (
          y > WATER_LEVEL - 0.12 &&
          y < WATER_LEVEL + 0.55 &&
          arid < 0.36 &&
          paths.edgeDistance(cx, cz) > 3.5
        ) {
          const bank = new Rng(seed ^ 0x76ba4a);
          if (bank.chance(0.68)) {
            const count = bank.int(6, 13);
            for (let j = 0; j < count; j++) {
              const x = cx + bank.range(-1.75, 1.75),
                z = cz + bank.range(-1.75, 1.75);
              const level = w.heightAt(x, z);
              if (level < WATER_LEVEL - 0.085 || level > WATER_LEVEL + 0.64) continue;
              const size = bank.range(0.5, 1.28);
              pose.position.set(x - chunk.x0, level - 0.06, z - chunk.z0);
              pose.rotation.set(0, bank.next() * TAU, 0);
              pose.scale.set(size, size * bank.range(0.66, 1.08), size);
              pose.updateMatrix();
              add(sedges, pose.matrix);
            }
          }
        }

        // 1. Dense lakeside & calm-bank reed beds (芦苇荡): concentrated around lakes and islands.
        if (y >= WATER_LEVEL - 0.62 && y <= WATER_LEVEL + 0.42) {
          const chance = isLake ? 0.68 : 0.24;
          if (rng.chance(chance) && paths.edgeDistance(cx, cz) > 3.5) {
            const clumps = isLake ? rng.int(2, 4) : rng.int(1, 2);
            for (let k = 0; k < clumps; k++) {
              const rx = cx + rng.range(-1.9, 1.9);
              const rz = cz + rng.range(-1.9, 1.9);
              const ry = w.heightAt(rx, rz);
              if (ry < WATER_LEVEL - 0.65 || ry > WATER_LEVEL + 0.45) continue;
              const sc = rng.range(0.82, 1.28);
              pose.position.set(rx - chunk.x0, ry - 0.08, rz - chunk.z0);
              pose.rotation.set(0, rng.range(0, Math.PI * 2), 0);
              pose.scale.set(sc, sc * rng.range(0.9, 1.2), sc);
              pose.updateMatrix();
              add(reeds, pose.matrix);
            }
          }
        }

        // 2. Floating lotus pads & water lilies (荷叶与睡莲) on calm, shallow lake water.
        if (isLake && arid < 0.3 && y <= WATER_LEVEL - 0.22 && y >= WATER_LEVEL - 1.75) {
          if (rng.chance(0.28)) {
            const lx = cx + rng.range(-1.6, 1.6);
            const lz = cz + rng.range(-1.6, 1.6);
            if (w.heightAt(lx, lz) <= WATER_LEVEL - 0.18) {
              const sc = rng.range(0.75, 1.25);
              pose.position.set(lx - chunk.x0, WATER_LEVEL, lz - chunk.z0);
              pose.rotation.set(0, rng.range(0, Math.PI * 2), 0);
              pose.scale.set(sc, 1, sc);
              pose.updateMatrix();
              (rng.chance(0.36) ? lilies : lotuses).push(pose.matrix.clone());
            }
          }
        }

        // 3. Occasional weathered mooring pilings (湖畔老木桩) in shallow lake coves.
        if (isLake && y <= WATER_LEVEL - 0.18 && y >= WATER_LEVEL - 0.85 && rng.chance(0.018)) {
          if (paths.edgeDistance(cx, cz) > 4) {
            pose.position.set(cx - chunk.x0, WATER_LEVEL - 0.45, cz - chunk.z0);
            pose.rotation.set(0, rng.range(0, Math.PI * 2), 0);
            pose.scale.setScalar(rng.range(0.85, 1.15));
            pose.updateMatrix();
            pilings.push(pose.matrix.clone());
          }
        }
      }
    }

    if (!reeds.size && !sedges.size && !lotuses.length && !lilies.length && !pilings.length) return () => {};

    const group = new THREE.Group();
    group.name = '湖畔生态';
    group.position.set(chunk.x0, 0, chunk.z0);

    const mount = (
      geo: THREE.BufferGeometry,
      mat: THREE.Material,
      list: readonly THREE.Matrix4[],
      name: string,
    ) => {
      if (!list.length) return;
      const mesh = new THREE.InstancedMesh(geo, mat, list.length);
      mesh.name = name;
      mesh.layers.set(NO_SHADOW_LAYER);
      for (let i = 0; i < list.length; i++) mesh.setMatrixAt(i, list[i]!);
      mesh.computeBoundingSphere();
      group.add(mesh);
    };

    for (const list of reeds.values()) mount(this.reedGeo, this.reedMat, list, '芦苇荡');
    for (const list of sedges.values()) mount(this.sedgeGeo, this.reedMat, list, '岸草');
    mount(this.lotusGeo, this.solidMat, lotuses, '荷叶');
    mount(this.lilyGeo, this.solidMat, lilies, '睡莲');
    mount(this.pilingGeo, this.solidMat, pilings, '湖畔木桩');

    this.root.add(group);
    this.groups.set(group, chunk);
    return () => {
      this.groups.delete(group);
      group.removeFromParent();
      group.traverse((o) => {
        if (o instanceof THREE.InstancedMesh) o.dispose();
      });
    };
  }

  dispose(): void {
    for (const group of this.groups.keys()) {
      group.removeFromParent();
      group.traverse((o) => {
        if (o instanceof THREE.InstancedMesh) o.dispose();
      });
    }
    this.groups.clear();
    this.reedGeo.dispose();
    this.farReedGeo.dispose();
    this.sedgeGeo.dispose();
    this.lotusGeo.dispose();
    this.lilyGeo.dispose();
    this.pilingGeo.dispose();
    this.reedMat.dispose();
    this.solidMat.dispose();
  }
}
