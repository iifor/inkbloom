import { color } from '@/content/palette';
import * as THREE from 'three';
import { GeometryBuilder } from '@/engine/render/geometry-builder';
import { boundarySpans } from '@/world/city/boundary';
import { villageOutline } from '@/world/city/outline';
import { DX } from '@/world/city/site';
import { groundAt, type CityLayout } from '@/world/city/layout';
import { WATER_LEVEL } from '@/world/wilderness/water-level';
import { isGrandHubCity } from '@/world/planet/continent-gates';
import { hashAt, unit } from '@/world/math/hash';
import type { CityTile, ColliderSink } from './build-city';

/** A shallow flared hip above a timber fascia. Keep the old landing
 * heights and eave footprint on both the corner towers and the gates. */
function pavilionRoof(
  mesh: GeometryBuilder,
  x: number,
  z: number,
  hx: number,
  hz: number,
  base: number,
  top: number,
  inset: number,
  tint: number,
) {
  const lip = base + 0.14;
  const edge = color('bark');
  mesh.box(
    { x: x - hx, y: base, z: z - hz },
    { x: x + hx, y: lip, z: z + hz },
    { px: edge, nx: edge, pz: edge, nz: edge, ny: edge },
  );
  const ring = (cut: number, y: number) => [
    new THREE.Vector3(x - hx + cut, y, z + hz - cut),
    new THREE.Vector3(x + hx - cut, y, z + hz - cut),
    new THREE.Vector3(x + hx - cut, y, z - hz + cut),
    new THREE.Vector3(x - hx + cut, y, z - hz + cut),
  ];
  const rings = [ring(0, lip), ring(0.48 * inset, lip + (top - lip) * 0.32), ring(inset, top)];
  for (let j = 1; j < rings.length; j++) {
    const low = rings[j - 1]!,
      high = rings[j]!;
    for (let i = 0; i < 4; i++) {
      const k = (i + 1) % 4;
      const n = new THREE.Vector3();
      THREE.Triangle.getNormal(low[i]!, low[k]!, high[k]!, n);
      mesh.quad(low[i]!, low[k]!, high[k]!, high[i]!, n, tint);
    }
  }
  const cap = rings[2]!;
  mesh.quad(cap[0]!, cap[1]!, cap[2]!, cap[3]!, { x: 0, y: 1, z: 0 }, tint);
}

/** Merged into the existing district meshes; no materials, meshes or per-frame work added. */
export function buildBoundary(
  city: CityLayout,
  tileAt: (x: number, z: number) => CityTile,
  physics: ColliderSink,
): void {
  for (const _ of buildBoundarySteps(city, tileAt, physics)) {
    /* drain in the city worker */
  }
}

