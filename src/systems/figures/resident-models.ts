import { sharedGltfLoader, type GLTF } from '@/engine/render/gltf-loader';
import { PLAYER_MODEL_ROSTER, humanPlayerModel } from '@/content/player-model-roster';
import { Group } from 'three';
import {
  loadVillager,
  VILLAGER_MODELS,
  VILLAGER_MOTIONS,
  WATER_AIR_MOTIONS,
  VILLAGER_ROLES,
  type VillagerModel,
  type ResidentMotions,
} from './kaykit-villager';

import {
  animatedCharacters as animated,
  rpgCharacters as rpg,
  PACK_CHARACTERS,
  type PackCharacterKey,
} from '@/content/quaternius-characters';

import { FRONTIER_CHARACTERS } from '@/content/crew-characters';
import { characterDef, PLAYER_PACK_NAMES, type CharacterKey } from '@/content/characters';
import { hashAt, unit } from '@/world/math/hash';

type FrontierModel = (typeof FRONTIER_CHARACTERS)[number]['key'];
const frontier = new Map<string, string>(FRONTIER_CHARACTERS.map((c) => [c.key, c.name]));
const kaykitNames: Record<VillagerModel, string> = {
  rogue: '轻装村民',
  'rogue-hooded': '兜帽村民',
  knight: '守卫',
  barbarian: '伐木工',
  mage: '法师',
};
export type ResidentModel = (typeof PLAYER_MODEL_ROSTER.human)[number]['key'] | VillagerModel | PackCharacterKey | FrontierModel;
export const RESIDENT_MODELS: readonly ResidentModel[] = [
  ...VILLAGER_MODELS,
  ...PACK_CHARACTERS.map((c) => c.key),
  ...FRONTIER_CHARACTERS.map((c) => c.key),
];
const residentModelSet = new Set<string>(RESIDENT_MODELS);
/** Map a playable 明澜 character to its animated ResidentModel twin (if it has native GLB clips). */
export function residentModelForCharacter(character: CharacterKey): ResidentModel | null {
  const player = humanPlayerModel(character);
  if (player) return player.key;
  if (residentModelSet.has(character)) return character as ResidentModel;
  const model = characterDef(character).model;
  if (model?.startsWith('kaykit:')) {
    const key = model.slice(7);
    if (residentModelSet.has(key)) return key as ResidentModel;
  }
  return null;
}
export function residentInfo(key: ResidentModel) {
  const player = PLAYER_MODEL_ROSTER.human.find(m => m.key === key);
  if (player) return { name: player.name, collection: '弥澜', profession: null };
  if (isKayKit(key))
    return { name: kaykitNames[key], collection: 'KayKit 村民', profession: VILLAGER_ROLES[key].profession };
  const [pack, name] = key.split('/') as [string, string];
  const travellerName = frontier.get(key);
  if (travellerName)
    return {
      name: travellerName,
      collection: PLAYER_PACK_NAMES[pack as 'cube' | 'cyber' | 'platformer'],
      profession: null,
    };
  const profession = /Soldier|Knight|Warrior|Ranger/.test(name)
    ? 'guard'
    : /Witch|Wizard|Cleric/.test(name)
      ? 'mage'
      : /Worker|Viking/.test(name)
        ? 'woodcutter'
        : null;
  return pack === 'animated'
    ? ({
        name: animated[name as keyof typeof animated],
        collection: 'Quaternius · 动画角色',
        profession,
      } as const)
    : ({ name: rpg[name as keyof typeof rpg], collection: 'Quaternius · RPG 角色', profession } as const);
}
export function isKayKit(key: ResidentModel): key is VillagerModel {
  return !key.includes('/');
}

// Keep each established resident's occupation and routine for the same world seed.
const families = VILLAGER_MODELS.map((key) =>
  RESIDENT_MODELS.filter(
    (candidate) =>
      !frontier.has(candidate) && residentInfo(candidate).profession === VILLAGER_ROLES[key].profession,
  ),
);

/** Whoever lives in a house after `generation` occupants have died there: a different face,
 * voice and name, but the same trade (the family decides it), so the village keeps its jobs. */
export function successorSeed(seed: number, generation = 0): number {
  if (!(generation > 0)) return seed;
  const n = families.length, base = seed % n, rows = Math.floor(0xffffffff / n);
  return ((Math.floor(seed / n) + 1 + (hashAt(seed, 'successor:' + generation) % 4093)) % rows) * n + base;
}

