import { ENEMIES } from './enemies';
import { TUNING } from './tuning';
import { inkStrength, inkForm, inkLevel, INK_GROWTH, type PlayerInfection } from '@/world/infection';

const kits = [
  { attack: '扑击', skill: '滑墨', help: '向前滑行 4 米', cooldown: 4, jump: 1.1 },
  { attack: '扑咬', skill: '飞扑', help: '向前扑出 5 米，撕咬前方目标', cooldown: 5, jump: 1.2 },
  { attack: '重砸', skill: '凝墨护甲', help: '获得 35 点护盾，持续 3 秒', cooldown: 8, jump: 0.8 },
] as const;

export function inkKit(kills = 0) { return kits[inkLevel(kills) - 1]!; }

export function inkStats(form: PlayerInfection) {
  const count = inkStrength(form);
  const enemy = ENEMIES[inkForm(form.kills)];
  return {
    maxHp: TUNING.combat.playerHp + count * INK_GROWTH.health,
    damage: enemy.attack.damage + count * INK_GROWTH.attack,
    damageFactor: 1 / (1 + count * INK_GROWTH.resistance),
  };
}
