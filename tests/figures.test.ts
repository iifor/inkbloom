import { WILD_MODELS } from '@/content/wild-models';
import { readFile } from 'node:fs/promises';
import * as THREE from 'three';
import { sharedGltfLoader } from '@/engine/render/gltf-loader';
import { describe, expect, it } from 'vitest';
import { CHARACTERS } from '@/content/characters';
import { ENEMIES, type EnemyDef, enemyIndex } from '@/content/enemies';
import { color } from '@/content/palette';
import { MonsterFigures, type Pose, monsterRig, posedTop } from '@/systems/combat/monster-figure';
import { InkAnimal } from '@/systems/combat/ink-animal';
import { FigureRenderer, rigTop } from '@/systems/figures/figure';
import { type PlayerPose, characterRig, posePlayer } from '@/systems/figures/player-figure';
import { heldIn } from '@/systems/figures/player-hold';
import { weaponModel } from '@/systems/figures/player-props';
import { HELD_ITEMS } from '@/world/net/protocol';

const rest: Pose = {
  x: 0,
  y: 0,
  z: 0,
  yaw: 0,
  walk: 0,
  stride: 0,
  attack: -1,
  hurt: 0,
  air: false,
  dying: -1,
  t: 0,
  colors: [color('red')],
};

const standing: PlayerPose = {
  x: 0,
  y: 0,
  z: 0,
  yaw: 0,
  pitch: 0,
  walk: 0,
  stride: 0,
  air: false,
  glide: false,
  hurt: 0,
  dying: -1,
  t: 0,
};

describe('player figures', () => {
  it('retains the unit mesh when an instance buffer grows and releases it once', () => {
    const parent = new THREE.Group();
    const material = new THREE.MeshBasicMaterial();
    const figures = new FigureRenderer(parent, material);
    const part = { shape: 'blob' as const, node: new THREE.Object3D(), paint: 'ink' };
    figures.add([part], () => color('ink'));
    const geometry = (parent.children[0] as THREE.InstancedMesh).geometry;
    let released = 0;
    geometry.addEventListener('dispose', () => released++);
    figures.add(Array(512).fill(part), () => color('ink'));
    expect(parent.children).toHaveLength(1);
    expect((parent.children[0] as THREE.InstancedMesh).geometry).toBe(geometry);
    expect(released).toBe(0);
    figures.dispose();
    expect(released).toBe(1);
    material.dispose();
  });

  // design: every character fits the shared hit box (head centred at 1.62 m) and stands 1.75–1.85 m
  for (const c of CHARACTERS)
    it(`${c.name} fits the shared hit box`, () => {
      const r = characterRig(c.key);
      const top = rigTop(r.root, r.parts);
      // hats and hoods stick up a little; the head itself must not
      expect(top).toBeGreaterThan(1.75);
      expect(top).toBeLessThan(2.05);
      const head = new THREE.Vector3().setFromMatrixPosition(r.head.matrixWorld);
      expect(head.y + 0.15).toBeCloseTo(1.62, 1);
    });

  it('draws every part of every figure, growing past the first batch', () => {
    const parent = new THREE.Group();
    // PlayerFigures now streams authored meshes. Exercise instancing with the rig parts directly.
    const material = new THREE.MeshBasicMaterial();
    const figures = new FigureRenderer(parent, material);
    const rigs = CHARACTERS.map((c) => characterRig(c.key));
    const parts = rigs.reduce((n, r) => n + r.parts.length, 0);
    figures.begin();
    for (let i = 0; i < 10; i++)
      for (const rig of rigs) {
        posePlayer(rig, { ...standing, x: i });
        rig.root.updateMatrixWorld(true);
        figures.add(rig.parts, () => color('ink'));
      }
    figures.end();
    const drawn = parent.children.reduce((n, m) => n + (m as THREE.InstancedMesh).count, 0);
    expect(drawn).toBe(parts * 10);
    figures.dispose();
    material.dispose();
  });
});