/** Continent-themed resident pools (~85% local style + ~15% travellers from other continents/packs). */
const CONTINENT_MODELS: Readonly<Record<string, ReadonlySet<ResidentModel>>> = {
  // 洄禾（河谷与平原）：KayKit 村民 + 乡村/街坊基调
  洄禾: new Set<ResidentModel>([
    ...VILLAGER_MODELS,
    'animated/BaseCharacter',
    'animated/CasualFemale',
    'animated/CasualMale',
    'animated/Casual2Female',
    'animated/Casual2Male',
    'animated/Casual3Female',
    'animated/Casual3Male',
    'animated/CasualBald',
    'animated/ChefFemale',
    'animated/ChefHat',
    'animated/ChefMale',
    'animated/DoctorFemaleOld',
    'animated/DoctorFemaleYoung',
    'animated/DoctorMaleOld',
    'animated/DoctorMaleYoung',
    'animated/OldClassyFemale',
    'animated/OldClassyMale',
    'animated/WorkerFemale',
    'animated/WorkerMale',
    'animated/BlueSoldierFemale',
    'animated/BlueSoldierMale',
    'animated/Witch',
    'animated/Wizard',
  ]),
  // 枕岚（山脉与高地）：Quaternius RPG 角色 + 维京/铠甲骑士/女巫/精灵
  枕岚: new Set<ResidentModel>([
    'rpg/Cleric',
    'rpg/Monk',
    'rpg/Ranger',
    'rpg/Rogue',
    'rpg/Warrior',
    'rpg/Wizard',
    'animated/VikingFemale',
    'animated/VikingHelmet',
    'animated/VikingMale',
    'animated/KnightMale',
    'animated/KnightGoldenFemale',
    'animated/KnightGoldenMale',
    'animated/Witch',
    'animated/Wizard',
    'animated/Elf',
    'animated/OldClassyFemale',
    'animated/OldClassyMale',
    'animated/DoctorMaleOld',
    'animated/DoctorFemaleOld',
  ]),
  // 落灯（群岛与海峡）：海盗/和服/海港街坊/厨师/西装/忍者
  落灯: new Set<ResidentModel>([
    'animated/PirateFemale',
    'animated/PirateMale',
    'animated/KimonoFemale',
    'animated/KimonoMale',
    'animated/ChefFemale',
    'animated/ChefHat',
    'animated/ChefMale',
    'animated/Casual2Female',
    'animated/Casual2Male',
    'animated/SuitFemale',
    'animated/SuitMale',
    'animated/BlueSoldierFemale',
    'animated/BlueSoldierMale',
    'animated/SoldierFemale',
    'animated/SoldierMale',
    'animated/WorkerFemale',
    'animated/WorkerMale',
    'animated/Witch',
    'animated/Wizard',
    'animated/NinjaFemale',
    'animated/NinjaMale',
    'animated/NinjaMaleHair',
  ]),
  // 赭泉（旱原与绿洲）：沙地忍者/牛仔/边疆方块旅人/地精/游侠
  赭泉: new Set<ResidentModel>([
    ...FRONTIER_CHARACTERS.map((c) => c.key),
    'animated/NinjaSand',
    'animated/NinjaSandFemale',
    'animated/CowboyFemale',
    'animated/CowboyHair',
    'animated/CowboyMale',
    'animated/GoblinFemale',
    'animated/GoblinMale',
    'animated/SoldierFemale',
    'animated/SoldierMale',
    'animated/WorkerFemale',
    'animated/WorkerMale',
    'animated/Wizard',
    'animated/Witch',
    'rpg/Ranger',
    'rpg/Rogue',
    'rpg/Cleric',
    'rpg/Warrior',
  ]),
};

