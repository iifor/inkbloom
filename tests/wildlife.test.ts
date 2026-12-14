import { describe, expect, it, vi } from 'vitest';
import * as THREE from 'three';
import { createWilderness, WATER_LEVEL } from '@/world/wilderness/generator';
import * as wildlife from '@/world/wilderness/wildlife';
import { WildDeer } from '@/systems/wilderness/deer';
import { headless } from './support/headless';
import { pathsOf } from '@/world/wilderness/paths';
import { herdInCell, herdsNear } from '@/world/wilderness/wildlife';
import { finishSteps } from '@/world/math/steps';

const w = createWilderness(4242);
const herds = herdsNear(w, 0, 0, 1500);

describe('deer herds', () => {
  it('graze in meadows at the edge of the woods, the same for everyone', () => {
    expect(herds.length).toBeGreaterThan(4);
    for (const h of herds) {
      expect(h.count).toBeGreaterThanOrEqual(3);
      expect(w.climate(h.x, h.z).moisture).toBeLessThan(0.15);
      let woods = false;
      for (let k = 0; k < 8; k++) {
        const angle = (k * Math.PI) / 4;
        if (w.climate(h.x + Math.cos(angle) * 45, h.z + Math.sin(angle) * 45).moisture >= 0.15) woods = true;
      }
      expect(woods).toBe(true);
      expect(w.townAt(h.x, h.z, 60)).toBeNull();
      expect(pathsOf(w).edgeDistance(h.x, h.z)).toBeGreaterThan(9);
    }
    expect(herdInCell(createWilderness(4242), 1, 2)).toEqual(herdInCell(w, 1, 2));
  });

  it('are found nearest first', () => {
    const d = herds.map((h) => Math.hypot(h.x, h.z));
    expect(d).toEqual([...d].sort((a, b) => a - b));
  });

  it.each([[0, 0], [0.48, 0], [0, -0.55], [0.4, 0.35]])(
    'plants four hooves and bounds on terrain with gradient (%s, %s)', (dx, dz) => {
    const { ctx } = headless();
    const floor = WATER_LEVEL + 15;
    const heightAt = (x: number, z: number) => floor + dx * x + dz * z;
    Object.assign(ctx, { wilderness: { ...w, heightAt, townAt: () => null } });
    const group = new THREE.Group();
    const material = new THREE.MeshBasicMaterial();
    const scene = new WildDeer(ctx, group, material);
    vi.spyOn(wildlife, 'herdsNearSteps').mockImplementation(function* () {
      return [{ id: 'gait', x: 0, z: 0, count: 1, seed: 42 }];
    });
    finishSteps(pathsOf(ctx.wilderness).prepareGround(-32, -32, 32, 32));
    try {
      ctx.player.position.set(25, floor, 0);
      scene.update(0);
      const deer = group.children[0]!;
      const lower = deer.children[3] as THREE.InstancedMesh;
      const hoof = (index: number) => {
        const transform = new THREE.Matrix4();
        lower.getMatrixAt(index, transform);
        return new THREE.Vector3(0, -0.44, 0).applyMatrix4(transform);
      };
      const clearanceAt = (i: number) => {
        const transform = new THREE.Matrix4();
        lower.getMatrixAt(i, transform);
        const vertices = lower.geometry.getAttribute('position');
        let clearance = Infinity;
        for (let j = 0; j < vertices.count; j++) {
          const v = lower.localToWorld(new THREE.Vector3().fromBufferAttribute(vertices, j).applyMatrix4(transform));
          clearance = Math.min(clearance, v.y - heightAt(v.x, v.z));
        }
        return clearance;
      };
      for (let i = 0; i < 4; i++) expect(Math.abs(clearanceAt(i))).toBeLessThan(0.025);
      ctx.player.position.copy(deer.position);
      let foreAhead = false, hindAhead = false, lifted = false;
      const landed = [false, false, false, false];
      let airborne = false;
      for (let frame = 0; frame < 60; frame++) {
        scene.update(1 / 60);
        const front = hoof(0), hind = hoof(2);
        const spacing = front.z - hind.z;
        foreAhead ||= spacing > 1;
        hindAhead ||= spacing < 0.45;
        lifted ||= Math.abs(front.y - hind.y) > 0.12;
        if (frame > 21) {
          const heights = landed.map((_, i) => clearanceAt(i));
          airborne ||= heights.every(h => h > 0.08);
          for (let i = 0; i < 4; i++) landed[i] ||= Math.abs(heights[i]!) < 0.026;
        }
      }
      expect(foreAhead && hindAhead && lifted).toBe(true);
      expect(airborne).toBe(true);
      expect(landed).toEqual([true, true, true, true]);
    } finally {
      vi.restoreAllMocks();
      scene.dispose();
      material.dispose();
    }
  });

  it('keeps individual deer on the bank when startled beside a narrow stream and a ledge', () => {
    const { ctx } = headless();
    // The opposite bank is within the six-metre lookahead of a fleeing deer.
    const height = (x: number, z: number) => WATER_LEVEL + (x > 0 && x < 4 ? -1 : z > 10 ? 5 : 1);
    Object.assign(ctx, { wilderness: { ...w, heightAt: height, townAt: () => null } });
    const group = new THREE.Group();
    const material = new THREE.MeshBasicMaterial();
    const scene = new WildDeer(ctx, group, material);
    vi.spyOn(wildlife, 'herdsNearSteps').mockImplementation(function* () {
      return [{ id: 'bank', x: -6, z: 0, count: 6, seed: 42 }];
    });
    finishSteps(pathsOf(ctx.wilderness).prepareGround(-32, -32, 32, 32));
    vi.spyOn(Math, 'random').mockReturnValue(0.5);
    try {
      ctx.player.position.set(-14, WATER_LEVEL + 1, -6);
      let travelled = false;
      let start: THREE.Vector3[] = [];
      for (let frame = 0; frame < 300; frame++) {
        scene.update(1 / 30);
        expect(group.children).toHaveLength(6);
        if (!frame) start = group.children.map(deer => deer.position.clone());
        group.children.forEach((deer, i) => {
          // Even between terrain probes there is room for the legs on this bank.
          expect(deer.position.x).toBeLessThanOrEqual(-0.6);
          expect(deer.position.z).toBeLessThanOrEqual(9.4);
          if (deer.position.distanceTo(start[i]!) > 3) travelled = true;
        });
      }
      expect(travelled).toBe(true);
    } finally {
      vi.restoreAllMocks();
      scene.dispose();
      material.dispose();
    }
  });

  it('keeps room between herd mates at spawn, at a shared grazing spot and while fleeing', () => {
    const { ctx } = headless();
    const floor = WATER_LEVEL + 2;
    Object.assign(ctx, { wilderness: { ...w, heightAt: () => floor, townAt: () => null } });
    const group = new THREE.Group(), material = new THREE.MeshBasicMaterial();
    const scene = new WildDeer(ctx, group, material);
    vi.spyOn(wildlife, 'herdsNearSteps').mockImplementation(function* () {
      return [{ id: 'crowded', x: 0, z: 0, count: 6, seed: 3 }];
    });
    finishSteps(pathsOf(ctx.wilderness).prepareGround(-32, -32, 32, 32));
    // Simulate an occupied home range. Herd visibility is independent of ownership.
    Object.assign(ctx, { cities: { progress: () => 0 } });
    Object.assign(ctx.wilderness, { entrancesNear: () => [{ cityId: 'ink', x: 0, z: 0, size: 500 }] });
    vi.spyOn(Math, 'random').mockReturnValue(0.5);
    try {
      ctx.player.position.set(35, floor, 0);
      for (let frame = 0; frame < 720; frame++) {
        if (frame === 540) ctx.player.position.copy(group.children[0]!.position);
        scene.update(1 / 30);
        expect(group.children).toHaveLength(6);
        for (const [i, a] of group.children.entries()) {
          for (const b of group.children.slice(i + 1)) {
            expect(Math.hypot(a.position.x - b.position.x, a.position.z - b.position.z)).toBeGreaterThanOrEqual(1.699);
          }
        }
      }
    } finally {
      vi.restoreAllMocks();
      scene.dispose();
      material.dispose();
    }
  });
});
