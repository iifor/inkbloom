import { ENEMIES } from './enemies';
import { TUNING } from './tuning';
import { inkStrength, inkForm, inkLevel, INK_GROWTH, type PlayerInfection } from '@/world/infection';

const kits = [
  { attack: '快爪扑击', skill: '滑墨突袭', help: '向前疾滑 5 米', cooldown: 3, jump: 1.15 },
  { attack: '疾爪扑咬', skill: '飞扑撕咬', help: '向前飞扑 6 米，撕咬前方目标', cooldown: 3.5, jump: 1.22 },
  { attack: '墨潮重砸', skill: '凝墨护甲', help: '获得 45 点护盾，持续 4 秒', cooldown: 6, jump: 0.85 },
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
