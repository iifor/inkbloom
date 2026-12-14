import { INK_ART, isSpirit, inkTiming } from './ink-pattern';
import { inkPlayerModel } from './player-model-roster';
import { roleControlEntries, roleControls, type ControlEntry } from './role-combat';
import clips from '@/content/ink-clips';
import { STARTING_INK_MODEL, type WildModelKey } from './wild-models';

export function inkAttackControl(model: WildModelKey): [string, string] | undefined {
  const role = inkPlayerModel(model);
  if (role) return roleControls(role.key)[0];
  return clips[model].Attack ? ['左键', '攻击'] : undefined;
}

export function inkControlGroups(model: WildModelKey = STARTING_INK_MODEL) {
  const native = clips[model];
  const movement: ControlEntry[] = [['WASD', '移动'], ['Shift', '奔跑'], ['F2', '飞行']];
  if (native.Jump) movement.push(['空格', '跳跃']);
  const role = inkPlayerModel(model);
  const combat: ControlEntry[] = role ? roleControlEntries(role.key) : native.Attack ? [['左键', '攻击']] : [];
  if (isSpirit(model)) {
    const art = INK_ART[model];
    combat.push(['G', art.name, art.place + art.cast + inkTiming]);
  }
  return { movement, combat };
}

export function inkControls(model?: WildModelKey): [string, string][] {
  const { movement, combat } = inkControlGroups(model);
  return [...movement, ...combat].map(([keys, action, detail]) => [keys, detail ? `${action}（${detail}）` : action]);
}
