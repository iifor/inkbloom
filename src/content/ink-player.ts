import { ROLE_ATTACKS } from './role-combat';
import { inkPlayerModel } from './player-model-roster';
import { STARTING_INK_MODEL } from './wild-models';
import { ENEMIES } from './enemies';
import { inkStrength, inkForm, INK_GROWTH, type PlayerInfection } from '@/world/infection';

export function inkStats(form: PlayerInfection, model: string = STARTING_INK_MODEL) {
  const count = inkStrength(form);
  const enemy = ENEMIES[inkForm(form.kills)];
  const attack = ROLE_ATTACKS[inkPlayerModel(model)?.key ?? STARTING_INK_MODEL];
  return {
    maxHp: attack.hp + count * INK_GROWTH.health,
    damage: attack.damage + enemy.attack.damage - ENEMIES[inkForm(0)].attack.damage + count * INK_GROWTH.attack,
    damageFactor: 1 / (1 + count * INK_GROWTH.resistance),
  };
}
