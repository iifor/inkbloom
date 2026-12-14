// The two playable characters use a lit portrait stage. NPCs and first-person
// views are inspected in the active world with the original game renderer.
import * as THREE from 'three';
import { TUNING } from '@/content/tuning';
import { DuoStudio } from './duo-studio';
import { DuoPreviewActor, heroPreviewEntries, type HeroPreview } from './duo-preview';
import { PLAYER_MODEL_ROSTER, heroClass, inkPlayerModel } from '@/content/player-model-roster';
import '@/shell/character-motion-preview.css';
import { characterDef, characterModel, defaultLook, type Look } from '@/content/characters';
import { ENEMIES, enemyIndex } from '@/content/enemies';
import type { WildModelKey } from '@/content/wild-models';
import { makeInkMaterial } from '@/engine/render/ink-material';
import { daylightAt } from '@/engine/render/daylight';
import type { GameContext } from '@/game/types';
import { MonsterFigures } from '@/systems/combat/monster-figure';
import { animalClipList, preloadAnimal } from '@/systems/combat/ink-animal';
import type { NativeClipInfo } from './clip-labels';
import { PlayerFigures } from './player-figure';
import { previewStage } from './preview-stage';
import { ACTION_SECONDS } from './player-hold';
import {
  courierClips,
  courierRawClips,
  courierTemplate,
  loadCourier,
  NativeCourierClip,
} from './quaternius-courier';
import { FirstPersonPreview } from './preview-first-person';
import { ResidentFigure, type VillagerMotion } from './kaykit-villager';
import {
  loadResident,
  residentModelForCharacter,
  residentMotions,
  isKayKit,
  type ResidentModel,
} from './resident-models';

const ACTS = {
  idle: '待机',
  walk: '行走',
  fly: '飞行',
  swim: '游泳',
} as const;
type PreviewAct =
  | keyof typeof ACTS
  | HeroPreview
  | VillagerMotion
  | `clip:${string}`
  | `hclip:${string}`
  | `rmot:${string}`;

const DISTANCE = 2.75;
const BODY_CENTER = 0.9;
// A swimmer is posed relative to the waterline. On the dry preview stage its
// underwater pull needs clearance, and the outstretched arm reaches toward the camera.
const SWIM_CLEARANCE = 1.12;
const HOP = 0.4;
const TURN_SECONDS = 12;
type Perspective = 'first' | 'third';

export class CharacterPreview {
  private studio?: DuoStudio;
  private heroHands?: DuoPreviewActor;
  private readonly group = new THREE.Group();
  private readonly material = makeInkMaterial({ cloth: true });
  private readonly figures = new PlayerFigures(this.group, this.material);
  private look: Look | null = null;
  private readonly at = new THREE.Vector3();
  private facing = 0;
  private t = 0;
  private actionT = 0;
  private walkPhase = 0;
  private stride = 0;
  private lift = 0;
  private fallFraming = 0;
  private hopT = 0;
  private frame = 0;
  private act: PreviewAct = 'idle';
  private turn = 0;
  private automatic = false;
  private motionButtons: HTMLButtonElement[] = [];
  private turnInput?: HTMLInputElement;
  private perspective: Perspective = 'third';
  private firstPerson: FirstPersonPreview | null = null;
  private controls: HTMLElement | null = null;
  private stageObserver: ResizeObserver | null = null;
  private savedPitch = 0;
  private savedYaw = 0;
  private cameraWasVisible = true;
  private hiddenInkBody?: THREE.Object3D;
  private savedFov = 78;
  private villagerKey: ResidentModel | null = null;
  private villagerLook?: Look;
  private villager: ResidentFigure | null = null;
  private residentClips = new Set<string>();
  private villagerGeneration = 0;
  private inkMode = false;
  private inkKey: WildModelKey | undefined;
  private inkFigures: MonsterFigures | null = null;
  private readonly inkMaterial = makeInkMaterial();
  private inkGeneration = 0;
  private inkNativeClips: NativeClipInfo[] = [];
  private humanNativeClips: NativeClipInfo[] = [];
  private nativeHuman: NativeCourierClip | null = null;
  private nativeHumanChar: Look['character'] | null = null;
  private charResidentKey: ResidentModel | null = null;
  private charResident: ResidentFigure | null = null;
  private charResidentGen = 0;
  private controlsHost: HTMLElement | null = null;
  private readonly occluders = new Set<THREE.Object3D>();
  private readonly actorAt = new THREE.Vector3();
  private nextOcclusionCheck = 0;