export function modelForResident(seed: number, continent?: string): ResidentModel {
  const family = seed % families.length;
  const roleKey = VILLAGER_MODELS[family]!;
  const profession = VILLAGER_ROLES[roleKey].profession;
  const nativeSet = continent ? CONTINENT_MODELS[continent] : undefined;
  if (nativeSet) {
    const isNative = unit(hashAt(seed, 'continent-native')) < 0.85;
    if (isNative) {
      // Give KayKit villagers extra presence in the starting river-valley continent (洄禾).
      if (continent === '洄禾' && unit(hashAt(seed, 'huihe-kaykit')) < 0.55) return roleKey;
      const pool = RESIDENT_MODELS.filter(
        (candidate) => nativeSet.has(candidate) && residentInfo(candidate).profession === profession,
      );
      if (pool.length) return pool[hashAt(seed, 'continent-model') % pool.length]!;
    } else {
      const pool = RESIDENT_MODELS.filter(
        (candidate) => !nativeSet.has(candidate) && residentInfo(candidate).profession === profession,
      );
      if (pool.length) return pool[hashAt(seed, 'visitor-model') % pool.length]!;
    }
  }
  // Add occasional travellers to civilian homes without reshuffling the established pool.
  if (profession === null && hashAt(seed, 'frontier-resident') % 6 === 0) {
    return FRONTIER_CHARACTERS[hashAt(seed, 'frontier-outfit-model') % FRONTIER_CHARACTERS.length]!.key;
  }
  const choices = families[family]!;
  return choices[Math.floor(seed / families.length) % choices.length]!;
}