describe('player figures: what they hold', () => {
  const world = (o: THREE.Object3D, local?: THREE.Vector3): THREE.Vector3 => {
    o.updateWorldMatrix(true, false);
    return local ? o.localToWorld(local.clone()) : new THREE.Vector3().setFromMatrixPosition(o.matrixWorld);
  };

  it('the prop sits in the main hand, and two-handed things in both, through every action', () => {
    for (const c of CHARACTERS) {
      const r = characterRig(c.key);
      for (const held of HELD_ITEMS)
        for (const kind of ['attack', 'skill'] as const)
          for (const t of [0, 0.2, 0.35, 0.5, 0.8]) {
            posePlayer(r, { ...standing, stride: 1, walk: t * 4, held, action: { kind, t } });
            const prop = r.props[held];
            expect(world(r.palmR).distanceTo(world(prop.node))).toBeLessThan(0.01);
            // the other hand may fall a little short at full stretch, never far
            if (prop.off) expect(world(r.palmL).distanceTo(world(prop.node, prop.off))).toBeLessThan(0.06);
          }
    }
  });

  it("the katana's slash sweeps the blade from the right shoulder across the body", () => {
    const r = characterRig('courier');
    const tip = (t: number): THREE.Vector3 => {
      posePlayer(r, { ...standing, held: 'katana', action: { kind: 'attack', t } });
      return world(r.props.katana.node, r.props.katana.tip);
    };
    const rest = tip(0);
    const up = tip(0.2);
    const through = tip(0.45);
    // figures face -z, so their right is +x: raised on the right, cut through to the left
    expect(up.y).toBeGreaterThan(rest.y + 0.3);
    expect(up.x).toBeGreaterThan(0.2);
    expect(through.x).toBeLessThan(-0.4);
    expect(through.y).toBeLessThan(up.y - 0.6);
    // and back to rest at the end
    expect(tip(1).distanceTo(rest)).toBeLessThan(1e-6);
  });

  it('a gun kicks back toward the body when it fires', () => {
    const r = characterRig('ranger');
    const muzzle = (t: number): THREE.Vector3 => {
      posePlayer(r, { ...standing, held: 'rifle', aim: 1, action: t < 0 ? null : { kind: 'attack', t } });
      return world(r.props.rifle.node, r.props.rifle.tip);
    };
    const sighted = muzzle(-1);
    const kicked = muzzle(0.12);
    expect(kicked.z).toBeGreaterThan(sighted.z + 0.03);
    expect(kicked.y).toBeGreaterThan(sighted.y);
  });

  it('provides one model per held item and stows it while gliding or swimming', () => {
    const { props } = characterRig('mason');
    expect(Object.keys(props).sort()).toEqual([...HELD_ITEMS].sort());
    expect(heldIn(standing)).toBeNull();
    for (const held of HELD_ITEMS) {
      const equipped = { ...standing, held };
      expect(heldIn(equipped)).toBe(held);
      expect(weaponModel(held).geometry.getAttribute('position').count).toBeGreaterThan(0);
      expect(props[held].node.parent).not.toBeNull();
      expect(heldIn({ ...equipped, glide: true })).toBeNull();
      expect(heldIn({ ...equipped, swim: true })).toBeNull();
    }
  });
});