  constructor(private readonly ctx: GameContext) {
    this.group.name = 'third-person-motion-preview';
  }

  /** Show `look`, or hide the preview with null. */
  show(look: Look | null, containerOnly = false): void {
    this.studio?.clear();
    this.clearVillager();
    this.clearInk();
    this.perspective = 'third';
    if (!look) {
      this.hide();
      return;
    }
    if (!this.look) {
      this.savedPitch = this.ctx.player.pitch;
      this.savedYaw = this.ctx.player.yaw;
      this.cameraWasVisible = this.ctx.renderer.camera.visible;
      this.savedFov = this.ctx.renderer.baseFov;
      this.applyPerspective();
      const { hour, declination } = this.ctx.renderer.atmosphere;
      const light = daylightAt(hour, declination).dir;
      this.ctx.player.yaw = Math.atan2(light.x, light.z);
      // Camera children are first-person hands/weapons, which obscure the figure being inspected.
      this.ctx.renderer.camera.visible = false;
      const inkBody = this.ctx.renderer.scene.getObjectByName('ink-body-shadow');
      if (inkBody?.visible) {
        this.hiddenInkBody = inkBody;
        inkBody.visible = false;
      }
      this.place(0);
    }
    this.look = look;
    this.firstPerson?.setLook(look);
    if (this.nativeHumanChar !== look.character) {
      this.nativeHuman?.dispose();
      this.nativeHuman = null;
      this.nativeHumanChar = null;
      this.humanNativeClips = [];
      if (this.act.startsWith('hclip:') || this.act.startsWith('rmot:')) this.act = 'idle';
    }
    const nextResKey = residentModelForCharacter(look.character);
    if (this.charResidentKey !== nextResKey) {
      this.charResidentGen++;
      this.charResident?.dispose();
      this.charResident = null;
      this.charResidentKey = nextResKey;
      if (this.act.startsWith('rmot:')) this.act = 'idle';
      this.rebuildControls();
      if (nextResKey) {
        const gen = this.charResidentGen;
        void loadResident(nextResKey).then((source) => {
          if (gen !== this.charResidentGen || this.villagerKey || this.inkMode || this.charResidentKey !== nextResKey)
            return;
          this.charResident = new ResidentFigure(source, 0, residentMotions(nextResKey));
          if (this.look) this.charResident.applyPlayerLook(this.look);
          this.charResident.root.visible = false;
          this.ctx.renderer.scene.add(this.charResident.root);
        });
      }
    }
    this.charResident?.applyPlayerLook(look);
    this.showControls();
    const status = this.controls!.querySelector<HTMLElement>('[data-status]')!;
    if (!containerOnly && characterModel(look.character)) {
      status.textContent = `${characterDef(look.character).name}模型载入中…`;
      void loadCourier(look.character)
        .then(() => {
          if (!this.villagerKey && !this.inkMode && this.look?.character === look.character) {
            this.humanNativeClips = courierClips(look.character);
            this.rebuildControls();
            const st = this.controls?.querySelector<HTMLElement>('[data-status]');
            if (st) st.textContent = this.humanNativeClips.length ? '动作预览（含模型原版动作）' : '无内置动作';
          }
        })
        .catch(() => {
          if (!this.villagerKey && !this.inkMode && this.look?.character === look.character)
            status.textContent = '模型未加载，显示备用外观；重新选择可重试';
        });
    } else status.textContent = '动作预览';
    if (!this.frame) {
      let last = performance.now();
      const tick = (now: number): void => {
        this.update(Math.min(0.1, (now - last) / 1000));
        last = now;
        this.frame = requestAnimationFrame(tick);
      };
      this.frame = requestAnimationFrame(tick);
    }
  }

