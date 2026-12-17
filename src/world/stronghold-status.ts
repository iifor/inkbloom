import type { Point } from './objectives';

export interface StrongholdThreat {
  readonly count: number;
  readonly nearest: Point | null;
}

/**
 * Only describes those actually present, never a scheduled or imagined arrival. The site
 * says who is reading: villagers keep an altar, ink bodies stay connected at a pool or well.
 */
export function defenceLabel(site: '祭坛' | '墨池' | '墨泉', threat: StrongholdThreat): string {
  if (site === '祭坛')
    return threat.count > 0 ? `墨怪进村了 · 守住祭坛（${threat.count} 只）` : '祭坛安稳 · 可以继续探索';
  return threat.count > 0
    ? `有人靠近${site} · 别让这里断开（${threat.count} 人）`
    : `${site}仍有回应 · 可以继续探索`;
}
