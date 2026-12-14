import { existsSync, readFileSync } from 'node:fs';
import { expect, it } from 'vitest';
import { roleMove } from '@/content/role-combat';
import { controlsGuide } from '@/shell/controls-guide';
import { createWorldState, deserializeWorld, serializeWorld } from '@/world/state';

// Keep stable model keys so a saved appearance and a selected profession can differ.
it.each([
  ['inkbloom/Yanzhou', '断浪斩', '回锋', '山河印'],
  ['inkbloom/Zhutang', '绯星', '飞花', '百花绽'],
] as const)('shows the active moves for %s in the same order as combat', (model, first, next, heavy) => {
  const html = controlsGuide(null, model, false);
  expect(roleMove(model)?.name).toBe(first);
  expect(roleMove(model, 'follow')?.name).toBe(next);
  expect(roleMove(model, 'heavy')?.name).toBe(heavy);
  expect(html).toContain(first + ' → ' + next);
  expect(html).toContain(heavy);
  expect(controlsGuide(null, model, false, true)).not.toContain(first);
});

it('keeps the player entry points free of retired activities and loading assets', () => {
  for (const file of [
    'index.html',
    'src/shell/menu.ts',
    'src/shell/controls-guide.ts',
    'src/world/objectives.ts',
    'src/shell/hud.ts',
    'src/content/characters.ts',
    'src/content/role-combat.ts',
    'src/content/weapons.ts',
  ]) {
    expect(readFileSync(file, 'utf8'), file).not.toMatch(
      /重彩|画笔|绘图师|采色师|涂鸦|颜料|画室|蜡笔|世界上色|恢复颜色/,
    );
  }
  expect(existsSync('public/ui/loading/brush.webp')).toBe(false);
});

it('reads legacy activity data without restoring retired resources on the next save', () => {
  const current = createWorldState('migration', 112);
  current.inventory.ink = 37;
  current.growth.xp = 125;
  current.growth.milestones.push('city:c1_1:restored');
  for (let version = 1; version <= 20; version++) {
    const legacy = JSON.parse(serializeWorld(current));
    legacy.version = version;
    legacy.harvested = { '1,0:3': 25 };
    Object.assign(legacy.inventory, { brushTier: 3, colored: [8, 2], generic: 4 });
    const saved = JSON.parse(serializeWorld(deserializeWorld(JSON.stringify(legacy))));
    expect(saved, 'v' + version).not.toHaveProperty('harvested');
    for (const field of ['brushTier', 'colored', 'generic'])
      expect(saved.inventory, 'v' + version).not.toHaveProperty(field);
    expect(saved.inventory.ink).toBe(37);
    expect(saved.growth.xp).toBe(125);
    expect(saved.growth.milestones).toContain('city:c1_1:restored');
  }
});