  showVillager(key: ResidentModel, look?: Look): void {
    const hero = PLAYER_MODEL_ROSTER.human.find(model => model.key === key);
    if (!look && hero) look = defaultLook(hero.look);
    if (this.villagerKey === key && look && this.villagerLook) {
      const changed = hero && heroClass(look) !== heroClass(this.villagerLook);
      this.villagerLook = look;
      this.villager?.applyPlayerLook(look);
      if (changed) this.resetHeroPreview();
      return;
    }
    this.show(defaultLook('courier'), true);
    this.residentClips.clear();
    this.villagerKey = key;
    if (key.startsWith('inkbloom/')) this.studio ??= new DuoStudio();
    this.turn = 0;
    this.actionT = 0;
    this.villagerLook = look;
    this.applyPerspective();
    this.act = 'idle';
    this.firstPerson?.dispose();
    this.firstPerson = null;
    if (this.charResident) this.charResident.root.visible = false;
    this.figures.begin();
    this.figures.end();
    this.controls?.remove();
    this.controls = null;
    this.showControls();
    const generation = ++this.villagerGeneration;
    const status = this.controls!.querySelector<HTMLElement>('[data-status]')!;
    status.textContent = '模型载入中…';
    void loadResident(key)
      .then((source) => {
        if (generation !== this.villagerGeneration || this.villagerKey !== key) return;
        if (hero) (this.studio ??= new DuoStudio()).show(source, key);
        if (hero) this.heroHands = new DuoPreviewActor(this.ctx.renderer.scene, source, hero.key, false);
        this.villager = this.heroHands?.actor ?? new ResidentFigure(source, 0, residentMotions(key));
        if (this.villagerLook) this.villager.applyPlayerLook(this.villagerLook);
        this.ctx.renderer.scene.add(this.villager.root);
        this.residentClips = new Set(source.animations.map(clip => clip.name));
        this.rebuildControls();
        const label = this.controls?.querySelector<HTMLElement>('[data-status]');
        if (label) label.textContent = this.residentClips.size ? '模型动作' : '无内置动作';
      })
      .catch(() => {
        if (generation === this.villagerGeneration) {
          this.villagerLook = undefined;
          status.textContent = '模型加载失败，重新选择可重试';
        }
      });
  }

  /** Read-only 3D Ink Monster preview with authentic Ink combat & movement actions. */
  showInk(key?: WildModelKey): void {
    this.show(defaultLook('courier'), true);
    this.inkMode = true;
    this.inkKey = key;
    this.turn = 0;
    this.inkNativeClips = key ? animalClipList(key) : [];
    this.perspective = 'third';
    this.applyPerspective();
    this.act = this.inkNativeClips.length ? (`clip:${this.inkNativeClips[0]!.raw}` as PreviewAct) : 'idle';
    this.actionT = 0;
    this.firstPerson?.dispose();
    this.firstPerson = null;
    this.nativeHuman?.hide();
    if (this.charResident) this.charResident.root.visible = false;
    this.figures.begin();
    this.figures.end();
    this.rebuildControls();
    const generation = ++this.inkGeneration;
    if (key && inkPlayerModel(key)) {
      this.studio ??= new DuoStudio();
      void preloadAnimal(key).then(source => {
        if (source && generation === this.inkGeneration && this.inkMode) this.studio?.show(source);
      });
    }
    const status = this.controls!.querySelector<HTMLElement>('[data-status]')!;
    if (key) {
      if (this.inkNativeClips.length) {
        status.textContent = `原版动作（${this.inkNativeClips.length} 项）`;
      } else {
        status.textContent = '玄墨模型载入中…';
        void preloadAnimal(key).then((loaded) => {
          if (generation !== this.inkGeneration || !this.inkMode || this.inkKey !== key) return;
          this.inkNativeClips = loaded ? animalClipList(key) : [];
          if (this.inkNativeClips.length) {
            this.act = `clip:${this.inkNativeClips[0]!.raw}`;
            this.rebuildControls();
          }
          const st = this.controls?.querySelector<HTMLElement>('[data-status]');
          if (st) {
            st.textContent = this.inkNativeClips.length
              ? `原版动作（${this.inkNativeClips.length} 项）`
              : loaded
                ? '此模型没有原版动作'
                : '玄墨模型未加载，显示默认墨团';
          }
        });
      }
    } else {
      status.textContent = '此模型没有原版动作';
    }
  }

  private clearInk(): void {
    if (!this.inkMode) return;
    this.inkGeneration++;
    this.inkMode = false;
    this.inkKey = undefined;
    this.inkNativeClips = [];
    if (this.inkFigures) {
      this.inkFigures.begin();
      this.inkFigures.end();
    }
    this.act = 'idle';
    this.controls?.remove();
    this.controls = null;
  }