export function* buildBoundarySteps(
  city: CityLayout,
  tileAt: (x: number, z: number) => CityTile,
  physics: ColliderSink,
): Generator<void, void, void> {
  const grand = isGrandHubCity(city.chunks);
  const adobe = !!(city.arid && city.shaped);
  for (const span of boundarySpans(city)) {
    const { x, z, tx, tz, length, ix, iz } = span;
    const tile = tileAt(x, z);
    const angle = Math.atan2(-tz, tx);
    const transform = new THREE.Matrix4().makeRotationY(angle).setPosition(x, 0, z);
    const point = (u: number, v: number, y: number) => ({
      x: x + tx * u - tz * v,
      y,
      z: z + tz * u + tx * v,
    });
    const ground = (u: number) => {
      const p = point(u, 0, 0);
      return groundAt(city, p.x, p.z);
    };
    const box = (
      g: GeometryBuilder,
      u0: number,
      u1: number,
      half: number,
      y0: number,
      y1: number,
      tint: number,
    ) => {
      const part = new GeometryBuilder();
      part.box(
        { x: u0, y: y0, z: -half },
        { x: u1, y: y1, z: half },
        { px: tint, nx: tint, py: tint, ny: tint, pz: tint, nz: tint },
      );
      g.append(part, transform);
    };
    const both = (u0: number, u1: number, half: number, y0: number, y1: number, tint: number) => {
      box(tile.full, u0, u1, half, y0, y1, tint);
      box(tile.far, u0, u1, half, y0, y1, tint);
    };
    const lo = -length / 2;
    const hi = length / 2;
    const collider = (half: number, y0: number, y1: number) =>
      physics.addBox(
        `city:${city.id}`,
        { x: x + lo, y: y0, z: z - half },
        { x: x + hi, y: y1, z: z + half },
        {},
        angle,
      );
    const base = Math.min(ground(lo), ground(0), ground(hi));
    const topGround = Math.max(ground(lo), ground(0), ground(hi));
    const h = unit(hashAt(city.seed, 'boundary-detail', ix, iz));
    if (city.boundary === 'fence') {
      // Weathered timber, two rails and upright posts; open space between them remains visible.
      const timber = color('bark');
      for (const u of [lo, 0, hi]) {
        const y = ground(u);
        both(u - 0.085, u + 0.085, 0.1, y - 0.25, y + 1.22 + h * 0.08, timber);
      }
      // Short stepped rails follow slopes instead of stretching a tall solid slab across them.
      for (const [a, b] of [
        [lo, 0],
        [0, hi],
      ]) {
        const y = ground((a! + b!) / 2);
        for (const lift of [0.48, 0.96])
          both(a!, b!, 0.065, y + lift - 0.065, y + lift + 0.065, color('brown'));
      }
      // One thin collider per span keeps walking/camera collision cheap and aligned with the rails.
      collider(0.1, base - 0.25, topGround + 1.25);
    } else if (city.boundary === 'wall') {
      // Warm limewash, a stone footing and a dark coping (rammed earth + clay in desert v11).
      const top = topGround + 1.8;
      const wallTint = color(adobe ? 'sand' : 'limewash');
      const footTint = color(adobe ? 'stone' : 'rock');
      const capTint = color(adobe ? 'clayTile' : 'slateTile');
      both(lo, hi, 0.28, base - 0.35, topGround + 0.3, footTint);
      both(lo, hi, 0.24, topGround + 0.22, top, wallTint);
      both(lo, hi, 0.34, top, top + 0.12, capTint);
      if ((ix + iz) % 2 === 0) {
        both(-0.21, 0.21, 0.36, base - 0.25, top + 0.12, wallTint);
        both(-0.27, 0.27, 0.4, top + 0.12, top + 0.24, capTint);
      }
      collider(0.4, base - 0.35, top + 0.24);
    } else {
      // Low dry-stone courses for villages; taller crenellated ramparts for grand cities.
      const top = topGround + (grand ? 3.2 : 1.55);
      const baseRock = color(adobe ? 'sand' : 'rock');
      const altStone = color(adobe ? 'clayTile' : 'stone');
      box(tile.far, lo, hi, 0.48, base - 0.35, top, baseRock);
      const courses = grand ? 5 : 3;
      const stepH = (top - topGround) / courses;
      for (let row = 0; row < courses; row++) {
        const bottom = row === 0 ? base - 0.35 : topGround + row * stepH;
        const endY = topGround + (row + 1) * stepH;
        const width = 1.35;
        for (let u = lo - (row % 2) * width * 0.5; u < hi; u += width) {
          const a = Math.max(lo, u);
          const b = Math.min(hi, u + width);
          if (b - a < 0.05) continue;
          const stone = unit(hashAt(city.seed, 'boundary-stone', ix, iz, row, Math.round(u * 100)));
          box(
            tile.full,
            a + 0.012,
            b - 0.012,
            0.43 + stone * 0.05,
            bottom,
            endY - 0.012,
            stone < 0.2 ? altStone : baseRock,
          );
        }
      }
      both(lo, hi, 0.54, top - 0.05, top + 0.1, baseRock);
      const merlon = grand && (ix + iz) % 2 === 0;
      if (merlon) {
        both(-0.55, 0.55, 0.56, top + 0.1, top + 0.72, altStone);
      }
      collider(0.48, base - 0.35, top + 0.1);
      if (merlon)
        physics.addBox(
          `city:${city.id}`,
          { x: x - 0.55, y: top + 0.1, z: z - 0.56 },
          { x: x + 0.55, y: top + 0.72, z: z + 0.56 },
          {},
          angle,
        );
    }
    yield;
  }
  // Grand cities (chunks >= 4): add 4 corner watchtowers and tall gatehouses for an unmistakable skyline.
  if (grand) {
    const stone = color(adobe ? 'sand' : 'stone');
    const rock = color(adobe ? 'clayTile' : 'rock');
    const slate = color(adobe ? 'clayTile' : 'slateTile');
    const timber = color('bark');
    const gold = color('yellow');
    const addBox = (
      tile: CityTile,
      x0: number,
      y0: number,
      z0: number,
      x1: number,
      y1: number,
      z1: number,
      tint: number,
      roofInset?: number,
    ) => {
      const c = { px: tint, nx: tint, py: tint, ny: tint, pz: tint, nz: tint };
      for (const mesh of [tile.full, tile.far]) {
        const cx = (x0 + x1) / 2,
          cz = (z0 + z1) / 2;
        const hx = (x1 - x0) / 2,
          hz = (z1 - z0) / 2;
        if (roofInset !== undefined) {
          pavilionRoof(mesh, cx, cz, hx, hz, y0, y1, roofInset, tint);
        } else {
          mesh.box({ x: x0, y: y0, z: z0 }, { x: x1, y: y1, z: z1 }, c);
          if (tint === timber) {
            // Pairs of dark shutters separated by narrow timber uprights.
            for (const [dx, dz] of [
              [1, 0],
              [0, 1],
              [-1, 0],
              [0, -1],
            ] as const) {
              const width = Math.abs(dx) * hz + Math.abs(dz) * hx;
              const bays = Math.max(2, Math.round(width / 0.92));
              const point = (u: number, y: number) => ({
                x: cx + dx * (hx + 0.025) + dz * u,
                y,
                z: cz + dz * (hz + 0.025) - dx * u,
              });
              for (let j = 0; j < bays; j++) {
                const u = width * ((2 * j + 1) / bays - 1);
                const half = width / bays - 0.16;
                for (const side of [-1, 1]) {
                  const l = u + (side < 0 ? -half : 0.05),
                    r = u + (side < 0 ? -0.05 : half);
                  mesh.quad(
                    point(l, y0 + 0.33),
                    point(r, y0 + 0.33),
                    point(r, y1 - 0.35),
                    point(l, y1 - 0.35),
                    { x: dx, y: 0, z: dz },
                    color('glass'),
                  );
                }
              }
            }
          }
        }
      }
      // Use the same extents for the bridge, roofs and piers at both detail levels.
      physics.addBox(`city:${city.id}`, { x: x0, y: y0, z: z0 }, { x: x1, y: y1, z: z1 }, {});
    };
    const inset = city.cell * 0.75;
    let corners: [number, number][];
    if (city.shaped) {
      // Anchor watchtowers to the organic village outline (only on dry banks), not empty square corners.
      const pts = villageOutline(city).points;
      corners = [];
      for (let q = 0; q < 4; q++) {
        const p = pts[Math.floor(((q + 0.5) / 4) * pts.length) % pts.length]!;
        if (groundAt(city, p.x, p.z) > WATER_LEVEL + 0.5) corners.push([p.x, p.z]);
      }
    } else {
      corners = [
        [city.ox + inset, city.oz + inset],
        [city.ox + city.size - inset, city.oz + inset],
        [city.ox + inset, city.oz + city.size - inset],
        [city.ox + city.size - inset, city.oz + city.size - inset],
      ];
    }
    for (const [cx, cz] of corners) {
      const gy = groundAt(city, cx, cz);
      const tile = tileAt(cx, cz);
      if (adobe) {
        // Stepped desert mudbrick watchtower with flat parapet & timber framing (no alpine slate roof).
        addBox(tile, cx - 2.6, gy - 1.2, cz - 2.6, cx + 2.6, gy + 7.4, cz + 2.6, stone);
        addBox(tile, cx - 2.85, gy + 7.2, cz - 2.85, cx + 2.85, gy + 7.85, cz + 2.85, rock);
        addBox(tile, cx - 2.2, gy + 7.85, cz - 2.2, cx + 2.2, gy + 9.4, cz + 2.2, stone);
        addBox(tile, cx - 2.45, gy + 9.4, cz - 2.45, cx + 2.45, gy + 10.05, cz + 2.45, rock);
      } else {
        // Stone watchtower bastion + overhanging timber eaves + tiered slate roof
        addBox(tile, cx - 2.6, gy - 1.2, cz - 2.6, cx + 2.6, gy + 7.4, cz + 2.6, rock);
        addBox(tile, cx - 2.9, gy + 7.2, cz - 2.9, cx + 2.9, gy + 7.75, cz + 2.9, stone);
        addBox(tile, cx - 2.1, gy + 7.75, cz - 2.1, cx + 2.1, gy + 9.4, cz + 2.1, timber);
        addBox(tile, cx - 3.1, gy + 9.2, cz - 3.1, cx + 3.1, gy + 9.85, cz + 3.1, slate, 1.34);
        addBox(tile, cx - 2.0, gy + 9.85, cz - 2.0, cx + 2.0, gy + 10.65, cz + 2.0, slate, 1.28);
        addBox(tile, cx - 0.7, gy + 10.65, cz - 0.7, cx + 0.7, gy + 11.4, cz + 0.7, gold, 0.59);
      }
      yield;
    }
    // Tall double-pier gatehouses spanning each main city gate (leaving the roadway clear below).
    for (const gate of city.gates) {
      const gx = city.ox + (gate.ix + 0.5) * city.cell;
      const gz = city.oz + (gate.iz + 0.5) * city.cell;
      const gy = groundAt(city, gx, gz);
      const tile = tileAt(gx, gz);
      // The gate direction points down the road. The bridge spans across it.
      const alongX = DX[gate.dir] === 0;
      const span = 5.4;
      const pier = 1.65;
      for (const side of [-1, 1]) {
        const px = alongX ? gx + side * span : gx;
        const pz = alongX ? gz : gz + side * span;
        const footing = Math.min(gy, groundAt(city, px, pz)) - 1.2;
        addBox(tile, px - pier, footing, pz - pier, px + pier, gy + 6.4, pz + pier, rock);
        addBox(
          tile,
          px - pier - 0.2,
          gy + 6.2,
          pz - pier - 0.2,
          px + pier + 0.2,
          gy + 6.7,
          pz + pier + 0.2,
          stone,
        );
      }
      // Overhead gatehouse bridge & roof spanning clear above the street (y >= gy + 5.2)
      const hx = alongX ? span + pier + 0.6 : pier + 0.9;
      const hz = alongX ? pier + 0.9 : span + pier + 0.6;
      addBox(tile, gx - hx, gy + 5.3, gz - hz, gx + hx, gy + 7.2, gz + hz, stone);
      if (adobe) {
        addBox(tile, gx - hx * 0.9, gy + 7.2, gz - hz * 0.9, gx + hx * 0.9, gy + 8.6, gz + hz * 0.9, stone);
        addBox(tile, gx - hx * 0.95, gy + 8.6, gz - hz * 0.95, gx + hx * 0.95, gy + 9.2, gz + hz * 0.95, rock);
      } else {
        addBox(
          tile,
          gx - hx * 0.82,
          gy + 7.2,
          gz - hz * 0.82,
          gx + hx * 0.82,
          gy + 9.0,
          gz + hz * 0.82,
          timber,
        );
        addBox(
          tile,
          gx - hx - 0.5,
          gy + 8.85,
          gz - hz - 0.5,
          gx + hx + 0.5,
          gy + 9.6,
          gz + hz + 0.5,
          slate,
          1.54,
        );
        addBox(
          tile,
          gx - hx * 0.65,
          gy + 9.6,
          gz - hz * 0.65,
          gx + hx * 0.65,
          gy + 10.4,
          gz + hz * 0.65,
          slate,
          1.42,
        );
      }
      yield;
    }
  }
}
