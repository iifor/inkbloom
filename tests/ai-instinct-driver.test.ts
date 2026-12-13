import { afterEach, expect, it, vi } from 'vitest';
import { Group, MeshBasicMaterial, PerspectiveCamera, Vector3 } from 'three';
import type { OpenWorld } from '@/modes/open-world';
import { AiInstinctDriver, instinctAttack, instinctStepSafe } from '@/shell/ai-instinct-driver';
import { engineView } from '@/shell/ai-perception';
import { RoleAttackTool } from '@/systems/tools/role-attack';
import { ToolBelt } from '@/systems/tools/tool';
import { MonsterGroup } from '@/systems/combat/monsters';
import { InfectionSystem } from '@/systems/combat/infection';
import { inkFighter } from '@/systems/combat/npc-combat';
import { headless } from './support/headless';

const cleanup: (() => void)[] = [];
afterEach(() => {
  cleanup
    .splice(0)
    .reverse()
    .forEach((fn) => fn());
  vi.restoreAllMocks();
  vi.useRealTimers();
});
function setup(ink = false) {
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval', 'performance'] });
  const h = headless();
  h.physics.ground = () => 0;
  if (ink) h.ctx.state.infectedAt = { scene: { kind: 'wild' }, x: 0, y: 0, z: 0, kills: 0 };
  Object.assign(h.ctx.player, { currentLook: { character: 'yanzhou' } });
  Object.assign(h.ctx, {
    renderer: { camera: new PerspectiveCamera(70, 1, 0.1, 100) },
    interactions: { registered: [], focused: null },
  });
  Object.assign(h.ctx.input, {
    setHeld: (key: string, on: boolean) => (on ? h.held.add(key) : h.held.delete(key)),
    clear: () => h.held.clear(),
    turnDegrees: (right: number, up: number) => {
      h.ctx.player.yaw -= (right * Math.PI) / 180;
      h.ctx.player.pitch += (up * Math.PI) / 180;
      const { yaw, pitch } = h.ctx.player;
      h.ctx.player.forward.set(
        -Math.sin(yaw) * Math.cos(pitch),
        Math.sin(pitch),
        -Math.cos(yaw) * Math.cos(pitch),
      );
    },
  });
  const tool = new RoleAttackTool(h.ctx, () => 'yanzhou');
  const belt = new ToolBelt(h.ctx, [
    tool,
    { id: 'marker', name: 'mark', update() {}, hud: () => ({ lines: [], progress: null, swatch: null }) },
  ]);
  belt.select(1);
  cleanup.push(() => belt.dispose());
  const game = { ctx: h.ctx, belt } as OpenWorld;
  const view = engineView(h.ctx);
  const light = () => ({
    scene: h.ctx.scenes.active.name,
    form: h.combat.infected ? 'ink' : 'human',
    hp: h.combat.hp,
    maxHp: h.combat.maxHp,
    alive: h.combat.alive,
    observing: h.ctx.state.observing,
    position: h.ctx.player.position.toArray(),
    eye: h.ctx.player.eye.toArray(),
    yaw: h.ctx.player.yaw,
    pitch: h.ctx.player.pitch,
    grounded: h.ctx.player.grounded,
    flying: h.ctx.player.flying,
    water: h.ctx.player.waterMode,
    attack: instinctAttack(game),
  });
  const sense = vi.fn(() => ({ ...light(), ...view(true) }));
  const interrupted = vi.fn(async () => {
    h.held.clear();
  });
  const label = vi.fn();
  const driver = new AiInstinctDriver(game, light, sense, () => true, interrupted, label);
  cleanup.push(() => driver.stop());
  const tick = async (ms: number, update = (dt: number) => belt.update(dt)) => {
    for (let i = 0; i < ms; i += 50) {
      await vi.advanceTimersByTimeAsync(50);
      h.run(0.05, update, 0.01);
    }
  };
  return { h, game, driver, tick, label, sense, interrupted };
}