describe('monster figures', () => {
  it('poses the imported frog at its collision height, jumps, attacks and melts in place', async () => {
    const bytes = await readFile(new URL('../public/models/quaternius/ink-frog.glb', import.meta.url));
    const gltf = await sharedGltfLoader.parseAsync(
      bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength),
      '',
    );
    const material = new THREE.MeshBasicMaterial();
    const frog = new InkAnimal('frog', gltf, material);
    const height = ENEMIES[enemyIndex('frog')]!.height;
    const at = { ...rest, x: 37, y: 2, z: -18 };
    const bounds = (pose: Pose) => {
      frog.pose(pose, height);
      frog.root.updateMatrixWorld(true);
      return new THREE.Box3().setFromObject(frog.root, true);
    };
    const idle = bounds(at);
    expect(idle.min.y).toBeCloseTo(at.y, 2);
    expect(idle.max.y).toBeCloseTo(at.y + height, 2);
    expect(idle.getCenter(new THREE.Vector3()).x).toBeCloseTo(at.x, 1);
    expect(bounds({ ...at, stride: 1, walk: Math.PI }).max.y).toBeGreaterThan(idle.max.y);
    expect(bounds({ ...at, attack: 0.75 }).min.z).toBeLessThan(idle.min.z);
    expect(bounds({ ...at, dying: 1 }).max.y).toBeLessThan(at.y + height * 0.2);
    expect(bounds(at).max.y).toBeCloseTo(idle.max.y, 4);
    frog.dispose();
    material.dispose();
  });

  it.each([
    'rat',
    'snake',
    'snake-angry',
    'spider',
    'wasp',
    'star-mote',
    'star-orb',
    'star-wing',
    'star-brute',
    ...WILD_MODELS.map((m) => m.key),
  ] as const)('fits and animates the imported %s through combat', async (key) => {
    const file = key.includes('/') ? `wild/${key}` : `quaternius/ink-${key}`;
    const bytes = await readFile(new URL(`../public/models/${file}.glb`, import.meta.url));
    const gltf = await sharedGltfLoader.parseAsync(
      bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength),
      '',
    );
    const material = new THREE.MeshBasicMaterial();
    const actor = new InkAnimal(key, gltf, material);
    const height = ENEMIES[enemyIndex(key)]!.height;
    const bounds = (pose: Pose) => {
      actor.pose(pose, height);
      actor.root.updateMatrixWorld(true);
      return new THREE.Box3().setFromObject(actor.root, true);
    };
    const at = { ...rest, x: 64, y: 3, z: -11 };
    const idle = bounds(at);
    expect(idle.max.y).toBeCloseTo(at.y + height, 3);
    expect(idle.min.y).toBeCloseTo(
      at.y + (gltf.animations.some((c) => /(?:^|_)Flying$/.test(c.name)) ? height * 0.27 : 0),
      3,
    );
    const def: EnemyDef = ENEMIES[enemyIndex(key)]!;
    if (def.halfLength) {
      const span = idle.getSize(new THREE.Vector3());
      expect(span.z).toBeGreaterThan(span.y * 1.6);
      expect(span.x).toBeLessThan(span.y);
      expect(span.z / 2).toBeCloseTo(def.halfLength, 0);
    }
    for (const pose of [
      { stride: 1, walk: 1.7 },
      { air: true },
      { attack: 0.6 },
      { hurt: 0.7 },
      { dying: 0.5 },
    ]) {
      const box = bounds({ ...at, ...pose });
      expect(box.getSize(new THREE.Vector3()).length()).toBeLessThan(
        def.halfLength ? idle.getSize(new THREE.Vector3()).length() * 1.35 : 5,
      );
    }
    expect(bounds({ ...at, dying: 1 }).max.y).toBeLessThan(at.y + height * 0.2);
    expect(bounds(at).max.y).toBeCloseTo(idle.max.y, 4);
    actor.dispose();
    material.dispose();
  });

  for (const def of ENEMIES)
    it(`${def.name} is drawn at its collision height`, () => {
      // within a few percent: the big ones are drawn at the same proportions as the small
      expect(posedTop(monsterRig(def), rest) / def.height).toBeCloseTo(1, 1);
    });

  it('墨团 stretches up and raises its arms to strike, its hit box unchanged', () => {
    const def = ENEMIES[0]!;
    const r = monsterRig(def);
    const atRest = posedTop(r, rest);
    expect(posedTop(r, { ...rest, attack: 0.55 })).toBeGreaterThan(atRest * 1.25);
    expect(def.height).toBe(1.2);
  });

  it('draws a group of monsters', () => {
    const parent = new THREE.Group();
    const figures = new MonsterFigures(parent, new THREE.MeshBasicMaterial());
    figures.begin();
    for (const def of ENEMIES) figures.draw(def, rest);
    figures.end();
    const drawn = parent.children.reduce((n, m) => n + (m as THREE.InstancedMesh).count, 0);
    expect(drawn).toBe(ENEMIES.reduce((n, d) => n + monsterRig(d).parts.length, 0));
  });
});

