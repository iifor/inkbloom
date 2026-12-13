import { afterEach, expect, it, vi } from 'vitest';
import { InfectionSystem } from '@/systems/combat/infection';
import { MonsterGroup } from '@/systems/combat/monsters';
import { npcBattles } from '@/systems/combat/npc-combat';
import * as paths from '@/world/wilderness/paths';
import { headless } from './support/headless';

afterEach(() => vi.restoreAllMocks());

function fixture(steps = 8) {
  const h = headless();
  Object.assign(h.ctx, { wilderness: { townAt: () => null } });
  const site = { scene: { kind: 'wild' as const }, x: 30, y: 0.1, z: 0 };
  h.ctx.state.infectedPeople.set('traveller:cold', site);
  let ready = false,
    advanced = 0,
    closed = false,
    clock = 0;
  vi.spyOn(performance, 'now').mockImplementation(() => clock++);
  vi.spyOn(paths, 'pathsOf').mockReturnValue({
    recordTrails: (_output, run) => run(),
    supplyTrails: () => {},
    *prepare() {
      return [];
    },
    trailsNear: () => [],
    edgeDistance: () => Infinity,
    bridgeAt: () => null,
    groundAt: (_x, _z, natural) => natural,
    groundReady: () => ready,
    *prepareGround() {
      try {
        for (let i = 0; i < steps; i++) {
          advanced++;
          yield;
        }
        ready = true;
      } finally {
        closed = true;
      }
    },
  });
  h.physics.ground = () => {
    if (!ready) throw Error('Cold ground queried');
    return 0;
  };
  const spawn = vi.spyOn(MonsterGroup.prototype, 'spawn');
  const system = new InfectionSystem(h.ctx);
  return { h, site, system, spawn, status: () => ({ ready, advanced, closed }) };
}

it('starts a monster on the next frame when its terrain is already prepared', () => {
  const { system, spawn } = fixture(0);
  try {
    system.update(1 / 60);
    system.update(1 / 60);
    expect(spawn).toHaveBeenCalledTimes(1);
  } finally {
    system.dispose();
  }
});

it('prepares cold ground across frames before spawning, then retains the same living monster', () => {
  const { h, system, spawn, status } = fixture();
  try {
    system.update(1 / 60);
    expect(spawn).not.toHaveBeenCalled();
    expect(status().advanced).toBe(1);
    for (let i = 0; i < 20; i++) system.update(1 / 60);
    expect(status().ready).toBe(true);
    expect(spawn).toHaveBeenCalledTimes(1);
    const enemy = [...npcBattles(h.ctx).enemies][0]!;
    enemy.damage(1, h.ctx.player.position);
    for (let i = 0; i < 80; i++) system.update(1 / 60);
    expect(spawn).toHaveBeenCalledTimes(1);
    expect(enemy.alive()).toBe(true);
  } finally {
    system.dispose();
  }
});

it.each(['away', 'defeated', 'disposed'])('cancels pending ground work when %s', (reason) => {
  const { h, site, system, spawn, status } = fixture();
  system.update(1 / 60);
  if (reason === 'away') h.place(1000, 0, 1000);
  else if (reason === 'defeated')
    h.ctx.state.infectedPeople.set('traveller:cold', { ...site, defeated: true });
  else system.dispose();
  if (reason !== 'disposed') system.update(1 / 60);
  expect(status().closed).toBe(true);
  expect(status().ready).toBe(false);
  expect(spawn).not.toHaveBeenCalled();
  if (reason !== 'disposed') system.dispose();
});