it('interrupts on real player damage and produces an actual ordinary attack without inference', async () => {
  const { h, game, driver, tick, label, sense, interrupted } = setup();
  const monsters = new MonsterGroup(h.ctx, h.physics, new Group(), new MeshBasicMaterial());
  monsters.spawn(0, new Vector3(0, 0, -1.5), { tag: 'village' });
  cleanup.push(() => monsters.dispose());
  await tick(500);
  expect(sense).not.toHaveBeenCalled(); // Idle AI do not add per-frame raycasts.
  h.held.add('forward');
  h.combat.damagePlayer(10, new Vector3(0, 0, -1.5), { inkMonster: true });
  await tick(1200);
  expect(interrupted).toHaveBeenCalled();
  expect(h.count('player:attack')).toBeGreaterThan(0);
  expect(h.count('monster:hit')).toBeGreaterThan(0);
  expect(label.mock.calls.some(([s]) => s.includes('受击反击'))).toBe(true);
  h.physics.addBox('wall', { x: -2, y: 0, z: -1 }, { x: 2, y: 4, z: -0.8 });
  await tick(200);
  expect(driver.active).toBe(false);
  expect(h.held.size).toBe(0);
  expect(game.belt.index).toBe(1);
  expect(driver.feedback.receipts.at(-1)).toMatchObject({ source: 'instinct', status: 'input_finished' });
});

it('ink retaliation uses the existing NPC damage path and flying ends all defensive input', async () => {
  const { h, driver, tick } = setup(true);
  const npc = inkFighter(h.ctx, h.physics, new Vector3(0, 0, -1.5), 'resident:instinct', 'villager');
  const infection = new InfectionSystem(h.ctx, undefined, true, () => 'yongchao');
  cleanup.push(() => {
    infection.dispose();
    npc.dispose();
  });
  infection.update(0.01);
  const original = npc.hp;
  h.combat.damagePlayer(10, npc.position);
  await tick(1400, (dt) => infection.update(dt));
  expect(npc.hp).toBeLessThan(original);
  const hits = h.count('ink:impact');
  h.ctx.player.flying = true;
  await tick(500, (dt) => infection.update(dt));
  expect(h.count('ink:impact')).toBe(hits);
  expect(h.held.size).toBe(0);
  expect(driver.active).toBe(false);
});

it('escapes at low health, refuses a cliff or wall, and stops and cleans up on death', async () => {
  const { h, game, driver, tick, label } = setup();
  h.combat.damagePlayer(h.combat.maxHp - 10, new Vector3(0, 0, -1.5), { inkMonster: true });
  await tick(1500);
  expect(label.mock.calls.some(([s]) => s.includes('脱离危险'))).toBe(true);
  expect(h.held.has('use')).toBe(false);
  expect(h.held.has('forward')).toBe(true);
  h.physics.ground = () => -20;
  expect(instinctStepSafe(game)).toBe(false);
  await tick(150);
  expect(h.held.has('forward')).toBe(false);
  h.combat.damagePlayer(1000, new Vector3(0, 0, -1.5));
  await tick(150);
  expect(driver.active).toBe(false);
  expect(h.held.size).toBe(0);
  driver.stop();
  expect(vi.getTimerCount()).toBe(0);
});

it('checks both collision obstacles and the landing surface', () => {
  const { h, game } = setup();
  expect(instinctStepSafe(game)).toBe(true);
  h.physics.addBox('wall', { x: -2, y: 0, z: -1.3 }, { x: 2, y: 3, z: -1 });
  expect(instinctStepSafe(game)).toBe(false);
});

it('cancels a reaction even when the replacement scene has the same display name', async () => {
  const { h, driver, tick } = setup();
  h.combat.damagePlayer(h.combat.maxHp - 10, new Vector3(0, 0, -1.5));
  await tick(300);
  expect(driver.active).toBe(true);
  Object.assign(h.ctx.scenes, { active: { ...h.ctx.scenes.active } });
  await tick(100);
  expect(driver.active).toBe(false);
  expect(h.held.size).toBe(0);
});