  private resetHeroPreview(): void {
    this.act = 'idle';
    this.actionT = 0;
    this.automatic = false;
    this.perspective = 'third';
    this.applyPerspective();
    this.rebuildControls();
  }

  private rebuildControls(): void {
    this.controls?.remove();
    this.controls = null;
    this.showControls();
    if (this.controlsHost && this.controls) this.controlsHost.append(this.controls);
  }

  private clearVillager(): void {
    if (!this.villagerKey) return;
    this.villagerGeneration++;
    if (this.heroHands) this.heroHands.dispose();
    else this.villager?.dispose();
    this.heroHands = undefined;
    this.villager = null;
    this.villagerKey = null;
    this.villagerLook = undefined;
    this.act = 'idle';
    this.controls?.remove();
    this.controls = null;
  }

  private showControls(): void {
    if (this.controls) return;
    const panel = document.createElement('section');
    panel.className = 'character-motion-preview';
    panel.setAttribute('aria-label', '角色动作预览');
    const entries: [string, string][] = this.villagerKey
      ? Object.entries(residentMotions(this.villagerKey)).filter(([, motion]) => this.residentClips.has(motion!.clip)).map(([key, motion]) => [key, motion!.label])
      : this.inkMode
        ? this.inkNativeClips.map((clip): [string, string] => [`clip:${clip.raw}`, clip.label])
        : this.humanNativeClips.map((clip): [string, string] => [`hclip:${clip.raw}`, clip.label]);
    if (this.villagerKey?.startsWith('inkbloom/') && this.villagerLook) {
      entries.splice(1, 0, ...heroPreviewEntries(this.villagerLook));
    }
    panel.innerHTML = `<div class="preview-heading">
      <span data-status>动作预览</span>
      <div class="preview-views" role="group" aria-label="预览视角">
        <button type="button" data-perspective="third" aria-pressed="${this.perspective === 'third'}">第三人称</button>
        <button type="button" ${this.inkMode || !this.villagerKey || !(isKayKit(this.villagerKey) || PLAYER_MODEL_ROSTER.human.some(m => m.key === this.villagerKey)) ? 'hidden' : ''} data-perspective="first" aria-pressed="${this.perspective === 'first'}">第一人称</button>
      </div>
      <button type="button" data-auto ${entries.length ? '' : 'disabled'} aria-pressed="${this.automatic}">自动轮播</button>
      </div><div role="group" aria-label="动作">${entries
        .map(
          ([key, label]) =>
            `<button type="button" data-motion="${key}" aria-pressed="${key === this.act}">${label}</button>`,
        )
        .join('')}</div>
      <label data-turn ${this.perspective === 'first' ? 'hidden' : ''}>转身 <input aria-label="角色转身" type="range" min="0" max="360" value="${Math.round(THREE.MathUtils.radToDeg(this.turn))}"></label>`;
    const auto = panel.querySelector<HTMLButtonElement>('[data-auto]')!;
    const setAuto = (on: boolean) => {
      this.automatic = on;
      auto.setAttribute('aria-pressed', String(on));
    };
    auto.onclick = () => setAuto(!this.automatic);
    this.motionButtons = Array.from(panel.querySelectorAll<HTMLButtonElement>('[data-motion]'));
    this.motionButtons.forEach((button) => {
      button.onclick = () => {
        setAuto(false);
        this.selectMotion(button);
      };
    });
    const views = panel.querySelectorAll<HTMLButtonElement>('[data-perspective]');
    views.forEach((button) => {
      button.onclick = () => {
        this.perspective = button.dataset.perspective as Perspective;
        this.applyPerspective();
        views.forEach((b) => b.setAttribute('aria-pressed', String(b === button)));
        panel.querySelector<HTMLElement>('[data-turn]')!.hidden = this.perspective === 'first';
      };
    });
    this.turnInput = panel.querySelector<HTMLInputElement>('input')!;
    this.turnInput.oninput = (e) => {
      setAuto(false);
      this.turn = (Number((e.target as HTMLInputElement).value) * Math.PI) / 180;
    };
    this.controls = panel;
  }

  private selectMotion(button: HTMLButtonElement): void {
    this.act = button.dataset.motion as PreviewAct;
    this.actionT = 0;
    for (const b of this.motionButtons) b.setAttribute('aria-pressed', String(b === button));
  }

