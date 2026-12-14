import { readFile } from 'node:fs/promises';
import * as THREE from 'three';
import { expect, it, vi } from 'vitest';
import { sharedGltfLoader } from '@/engine/render/gltf-loader';
import { ResidentFigure } from '@/systems/figures/kaykit-villager';
import { isKayKit, loadResident, residentMotions } from '@/systems/figures/resident-models';
import { ResidentWork } from '@/systems/figures/resident-work';
import { FLOAT_EYE, ROD_EYE, ROD_LENGTH, workGeometry } from '@/systems/figures/work-geometry';
import { WATER_LEVEL } from '@/world/wilderness/water-level';

it.each(['rogue', 'animated/CasualFemale', 'rpg/Wizard'] as const)(
  '%s keeps the working hands on the bindings when changing tasks', async key => {
    const reader = vi.spyOn(sharedGltfLoader, 'loadAsync').mockImplementation(async url => {
      const path = url.slice(url.indexOf('models/'));
      const bytes = await readFile(new URL('../public/' + path, import.meta.url));
      return sharedGltfLoader.parseAsync(bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength), '');
    });
    const source = await loadResident(key).finally(() => reader.mockRestore());
    const actor = new ResidentFigure(source, 0, residentMotions(key));
    actor.root.position.set(10, 0.2, 5);
    actor.root.rotation.y = 0.71;
    const handAt = (side: 'r' | 'l') => {
      const name = isKayKit(key) ? 'handslot' + side : 'Fist_' + side.toUpperCase();
      const bone = actor.model.getObjectByName(name) ?? actor.model.getObjectByName('Fist' + side.toUpperCase());
      return bone!.getWorldPosition(new THREE.Vector3());
    };
    const checkGrip = (side: 'r' | 'l', y: number, tolerance: number) => {
      const shaft = actor.root.children[1]!.children[0]!;
      const grip = shaft.localToWorld(new THREE.Vector3(0, y, 0));
      const hand = handAt(side);
      expect(hand.distanceTo(grip), side).toBeLessThan(tolerance);
      return actor.root.worldToLocal(hand);
    };
    try {
      for (const clock of [0.12, 0.41, 0.81, 1.23]) {
        actor.update(1 / 60, false, 'idle');
        const rest = handAt('r');
        actor.workPose('chop', clock);
        expect(checkGrip('r', -0.5 + 0.15 / 1.18, 1e-6).z).toBeGreaterThan(0.17);
        actor.workPose(undefined, clock);
        expect(handAt('r').distanceTo(rest)).toBeLessThan(1e-6);
      }
      for (const phase of [0, 0.15, 0.22, 0.3, 0.42, 0.62, 0.84]) {
        actor.update(1 / 60, false, 'idle');
        actor.workPose('farm', phase * 2.65);
        // A tight grip alone would also pass if the shaft crossed the torso.
        const back = checkGrip('r', -0.51 / 1.34, 0.04);
        const front = checkGrip('l', -0.09 / 1.34, 0.04);
        expect(back.z).toBeGreaterThan(0.12);
        expect(front.z).toBeGreaterThan(back.z);
      }
      for (const clock of [0, 1.8, 3.7, 5.5]) {
        actor.update(1 / 60, false, clock === 0 ? 'idle' : 'interact');
        actor.workPose('fish', clock);
        checkGrip('r', 0, 0.09);
        checkGrip('l', 0.22, 0.09);
      }
    } finally {
      actor.dispose();
    }
  },
);

it('keeps the bowed line tied at both ends when a bank has an elevated parent', () => {
  const bank = new THREE.Group(), actor = new THREE.Group();
  bank.position.set(100, 4, -28);
  bank.add(actor);
  actor.position.y = -3.5;
  actor.rotation.y = -0.42;
  const work = new ResidentWork(new THREE.Group());
  actor.add(work.root);
  for (const clock of [0.3, 1.15, 3.3, 5.75]) {
    work.update('fish', clock, actor);
    const pole = work.root.children[0]!, line = work.root.children[2]!, float = work.root.children[3]!;
    const tip = pole.localToWorld(new THREE.Vector3(0, ROD_LENGTH, ROD_EYE));
    expect(line.getWorldPosition(new THREE.Vector3()).distanceTo(tip)).toBeLessThan(1e-6);
    const end = line.localToWorld(new THREE.Vector3(0, 1, 0));
    const eye = float.localToWorld(new THREE.Vector3(0, FLOAT_EYE, 0));
    expect(end.distanceTo(eye)).toBeLessThan(1e-6);
    expect(Math.abs(float.getWorldPosition(new THREE.Vector3()).y - WATER_LEVEL)).toBeLessThan(0.016);
  }
});

it('shares geometry across villagers and restores the correct profile on task changes', () => {
  const actor = new THREE.Group();
  const work = new ResidentWork(new THREE.Group());
  actor.add(work.root);
  const meshes = work.root.children as THREE.Mesh[];
  for (const task of ['chop', 'fish', 'farm', 'chop'] as const) {
    work.update(task, 0.3, actor);
    expect(meshes[0]!.geometry).toBe(workGeometry[task].handle);
    if (task !== 'fish') expect(meshes[1]!.geometry).toBe(workGeometry[task].head);
    const shown = meshes.filter(m => m.visible);
    expect(shown).toHaveLength(task === 'fish' ? 3 : 2);
    for (const { geometry } of shown) {
      expect(new Set(geometry.getAttribute('aColor').array).size).toBeGreaterThan(0);
      expect(geometry.getAttribute('position').array.every(Number.isFinite)).toBe(true);
      expect(geometry.getAttribute('normal').array.every(Number.isFinite)).toBe(true);
    }
  }
});
