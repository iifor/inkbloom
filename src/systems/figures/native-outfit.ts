import { BufferAttribute, type Mesh } from 'three';
import { characterDef, HAIR_COLORS, playerPack, SKIN_TONES, type Look } from '@/content/characters';
import { color } from '@/content/palette';
import { updateCharacterTint } from '@/engine/render/character-paint';
import { classifySkinnedZones } from './garment-zones';

// Match the native KayKit atlas. Weapons, shields, eyes and separate armour
// pieces keep their authored finish when a player changes clothes.
function kaykitZone(name: string, tile: number, base: number): number {
  if (!/_(Head|Body|ArmLeft|ArmRight|LegLeft|LegRight|Cape)$/.test(name)) return 0;
  if (base === color('skinLight') || base === color('skinWarm') || base === color('skinDeep')) return 5;
  if (name.endsWith('_Head')) return tile === 1 ? 3 : 0;
  if (/_Leg(Left|Right)$/.test(name)) {
    // The knight's sabatons use the steel swatches; the other two wear leather boots.
    const boots = name.startsWith('Knight_') ? tile === 3 || tile === 7 : tile === 19;
    return boots ? 4 : 2;
  }
  const accent = name.startsWith('Rogue_') ? tile === 9 : tile === 8 || (name.startsWith('Barbarian_') && tile === 9);
  return accent ? 6 : 1;
}

export class NativeOutfit {
  private last?: Look;
  private readonly parts: { mesh: Mesh; zones: Uint8Array }[] = [];

  constructor(private readonly meshes: readonly Mesh[]) {}

  apply(look: Look): void {
    const last = this.last;
    if (last && last.character === look.character && last.skin === look.skin && last.hair === look.hair &&
        last.accent === look.accent && last.coat === look.coat && last.pants === look.pants && last.boots === look.boots) return;
    this.last = { ...look };
    const defaults = characterDef(look.character).defaults;
    const classic = playerPack(look.character) === 'classic';
    const skin = classic && look.skin !== defaults.skin ? SKIN_TONES[look.skin] : undefined;
    const hair = classic && look.hair !== defaults.hair ? HAIR_COLORS[look.hair] : undefined;
    const accent = classic && look.accent !== color(defaults.accent) ? look.accent : undefined;
    const targets = [undefined, look.coat, look.pants, hair && color(hair), look.boots, skin && color(skin), accent];
    if (!this.parts.length) {
      if (targets.every(value => value === undefined)) return;
      const masked = this.meshes.some(({ geometry }) => geometry.hasAttribute('_inkdye') || geometry.hasAttribute('_swatch'));
      for (const mesh of this.meshes) {
        const g = mesh.geometry, source = g.getAttribute('_inkcolor');
        const mask = g.getAttribute('_inkdye'), tiles = g.getAttribute('_swatch');
        if (masked && !mask && !tiles) continue;
        let zones: Uint8Array;
        if (tiles) {
          zones = Uint8Array.from({ length: source.count }, (_, i) => kaykitZone(mesh.name, tiles.getX(i), source.getX(i)));
        } else if (mask) {
          // Both RPG body-mask values are trouser panels. The cloak is a separate mesh.
          const trousers = look.character.startsWith('rpg/') && mesh.name !== 'Cloak';
          zones = Uint8Array.from({ length: source.count }, (_, i) => {
            const role = mask.getX(i);
            return trousers && role ? 2 : role;
          });
        } else {
          zones = classifySkinnedZones(mesh, source);
        }
        if (!zones.some(Boolean)) continue;
        g.setAttribute('aColor', new BufferAttribute(new Float32Array(source.count), 1));
        this.parts.push({ mesh, zones });
      }
    }
    for (const { mesh, zones } of this.parts) {
      const g = mesh.geometry, base = g.getAttribute('_inkcolor'), pigment = g.getAttribute('aColor');
      for (let i = 0; i < zones.length; i++) pigment.setX(i, targets[zones[i]!] ?? base.getX(i));
      pigment.needsUpdate = true;
      if (g.hasAttribute('uv')) updateCharacterTint(g);
    }
  }
}