  mount(stage: HTMLElement, controls: HTMLElement): void {
    const renderer = this.ctx.renderer;
    this.controlsHost = controls;
    stage.append(renderer.renderer.domElement);
    if (this.studio && (this.villagerKey?.startsWith('inkbloom/') || inkPlayerModel(this.inkKey))) {
      this.studio.mount(stage, delta => {
        this.turn = THREE.MathUtils.euclideanModulo(this.turn + delta, Math.PI * 2);
        this.automatic = false;
        this.controls?.querySelector('[data-auto]')?.setAttribute('aria-pressed','false');
        if (this.turnInput) this.turnInput.value = String(Math.round(THREE.MathUtils.radToDeg(this.turn)));
      });
    }
    if (this.controls) controls.append(this.controls);
    this.stageObserver ??= new ResizeObserver(() => renderer.resize());
    this.stageObserver.disconnect();
    this.stageObserver.observe(stage);
  }

  private applyPerspective(): void {
    const first = this.perspective === 'first';
    this.ctx.renderer.setFov(first ? this.savedFov : 52);
    this.ctx.player.pitch = first ? -0.08 : -0.25;
    this.group.visible = !first;
    if (this.firstPerson) this.firstPerson.root.visible = first;
  }

  private place(dt: number): void {
    const cam = this.ctx.renderer.camera;
    const fwd = new THREE.Vector3(0, 0, -1).applyQuaternion(cam.quaternion).setY(0).normalize();
    const { swimming, falling } = previewStage(this.act);
    this.fallFraming = THREE.MathUtils.damp(this.fallFraming, falling ? 1 : 0, 9, dt);
    // Falls pivot at the feet, so a side-on pose needs a full body's width on either side.
    const halfWidth = Math.tan(THREE.MathUtils.degToRad(cam.fov / 2)) * cam.aspect;
    const fallDistance = THREE.MathUtils.clamp(2.1 / halfWidth, DISTANCE, 5.8);
    const distance = THREE.MathUtils.lerp(swimming ? DISTANCE + 0.55 : DISTANCE, fallDistance, this.fallFraming);
    this.at.copy(cam.position).addScaledVector(fwd, distance);
    this.at.y = this.groundAt(this.at.x, this.at.z);
    // Keep raised hands and airborne poses in view while the preview feet leave the ground.
    this.at.y += this.lift;
    const center = THREE.MathUtils.lerp(swimming ? BODY_CENTER * 0.85 : BODY_CENTER, 0.6, this.fallFraming);
    this.ctx.player.pitch = Math.atan2(this.at.y + center - cam.position.y, distance);
    // face the camera
    this.facing = Math.atan2(-(cam.position.x - this.at.x), -(cam.position.z - this.at.z));
  }

  /** Whatever it would stand on: the ground, a street, a step; looked for from above. */
  private groundAt(x: number, z: number): number {
    const top = this.ctx.renderer.camera.position.y + 4;
    const hit = this.ctx.scenes.active.physics.raycast({ x, y: top, z }, { x: 0, y: -1, z: 0 }, 30);
    return hit ? hit.point.y : this.ctx.player.position.y;
  }