const nativeLabels = {
  Death: '倒地',
  Defeat: '落败',
  Hit_React: '受击',
  Jump_Start: '起跳',
  Jump_End: '落地',
  Punch: '出拳',
  Roll: '翻滚',
  Run_Carry: '搬运奔跑',
  Walk_Carry: '搬运行走',
  Sit_Down: '坐下',
  Stand_Up: '起身',
  Idle_Weapon: '持械待机',
  Idle_Attacking: '戒备',
  Attacking_Idle: '戒备',
  RecieveHit: '受击',
  RecieveHit_2: '受击变化',
  RecieveHit_Attacking: '攻击中受击',
  Attack2: '连击',
  Bow_Draw: '拉弓',
  Run_Holding: '持弓奔跑',
  Dagger_Attack2: '匕首连击',
  Run_Weapon: '持械奔跑',
  Sword_Attack2: '挥剑连击',
  Spell2: '第二法术',
} as const;
function nativeMotions(names: readonly (keyof typeof nativeLabels)[]) {
  return Object.fromEntries(names.map((clip) => [`native-${clip}`, { clip, label: nativeLabels[clip] }]));
}
const sharedMotions = {
  idle: { clip: 'Idle', label: '待机' },
  walk: { clip: 'Walk', label: '行走' },
  run: { clip: 'Run', label: '奔跑' },
  jump: { clip: 'Jump_Loop', label: '腾空' },
  interact: { clip: 'Pickup', label: '拾取' },
  slash: { clip: 'Sword_Slash', label: '挥动' },
  shoot: { clip: 'Shoot_1_Hand', label: '瞄准动作' },
  cheer: { clip: 'Victory', label: '欢呼' },
  ...nativeMotions([
    'Death',
    'Defeat',
    'Hit_React',
    'Jump_Start',
    'Jump_End',
    'Punch',
    'Roll',
    'Run_Carry',
    'Sit_Down',
    'Stand_Up',
    'Walk_Carry',
  ]),
};
const rpgAttacks = {
  Cleric: 'Staff_Attack',
  Monk: 'Attack',
  Ranger: 'Punch',
  Rogue: 'Dagger_Attack',
  Warrior: 'Sword_Attack',
  Wizard: 'Staff_Attack',
};
const rpgExtraMotions = {
  Cleric: ['Death', 'Idle_Weapon', 'Punch', 'RecieveHit', 'RecieveHit_Attacking'],
  Monk: ['Attack2', 'Death', 'Idle_Attacking', 'RecieveHit', 'RecieveHit_2', 'Roll'],
  Ranger: [
    'Bow_Draw',
    'Death',
    'Idle_Attacking',
    'Idle_Weapon',
    'RecieveHit',
    'RecieveHit_2',
    'Roll',
    'Run_Holding',
  ],
  Rogue: ['Attacking_Idle', 'Dagger_Attack2', 'Death', 'Punch', 'RecieveHit', 'RecieveHit_2', 'Roll'],
  Warrior: [
    'Death',
    'Idle_Attacking',
    'Idle_Weapon',
    'Punch',
    'RecieveHit',
    'Roll',
    'Run_Weapon',
    'Sword_Attack2',
  ],
  Wizard: [
    'Death',
    'Idle_Attacking',
    'Idle_Weapon',
    'Punch',
    'RecieveHit',
    'RecieveHit_2',
    'Roll',
    'Run_Weapon',
    'Spell2',
  ],
} as const;
export function residentMotions(key: ResidentModel): ResidentMotions {
  if (isKayKit(key)) return VILLAGER_MOTIONS;
  if (frontier.has(key))
    return {
      idle: sharedMotions.idle,
      walk: sharedMotions.walk,
      run: sharedMotions.run,
      jump: { clip: 'Jump', label: '跳跃' },
      hit: VILLAGER_MOTIONS.hit,
      down: VILLAGER_MOTIONS.down,
      interact: { clip: 'Wave', label: '招呼' },
      // The cyber rig leads with the left hand, then extends the right.
      slash: { clip: 'Punch', label: '出拳', beat: key === 'cyber/Character' ? 0.67 : key.startsWith('cube/') ? 0.28 : 0.55 },
    };
  if (key.startsWith('inkbloom/')) return { ...sharedMotions, ...WATER_AIR_MOTIONS, jump: { clip: 'Jump', label: '跳跃' }, 'native-Jump_Loop': sharedMotions.jump, 'native-Sprint': { clip: 'Sprint', label: '冲刺' } };
  if (key === 'animated/BaseCharacter') return { ...sharedMotions, ...WATER_AIR_MOTIONS };
  if (key.startsWith('animated/')) return sharedVillageMotions;
  const name = key.slice(4) as keyof typeof rpg;
  const ranged =
    name === 'Ranger'
      ? { clip: 'Bow_Shoot', label: '射箭' }
      : name === 'Wizard' || name === 'Cleric'
        ? { clip: 'Spell1', label: '施法' }
        : null;
  return {
    ...(name !== 'Monk' ? WATER_AIR_MOTIONS : {}),
    jump: { clip: 'Jump', label: '跳跃' },
    idle: sharedMotions.idle,
    walk: sharedMotions.walk,
    run: sharedMotions.run,
    interact: { clip: 'PickUp', label: '拾取' },
    slash: { clip: rpgAttacks[name], label: '出招', beat: name === 'Monk' ? 0.60 : name === 'Cleric' ? 0.54 : undefined },
    ...(ranged ? { shoot: ranged } : {}),
    ...nativeMotions(rpgExtraMotions[name]),
  };
}
const pending = new Map<ResidentModel, Promise<GLTF>>();
const sharedVillageMotions = {
  idle: sharedMotions.idle, walk: sharedMotions.walk, run: sharedMotions.run,
  jump: sharedMotions.jump, interact: sharedMotions.interact,
  slash: { clip: 'Punch', label: '出拳', beat: 0.60 },
  hit: VILLAGER_MOTIONS.hit, down: VILLAGER_MOTIONS.down,
  ...nativeMotions(['Jump_Start', 'Jump_End']),
  'native-Sword_Slash': sharedMotions.slash,
  'native-Shoot_1_Hand': sharedMotions.shoot,
};
const villageClipNames = new Set<string>(Object.values(sharedVillageMotions).map(m => m.clip));
export function withVillageMotions(source: GLTF, donor: GLTF): GLTF {
  const own = new Set(source.animations.map(c => c.name));
  const shared = donor.animations.filter(c => villageClipNames.has(c.name) && !own.has(c.name));
  if (shared.some(c => c.tracks.some(t => t.name === 'FallGroundContact.position')) &&
      !source.scene.getObjectByName('FallGroundContact')) {
    const contact = new Group();
    contact.name = 'FallGroundContact';
    contact.add(...source.scene.children.slice());
    source.scene.add(contact);
  }
  return { ...source, animations: [...source.animations, ...shared] };
}
function packedFile(key: ResidentModel, progress?: (event: ProgressEvent) => void): Promise<GLTF> {
  let request = pending.get(key);
  if (!request) {
    request = sharedGltfLoader
      .loadAsync(`${import.meta.env.BASE_URL}models/${key.startsWith('inkbloom/') ? key : `quaternius/${key}`}.glb`, progress)
      .then(async source => {
        if (!key.startsWith('animated/') || key === 'animated/BaseCharacter') return source;
        const donor = await packedFile('animated/BaseCharacter');
        return withVillageMotions(source, donor);
      })
      .catch((error) => {
        pending.delete(key);
        throw error;
      });
    pending.set(key, request);
  }
  return request;
}
/** `progress` follows the download only when this call starts it. */
export function loadResident(key: ResidentModel, progress?: (event: ProgressEvent) => void): Promise<GLTF> {
  return isKayKit(key) ? loadVillager(key) : packedFile(key, progress);
}
