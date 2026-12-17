import { inkControlGroups } from '@/content/ink-controls';
import { heroProfession, roleControlEntries, type ControlEntry, type ModelKey } from '@/content/role-combat';
import type { WildModelKey } from '@/content/wild-models';
import { ALTAR_REPAIR_SECONDS } from '@/world/city/liberation';

const movement: ControlEntry[] = [
  ['WASD', '移动'],
  ['Shift', '冲刺', '在深水中加快划水'],
  ['空格', '跳跃 / 二段跳', '获得纸飞机后，在空中按住可滑翔'],
  ['F2', '展开 / 收起羽翼', 'WASD 移动，空格上升，按住 Ctrl 下降至陆地自动收翼，Shift 加速'],
  ['X / Z', '坐下 / 躺下', '在平坦草地上使用，按移动键起身'],
];
const equipment: ControlEntry[] = [
  ['1 / 2 / 3', '切换装备', '依次为角色普攻、武器、墨迹标记'],
  ['左键', '攻击 / 放置标记'],
  ['右键', '使用装备副操作', '上箭蓄力、长弓凝瞄或收回标记'],
  ['Q / R / 滚轮', '切换武器'],
  ['G', '武器技能'],
];
const altar: ControlEntry = ['F', '变更身份', '在村庄祭坛或墨池处使用'];
const interaction: ControlEntry[] = [
  ['E / F', '交互 / 第二个动作', '靠近目标时查看操作提示'],
  altar,
  ['按住 E', '修复祭坛', `打退祭坛边的墨怪后，站上祭坛长按 ${ALTAR_REPAIR_SECONDS} 秒`],
  ['按住 E', '祭坛传送', '在可用的祭坛旁使用'],
  ['按住 F', '标记传送', '在墨迹标记旁使用'],
];
const system: ControlEntry[] = [
  ['U', '释放鼠标', '点击画面恢复操作'],
  ['Esc / P', '暂停与设置'],
  ['F3', '切换帧率显示', '依次显示帧率、详细信息，再关闭'],
];

// Bindings and captions are game-owned text. Keep combinations, alternatives and
// hold gestures distinct even when two keycaps wrap onto different lines.
function keycaps(binding: string): string {
  const hold = binding.startsWith('按住');
  const keys = binding.replace(/^按住\s*/, '').split(/\s+([/+])\s+/);
  return (hold ? '<span class="key-hold">长按</span>' : '') + keys.map(key =>
    key === '/' || key === '+' ? `<span class="key-join">${key}</span>` : `<kbd>${key}</kbd>`,
  ).join('');
}

function group(title: string, entries: ControlEntry[]): string {
  if (!entries.length) return '';
  return `<section class="controls-group"><h3>${title}</h3><dl>${entries.map(([keys, action, detail]) =>
    `<div class="control-row"><dt>${action}${detail ? `<small>${detail}</small>` : ''}</dt>
      <dd aria-label="${keys}">${keycaps(keys)}</dd></div>`).join('')}</dl></section>`;
}

export function controlsGuide(inkModel: WildModelKey | null, role: ModelKey | undefined, online: boolean, observing = false): string {
  const ink = inkModel !== null ? inkControlGroups(inkModel) : null;
  const job = !ink && role ? heroProfession(role) : undefined;
  const combat = observing ? [] : ink ? ink.combat : [...(role ? roleControlEntries(role) : []), ...equipment];
  const world: ControlEntry[] = observing || ink ? [altar] : interaction;
  if (ink && !observing && !online) world.push(['按住 E', '洗礼', '在明澜祭坛上使用']);
  const stats: ControlEntry = ['Tab', observing ? '查看弥澜行记' : ink ? '查看玄墨属性和技能' : '查看职业招式与分配属性点'];
  const goal: ControlEntry = observing
    ? ['J', '选择身份', '旅人可自由探索，也可以在村庄祭坛或野外墨泉接受洗礼']
    : ['J', '查看当前目标', ink ? '留住墨池和墨泉的回应，去失去回应的地方' : '守好村子，把沉进墨里的祭坛修回来'];
  return `<div class="controls-guide${ink ? ' controls-ink' : ''}" role="region" aria-labelledby="control-title">
    <header class="controls-header"><h2 id="control-title">${ink ? '玄墨操作' : '操作说明'}</h2>
      <button type="button" data-a="back"><span aria-hidden="true">←</span> 返回</button></header>
    <div class="controls-sections" tabindex="0" role="region" aria-label="操作列表">
      ${group('移动', ink ? ink.movement : movement)}${group(job ? `战斗 · ${job.name}（${job.weapon}）` : '战斗', combat)}
      ${group('交互', world)}${group('角色与界面', [goal, stats, ...system])}
    </div></div>`;
}