  private update(dt: number): void {
    if (!this.look) return;
    this.nextOcclusionCheck -= dt;
    if (this.nextOcclusionCheck <= 0) {
      this.nextOcclusionCheck = 0.25;
      const renderer = this.ctx.renderer;
      this.occluders.clear();
      renderer.scene.traverse(object => {
        if (!object.userData.characterFigure) return;
        if (object.getWorldPosition(this.actorAt).distanceToSquared(renderer.camera.position) > 36) return;
        for (let parent: THREE.Object3D | null = object; parent; parent = parent.parent) {
          if (parent === this.group || parent === this.charResident?.root || parent === this.villager?.root
            || parent === this.firstPerson?.root) return;
        }
        this.occluders.add(object);
      });
      renderer.previewOccluders = this.occluders;
    }
    if (this.villagerKey && !this.villager) return;
    // Leaving the motion sheet restores a dressed full-body view, even from swimming or first person.
    if (this.heroHands && this.controlsHost?.hidden && (this.act !== 'idle' || this.perspective === 'first' || this.automatic))
      this.resetHeroPreview();
    this.actionT += dt;
    if (this.automatic) {
      if (this.perspective === 'third') {
        this.turn = (this.turn + dt * 2 * Math.PI / TURN_SECONDS) % (2 * Math.PI);
        if (this.turnInput) this.turnInput.value = String(Math.round(THREE.MathUtils.radToDeg(this.turn)));
      }
      if (this.actionT >= TURN_SECONDS / 3 && this.motionButtons.length) {
        const index = this.motionButtons.findIndex(b => b.dataset.motion === this.act);
        this.selectMotion(this.motionButtons[(index + 1) % this.motionButtons.length]!);
      }
    }
    if (this.studio && (this.villagerKey?.startsWith('inkbloom/') || inkPlayerModel(this.inkKey))) {
      const first = this.perspective === 'first';
      this.controlsHost?.closest('.picker')?.classList.toggle('view-hands', first);
      if (!first) {
        if (this.villager) this.villager.root.visible = false;
        const name = this.villagerKey ? residentMotions(this.villagerKey)[this.act as VillagerMotion]?.clip : this.act.slice(5);
        this.studio.draw(dt, name ?? 'Idle', this.turn, this.villagerLook, this.act, this.actionT);
        return;
      }
      if (this.villager) this.villager.root.visible = true;
    }
    if (this.inkMode) {
      this.t += dt;
      this.lift = THREE.MathUtils.damp(this.lift, previewStage(this.act).lift, 12, dt);
      this.place(dt);
      const root = this.ctx.scenes.active.root;
      if (this.group.parent !== root) root.add(this.group);
      this.inkFigures ??= new MonsterFigures(this.group, this.inkMaterial);
      const def = this.inkKey ? (ENEMIES[enemyIndex(this.inkKey)] ?? ENEMIES[0]) : ENEMIES[0];
      this.inkFigures.begin();
      this.inkFigures.draw(def, {
        nativeOnly: true,
        x: this.at.x,
        y: this.at.y,
        z: this.at.z,
        yaw: this.facing + this.turn,
        walk: 0,
        stride: 0,
        attack: -1,
        clipName: this.act.startsWith('clip:') ? this.act.slice(5) : undefined,
        hurt: 0,
        air: false,
        dying: -1,
        t: this.actionT,
        colors: [def.eyes],
      });
      this.inkFigures.end();
      return;
    }
    if (this.villagerKey) {
      if (!this.villager) return;
      const first = this.perspective === 'first',
        root = this.villager.root;
      if (first && this.heroHands && this.villagerLook) {
        this.heroHands.draw(this.villagerLook, this.act, dt, this.actionT, 0, this.ctx.renderer.camera);
        return;
      } else this.villager.previewMotion(this.act as VillagerMotion, first, dt);
      if (first) {
        const camera = this.ctx.renderer.camera;
        this.villager.frameHands(camera);
      } else {
        this.lift = THREE.MathUtils.damp(this.lift, previewStage(this.act).lift, 12, dt);
        this.place(dt);
        root.position.copy(this.at);
        root.rotation.set(0, this.facing + this.turn + Math.PI, 0);
      }
      return;
    }
    // Opening the menu can precede the player's first camera update after spawning.
    this.t += dt;
    this.hopT = Math.max(0, this.hopT - dt);
    const hop = this.hopT > 0 ? Math.sin((1 - this.hopT / HOP) * Math.PI) : 0;
    const targetStride = this.act === 'fly' ? 1.5 : this.act === 'walk' ? 1 : 0;
    this.stride = THREE.MathUtils.lerp(this.stride, targetStride, 1 - Math.exp(-12 * dt));
    const stride = this.stride;
    // Integrate cadence: multiplying elapsed time by a changed speed jumps to another footstep.
    this.walkPhase +=
      dt * (this.act === 'swim' ? TUNING.player.swimStrokeRate : (6 + 3 * Math.max(0, (stride - 1) / 0.7)) * Math.min(1, stride));
    this.lift = THREE.MathUtils.lerp(
      this.lift,
      previewStage(this.act).lift,
      1 - Math.exp(-16 * dt),
    );
    const held = null;
    const phase = 0;
    if (this.perspective === 'first') {
      if (this.charResident) this.charResident.root.visible = false;
      if (!this.firstPerson) {
        this.firstPerson = new FirstPersonPreview(this.look);
        this.ctx.renderer.scene.add(this.firstPerson.root);
      }
      this.firstPerson.update(dt, this.ctx.renderer.camera, {
        stride,
        held,
        phase,
        lift: this.lift,
        air: hop > 0,
        glide: this.act === 'fly',
        swim: this.act === 'swim',
      });
      return;
    }
    this.place(dt);
    const root = this.ctx.scenes.active.root;
    if (this.group.parent !== root) root.add(this.group);
    if (this.act.startsWith('rmot:') && this.charResident) {
      this.nativeHuman?.hide();
      this.figures.begin();
      this.figures.end();
      const mKey = this.act.slice(5) as VillagerMotion;
      this.charResident.root.visible = true;
      this.charResident.previewMotion(mKey, false, dt);
      this.charResident.root.position.copy(this.at);
      this.charResident.root.rotation.set(0, this.facing + this.turn + Math.PI, 0);
      return;
    }
    if (this.charResident) this.charResident.root.visible = false;
    if (this.act.startsWith('hclip:')) {
      const clipName = this.act.slice(6);
      const tmpl = courierTemplate(this.look.character);
      if (tmpl) {
        if (!this.nativeHuman || this.nativeHumanChar !== this.look.character) {
          this.nativeHuman?.dispose();
          this.nativeHuman = new NativeCourierClip(tmpl, courierRawClips(this.look.character), this.material);
          this.nativeHumanChar = this.look.character;
          this.group.add(this.nativeHuman.actor.model);
        }
        this.figures.begin();
        this.figures.end();
        this.nativeHuman.play(clipName, dt, this.look, this.at, this.facing + this.turn);
        return;
      }
    }
    this.nativeHuman?.hide();
    this.figures.begin();
    this.figures.draw(this.look, {
      x: this.at.x,
      y: this.at.y + hop * 0.35 + (this.act === 'swim' ? SWIM_CLEARANCE - this.lift : 0),
      z: this.at.z,
      yaw: this.facing + this.turn,
      pitch: Math.sin(this.t * 0.9) * 0.15,
      walk: this.walkPhase,
      stride,
      air: hop > 0,
      glide: this.act === 'fly',
      swim: this.act === 'swim',
      held: null,
      aim: 0,
      action: null,
      hurt: 0,
      dying: -1,
      t: this.t,
    });
    this.figures.end();
  }