describe('monster hit flash', () => {
  it.each(['blot', 'spitter', 'giant', 'weasel'] as const)('%s poses the visible rig during its attack', key => {
    const parent = new THREE.Group();
    const figures = new MonsterFigures(parent, new THREE.MeshBasicMaterial());
    const def = ENEMIES[enemyIndex(key)]!;
    const frame = (attack: number) => {
      figures.begin();
      figures.draw(def, { ...rest, attack });
      figures.end();
      return parent.children.flatMap(child => {
        const mesh = child as THREE.InstancedMesh;
        return Array.from(mesh.instanceMatrix.array.slice(0, mesh.count * 16));
      });
    };
    try {
      const idle = frame(-1);
      expect(idle.length).toBeGreaterThan(0);
      expect(frame(0.58)).not.toEqual(idle);
      expect(frame(-1)).toEqual(idle);
    } finally {
      figures.dispose();
    }
  });

  it('briefly flashes the whole silhouette in its primary marking on hit', () => {
    const colours = (flash: boolean): number[] => {
      const parent = new THREE.Group();
      const figures = new MonsterFigures(parent, new THREE.MeshBasicMaterial());
      figures.begin();
      figures.draw(ENEMIES[0]!, { ...rest, colors: [color('red'), color('sky')], flash });
      figures.end();
      return parent.children.flatMap((m) => {
        const mesh = m as THREE.InstancedMesh;
        return Array.from({ length: mesh.count }, (_, i) => mesh.instanceColor!.getX(i));
      });
    };
    expect(colours(false)).toContain(color('ink'));
    expect(colours(true)).not.toContain(color('ink'));
    expect(new Set(colours(true))).toEqual(new Set([color('red')]));
  });
});

describe('sculpted ink creatures', () => {
  const bird = ENEMIES[enemyIndex('spitter')]!;
  it('keeps the beak level in the static proxy and opens it as the throat releases', () => {
    const rig = monsterRig(bird);
    if (rig.kind.type !== 'spitter') throw new Error('missing bird rig');
    const { head, jaw, wings } = rig.kind;
    rig.root.updateMatrixWorld(true);
    expect(head.getWorldDirection(new THREE.Vector3()).z).toBeCloseTo(1, 5);
    posedTop(rig, rest);
    const idle = head.matrixWorld.clone();
    posedTop(rig, { ...rest, attack: 0.32 });
    expect(rig.glow.scale.y).toBeGreaterThan(1.4);
    expect(wings[0]!.rotation.y).toBeCloseTo(-wings[1]!.rotation.y);
    expect(Math.abs(wings[0]!.rotation.y)).toBeGreaterThan(0.3);
    posedTop(rig, { ...rest, attack: 0.45 });
    expect(jaw.rotation.x).toBeLessThan(-0.25);
    expect(jaw.getWorldPosition(new THREE.Vector3()).y / bird.height).toBeCloseTo(0.8, 1);
    posedTop(rig, { ...rest, attack: 1 });
    expect(head.matrixWorld.equals(idle)).toBe(true);
    expect(jaw.rotation.x).toBeCloseTo(0);
    expect(rig.glow.scale.y).toBeCloseTo(1);
  });

  it('packs the entire crowd in two batches and clears both when it leaves', () => {
    const group = new THREE.Group();
    const material = new THREE.MeshBasicMaterial();
    const figures = new MonsterFigures(group, material);
    try {
      const count = 40;
      const rig = monsterRig(bird);
      const origin = 1_100_000.0625;
      figures.begin();
      for (let i = 0; i < count; i++) figures.draw(bird, { ...rest, x: origin + i, attack: i / count });
      figures.end();
      const batches = group.children as THREE.InstancedMesh[];
      expect(batches).toHaveLength(2);
      expect(batches.reduce((sum, m) => sum + m.count, 0)).toBe(count * rig.parts.length);
      for (const batch of batches) {
        expect(batch.count).toBeGreaterThan(256);
        const perBird = batch.count / count;
        for (let i = 0; i < count; i++) {
          const at = new THREE.Matrix4();
          batch.getMatrixAt(i * perBird, at);
          expect(Math.abs(at.elements[12])).toBeLessThan(80);
          expect(at.elements[12] + batch.position.x - (origin + i)).toBeCloseTo(rig.legL.position.x * rig.fit, 4);
          expect(at.determinant()).toBeGreaterThan(0);
        }
      }
      figures.begin();
      figures.end();
      expect(batches.every((m) => m.count === 0)).toBe(true);
    } finally {
      figures.dispose();
      material.dispose();
    }
    expect(group.children).toHaveLength(0);
  });
});
