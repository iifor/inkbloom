import * as THREE from 'three';
import { expect, it, vi } from 'vitest';
import { KEYS } from '@/content/bindings';
import { TUNING } from '@/content/tuning';
import { Marker } from '@/systems/tools/marker';
import { ToolBelt } from '@/systems/tools/tool';
import { WeaponSlot } from '@/systems/tools/weapons';
import { headless } from './support/headless';

it('keeps the selected tool equipped while interacting and stows it for swimming', () => {
  const h = headless();
  const tool = {
    id: 'weapons', name: '武器', update: vi.fn(), onEquip: vi.fn(), onUnequip: vi.fn(),
    inHand: () => ({ item: 'staff' as const, aiming: false }),
    hud: () => ({ lines: [], progress: null }),
  };
  const belt = new ToolBelt(h.ctx, [tool, new Marker(h.ctx)]);
  const interactions: { focused: object | null } = { focused: {} };
  Object.assign(h.ctx, { interactions });
  h.held.add('interact');
  belt.update(0.1);
  interactions.focused = null;
  h.run(1, (dt) => belt.update(dt));
  expect(belt.inHand()).toEqual(tool.inHand());
  expect(tool.onUnequip).not.toHaveBeenCalled();
  expect(h.count('patch:applied')).toBe(0);
  Object.assign(h.ctx.player, { waterMode: 'swimming' });
  belt.update(0.1);
  expect(belt.inHand().item).toBeNull();
  expect(tool.onUnequip).toHaveBeenCalledOnce();
  Object.assign(h.ctx.player, { waterMode: 'dry' });
  belt.update(0.1);
  expect(belt.inHand()).toEqual(tool.inHand());
  expect(tool.onEquip).toHaveBeenCalledTimes(2);
  belt.dispose();
});

it('cycles equipped items with Q, R and the wheel, without changing slots', () => {
  const h = headless();
  const camera = new THREE.PerspectiveCamera(65);
  Object.assign(h.ctx, { renderer: { camera, baseFov: 65, scene: new THREE.Scene() } });
  h.ctx.state.inventory.weapons = ['staff', 'rifle', 'sniper'];
  const weapons = new WeaponSlot(h.ctx);
  const belt = new ToolBelt(h.ctx, [weapons, new Marker(h.ctx)]);
  const cycle = (key: string | undefined, wheel: number) => {
    Object.assign(h.ctx.input, { pressed: (action: string) => action === key, takeWheel: () => wheel });
    belt.update(1 / 60);
    expect(belt.active).toBe(weapons);
    return belt.inHand().item;
  };
  expect(cycle(KEYS.KeyQ, 0)).toBe('sniper');
  expect(cycle(KEYS.KeyR, 0)).toBe('staff');
  expect(cycle(undefined, 1)).toBe('rifle');
  expect(cycle(undefined, -1)).toBe('staff');
  belt.dispose();
});

it('places marks without spending inventory, caps them, and frees a slot on recall', () => {
  const h = headless();
  const marker = new Marker(h.ctx);
  const { marks, inventory } = h.ctx.state;
  const before = structuredClone(inventory);
  const click = (button: 'use' | 'alt') => {
    Object.assign(h.ctx.input, { pressed: (action: string) => action === button });
    marker.update();
  };
  marker.onEquip();
  expect(h.log.at(-1)?.payload).toMatchObject({ text: expect.stringContaining(`最多 ${TUNING.marks.max} 个`) });
  for (let n = 0; n < TUNING.marks.max; n++) {
    h.place(n * 20, 0, 0);
    click('use');
    expect(marks).toHaveLength(n + 1);
  }
  const nearest = marks.at(-1);
  click('use');
  expect(h.count('patch:rejected')).toBe(1);
  expect(marks).toHaveLength(TUNING.marks.max);
  click('alt');
  expect(marks).not.toContain(nearest);
  expect(marks).toHaveLength(TUNING.marks.max - 1);
  click('use');
  expect(marks).toHaveLength(TUNING.marks.max);
  expect(inventory).toEqual(before);
});
