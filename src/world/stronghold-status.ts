import type { Point } from './objectives';

export interface StrongholdThreat {
  readonly count: number;
  readonly nearest: Point | null;
}

/** Only describes enemies actually present, never a scheduled or imagined invasion. */
export function defenceLabel(site: '祭坛' | '墨池' | '墨泉', threat: StrongholdThreat): string {
  return threat.count > 0
    ? `${site}附近发现敌人 · 守护${site}（${threat.count} 名）`
    : `${site}暂时安全 · 可以继续探索`;
}