  private hide(): void {
    this.studio?.dispose();
    this.studio = undefined;
    this.ctx.renderer.previewOccluders = undefined;
    this.occluders.clear();
    this.nextOcclusionCheck = 0;
    if (this.stageObserver) {
      this.stageObserver.disconnect();
      this.stageObserver = null;
      document.querySelector('#app')!.prepend(this.ctx.renderer.renderer.domElement);
      this.ctx.renderer.resize();
    }
    this.clearVillager();
    this.clearInk();
    this.nativeHuman?.dispose();
    this.nativeHuman = null;
    this.nativeHumanChar = null;
    this.humanNativeClips = [];
    this.charResidentGen++;
    this.charResident?.dispose();
    this.charResident = null;
    this.charResidentKey = null;
    this.controlsHost = null;
    if (this.look) {
      this.ctx.player.pitch = this.savedPitch;
      this.ctx.player.yaw = this.savedYaw;
      this.ctx.renderer.camera.visible = this.cameraWasVisible;
      if (this.hiddenInkBody) this.hiddenInkBody.visible = true;
      this.hiddenInkBody = undefined;
      this.ctx.renderer.setFov(this.savedFov);
    }
    this.look = null;
    cancelAnimationFrame(this.frame);
    this.frame = 0;
    this.group.removeFromParent();
    this.firstPerson?.dispose();
    this.firstPerson = null;
    this.controls?.remove();
    this.controls = null;
    this.turn = 0;
    this.fallFraming = 0;
    this.automatic = false;
    this.actionT = 0;
    this.motionButtons = [];
    this.turnInput = undefined;
    this.perspective = 'third';
    this.act = 'idle';
    this.stride = this.lift = this.hopT = 0;
  }

  dispose(): void {
    this.hide();
    this.figures.dispose();
    this.inkFigures?.dispose();
    this.inkMaterial.dispose();
    this.material.dispose();
  }
}
