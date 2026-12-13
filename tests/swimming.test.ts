import { EventBus, type GameEvents } from '@/game/events';
import * as THREE from 'three';
import { expect, it } from 'vitest';
import { TUNING } from '@/content/tuning';
import { PhysicsWorld } from '@/engine/physics/world';
import type { GameContext } from '@/game/types';
import { PlayerSystem } from '@/systems/player/player';
import { WATER_LEVEL } from '@/world/wilderness/generator';

it.each([
  { sprint: false, thirdPerson: false }, { sprint: true, thirdPerson: false },
  { sprint: false, thirdPerson: true }, { sprint: true, thirdPerson: true },
])('crosses both banks through wading and swimming with sprint=$sprint, third person=$thirdPerson', ({ sprint, thirdPerson }) => {
  const heightAt = (x: number) => Math.min(0.4, Math.abs(x) * 0.25 - 3.2);
  const physics = new PhysicsWorld(4);
  physics.ground = heightAt;
  const ctx = {
    wilderness: { heightAt },
    scenes: { active: { ref: { kind: 'wild' }, physics } },
    input: {
      takeLook: () => ({ yaw: 0, pitch: 0 }),
      held: (key: string) => key === (thirdPerson ? 'back' : 'forward') || (key === 'sprint' && sprint),
      pressed: () => false,
    },
    combat: { alive: true },
    state: { inventory: { glider: true } },
    events: new EventBus<GameEvents>(),
    renderer: { camera: new THREE.PerspectiveCamera() },
  };
  const p = new PlayerSystem(ctx as unknown as GameContext, false, thirdPerson);
  const yaw = thirdPerson ? Math.PI / 2 : -Math.PI / 2;
  p.teleport(new THREE.Vector3(-16, heightAt(-16), 0), yaw);
  const transitions: string[] = [];
  let checkedDeep = false;
  for (let i = 0; i < 60 * 40 / TUNING.player.walkSpeed && p.position.x < 16; i++) {
    p.update(1 / 60);
    if (thirdPerson && p.waterMode === 'swimming') {
      expect(-Math.sin(p.walkYaw)).toBeCloseTo(1);
      expect(p.yaw).toBe(yaw);
    }
    if (transitions.at(-1) !== p.waterMode) transitions.push(p.waterMode);
    if (Math.abs(p.position.x) < 0.1) {
      expect(p.speed).toBeCloseTo(TUNING.player.swimSpeed * (sprint ? 1.25 : 1));
      expect(p.position.y).toBeGreaterThan(heightAt(p.position.x) + 1);
      expect(p.eye.y).toBeGreaterThan(WATER_LEVEL);
      expect(p.gliding).toBe(false);
      checkedDeep = true;
    }
  }
  expect(transitions).toEqual(['dry', 'wading', 'swimming', 'wading', 'dry']);
  expect(checkedDeep).toBe(true);
  expect(p.speed).toBeCloseTo(sprint ? TUNING.player.sprintSpeed : TUNING.player.walkSpeed);
  p.dispose();
});
