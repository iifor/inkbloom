// Each held model is attached to the torso and posed by player-hold.ts.
import * as THREE from 'three';
import { WEAPONS, type WeaponKey } from '@/content/weapons';
import { heldModel } from '@/systems/tools/viewmodels';
import type { HeldItem } from '@/world/net/protocol';

/** The main hand grips the origin of this joint, with the model pointing along -z. */
export interface Prop {
  /** Forearm pronation for a cut, independent of wrist flexion. */
  gripRoll?: number;
  readonly node: THREE.Object3D;
  /** Where the other hand holds it, in its own space; null when held in one hand. */
  readonly off: THREE.Vector3 | null;
  /** The far end of the model in its own space. */
  readonly tip: THREE.Vector3;
}

/** How far each weapon's far end lies from the main hand, as the holds (player-hold.ts) were
 * laid out for: the models are scaled to it. */
const REACH: Readonly<Record<WeaponKey, number>> = {
  rifle: 0.58,
  sniper: 0.77,
  launcher: 0.56,
  katana: 0.8,
  staff: 0.78,
};

const models = new Map<WeaponKey, ReturnType<typeof heldModel>>();

/** A weapon as carried: its model (grip at the origin, pointing along -z), the other hand's
 * place and its far end. Built once and shared by every figure. */
export function weaponModel(key: WeaponKey): ReturnType<typeof heldModel> {
  let m = models.get(key);
  if (!m)
    models.set(
      key,
      (m = heldModel(
        WEAPONS.find((w) => w.key === key)!,
        REACH[key],
      )),
    );
  return m;
}

/** Create a joint using the grip and reach of its shared model. */
function weapon(torso: THREE.Object3D, key: WeaponKey): Prop {
  const node = new THREE.Object3D();
  torso.add(node);
  const m = weaponModel(key);
  return { node, off: m.off?.clone() ?? null, tip: m.tip.clone() };
}

/** A joint for each piece of equipment. */
export function buildProps(torso: THREE.Object3D): Record<HeldItem, Prop> {
  return {
    rifle: weapon(torso, 'rifle'),
    sniper: weapon(torso, 'sniper'),
    launcher: weapon(torso, 'launcher'),
    katana: weapon(torso, 'katana'),
    staff: weapon(torso, 'staff'),
  };
}
