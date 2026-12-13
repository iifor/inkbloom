import { readFileSync } from 'node:fs';
import { AnimationMixer, Box3, Group, Mesh, Object3D, Vector3 } from 'three';
import { expect, it } from 'vitest';
import { NPC_MODEL_ROSTER } from '@/content/player-model-roster';
import { sharedGltfLoader } from '@/engine/render/gltf-loader';
import { previewStage } from '@/systems/figures/preview-stage';
import { isKayKit } from '@/systems/figures/resident-models';
import { SwimRig, swimPoseY } from '@/systems/figures/player-swim';
import { TUNING } from '@/content/tuning';
import { WATER_LEVEL } from '@/world/wilderness/water-level';

const equipment: Record<string, string[]> = {
  barbarian: ['1H_Axe'], knight: ['1H_Sword', 'Badge_Shield'], mage: ['2H_Staff'],
  'rpg/Cleric': ['Cleric_Staff'], 'rpg/Ranger': ['Ranger_Bow'], 'rpg/Rogue': ['Rogue_Dagger'],
  'rpg/Warrior': ['Warrior_Sword'], 'rpg/Wizard': ['Wizard_Staff'],
};

it.each([...NPC_MODEL_ROSTER.human, ...NPC_MODEL_ROSTER.ink])(
  '$key swims straight, treads upright and restores equipment on leaving water', async ({ key }) => {
    const folder = isKayKit(key) ? 'kaykit' : 'quaternius';
    const bytes = readFileSync(new URL(`../public/models/${folder}/${key}.glb`, import.meta.url));
    const { scene, animations } = await sharedGltfLoader.parseAsync(
      bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.length), '',
    );
    const root = new Group();
    root.add(scene);
    const rig = new SwimRig(scene);
    const bones = new Map<string, Object3D>();
    const visible: Mesh[] = [];
    scene.traverse(node => {
      if (node instanceof Mesh && node.visible) visible.push(node);
      else bones.set(node.name.toLowerCase().replace(/[_.]/g, ''), node);
    });
    const position = (name: string) => bones.get(name)!.getWorldPosition(new Vector3());
    const mixer = new AnimationMixer(scene);
    mixer.clipAction(animations.find(c => c.name === 'Idle')!).play();
    mixer.update(0);
    scene.scale.multiplyScalar(1.65 / new Box3().setFromObject(scene, true).getSize(new Vector3()).y);
    const hipY = swimPoseY(WATER_LEVEL - TUNING.player.swimBodyDepth, true);
    for (const motion of ['TreadWater', 'Swim']) {
      const moving = motion === 'Swim';
      mixer.stopAllAction();
      const clip = animations.find(c => c.name === motion)!;
      mixer.clipAction(clip).play();
      const hits: number[] = [];
      for (let frame = 0; frame < 64; frame++) {
        const time = clip.duration * frame / 32;
        mixer.setTime(time);
        rig.stow(true);
        rig.align(root, hipY, time, moving, x => hits.push(x));
        const head = position('head');
        const feet = position('footl').lerp(position('footr'), 0.5);
        const forward = head.clone().sub(feet).normalize();
        expect(Math.abs(forward.x)).toBeLessThan(0.06);
        expect(moving ? forward.z : forward.y).toBeGreaterThan(0.96);
        expect(head.y - WATER_LEVEL).toBeGreaterThan(-0.005);
        expect(head.y - WATER_LEVEL).toBeLessThan(0.09);
        expect(Math.abs(position('upperarml').y - position('upperarmr').y)).toBeLessThan(0.08);
      }
      expect(visible.filter(m => !m.visible).map(m => m.name).sort()).toEqual(equipment[key] ?? []);
      if (moving) {
        expect(hits.some(x => x < 0)).toBe(true);
        expect(hits.some(x => x > 0)).toBe(true);
      } else expect(hits).toHaveLength(0);
    }
    rig.stow(false);
    expect(visible.every(mesh => mesh.visible)).toBe(true);
  },
);

it.each(['quaternius/animated/BaseCharacter', 'quaternius/rpg/Ranger', 'quaternius/rpg/Wizard'])(
  '%s keeps the boot on the lower leg through a swim stroke and flight',
  async (path) => {
    const bytes = readFileSync(new URL('../public/models/' + path + '.glb', import.meta.url));
    const { scene, animations } = await sharedGltfLoader.parseAsync(
      bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.length),
      '',
    );
    const bones = new Map<string, Object3D>();
    scene.traverse((node) => bones.set(node.name.toLowerCase().replace(/[_\.]/g, ''), node));
    const foot = bones.get('footl')!,
      shin = bones.get('lowerlegl')!;
    const mixer = new AnimationMixer(scene);
    const offset = () => shin.worldToLocal(foot.getWorldPosition(new Vector3()));
    mixer.clipAction(animations.find((c) => c.name === 'Idle')!).play();
    mixer.update(0);
    const rest = offset();
    for (const name of ['Swim', 'Flying', 'TreadWater', 'Hover']) {
      mixer.stopAllAction();
      const action = mixer.clipAction(animations.find((c) => c.name === name)!).play();
      for (const phase of [0, 0.17, 0.4, 0.63, 0.85]) {
        action.time = phase * action.getClip().duration;
        mixer.update(0);
        expect(offset().distanceTo(rest)).toBeLessThan(0.005);
      }
    }
  },
);

it('gives swim and flight clips clearance in every preview entry', () => {
  for (const action of ['swim', 'rmot:swim', 'hclip:Swim', 'clip:TreadWater', 'hover', 'fly', 'clip:Flying'])
    expect(previewStage(action).lift).toBeGreaterThan(0);
  expect(previewStage('walk').lift).toBe(0);
});

it('keeps both of Zhutang’s braids streaming aft through the recovering arm stroke', async () => {
  const bytes = readFileSync(new URL('../public/models/inkbloom/Zhutang.glb', import.meta.url));
  const { scene, animations } = await sharedGltfLoader.parseAsync(
    bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.length), '',
  );
  const mixer = new AnimationMixer(scene);
  const clip = animations.find(c => c.name === 'Swim')!;
  mixer.clipAction(clip).play();
  const pos = (name: string) => scene.getObjectByName(name)!.getWorldPosition(new Vector3());
  for (const side of ['L', 'R']) {
    const heights: number[] = [];
    const wrists: number[] = [];
    for (let frame = 0; frame < 75; frame++) {
      mixer.setTime(clip.duration * frame / 75);
      const root = pos('Comb_' + side);
      const strand = pos('Wind_Lock_' + side + '2').sub(root).normalize();
      expect(strand.z).toBeLessThan(-0.9);
      heights.push(strand.y);
      wrists.push(pos('Fist_' + side).sub(root).y);
    }
    const range = (values: number[]) => Math.max(...values) - Math.min(...values);
    expect(range(wrists)).toBeGreaterThan(0.8);
    expect(range(heights)).toBeLessThan(0.2);
    expect(range(heights)).toBeGreaterThan(0.01);
  }
});
