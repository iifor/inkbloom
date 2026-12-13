import * as T from 'three';
import { clone } from 'three/examples/jsm/utils/SkeletonUtils.js';
import type { GLTF } from '@/engine/render/gltf-loader';
import type { Look } from '@/content/characters';
import { NativeOutfit } from './native-outfit';
import { MotionBlend } from './motion-blend';
import { DuoLegs } from './duo-legs';
import { studioPortrait } from '@/engine/render/duo-portrait';
import { duoFace } from './duo-face';

// The studio shares the loaded GLBs with the world, but owns its pose, dyes and lighting.
export class DuoStudio {
  private renderer = new T.WebGLRenderer({ alpha: true, antialias: true });
  private camera = new T.OrthographicCamera(-3, 3, 3, -3, .01, 60);
  private scene = new T.Scene();
  private model?: T.Object3D;
  private source?: GLTF;
  private mixer?: T.AnimationMixer;
  private action?: T.AnimationAction;
  private readonly blend = new MotionBlend();
  private legs?: DuoLegs;
  private frameHeight = 0;
  private focusY = 0;
  private face?: ReturnType<typeof duoFace>;
  private outfit?: NativeOutfit;
  private meshes: T.Mesh[] = [];
  private readonly portraits: T.MeshStandardMaterial[] = [];
  private look?: Look;
  private size = 4.5;
  private target = 2;
  private zoom = 1;
  private ink = false;
  private width = 0;
  private height = 0;

  constructor() {
    this.renderer.setPixelRatio(Math.min(2, Math.max(1.25, window.devicePixelRatio)));
    this.renderer.domElement.className = 'portrait-canvas';
    this.scene.add(new T.HemisphereLight(0xfff8ee, 0xf1d7df, 1.81));
    const light = (strength: number, color: number, x: number, y: number, z: number) => {
      const lamp = new T.DirectionalLight(color, strength);
      lamp.position.set(x,y,z);
      this.scene.add(lamp);
    };
    light(2.11,0xfff1db,-4,7,4);
    light(2.71,0xffddad,3,4,-4);
    light(.41,0xb8e0ff,2,2,4);
  }

  mount(stage: HTMLElement, turn: (delta: number) => void) {
    stage.append(this.renderer.domElement);
    let x = 0;
    stage.onpointerdown = e => {
      if (e.button !== 0) return;
      stage.setPointerCapture(e.pointerId);
      x = e.clientX;
    };
    stage.onpointermove = e => {
      if (!stage.hasPointerCapture(e.pointerId)) return;
      turn((e.clientX - x) * .012);
      x = e.clientX;
    };
    stage.ondblclick = () => { this.zoom = this.zoom === 1 ? 1.75 : 1; };
    stage.onwheel = e => {
      e.preventDefault();
      this.zoom = T.MathUtils.clamp(this.zoom * Math.exp(-e.deltaY * .001), 1, 2.2);
    };
  }

  show(source: GLTF, ink: boolean) {
    if (this.source === source) return;
    this.clear();
    this.source = source;
    this.ink = ink;
    this.model = clone(source.scene);
    this.scene.add(this.model);
    this.model.traverse(node => {
      if (!(node instanceof T.Mesh)) return;
      if (!ink) {
        node.geometry = node.geometry.clone();
        const material = studioPortrait(node);
        if (material) this.portraits.push(material);
      }
      this.meshes.push(node);
    });
    if (!ink) this.legs = new DuoLegs(this.model);
    this.mixer = new T.AnimationMixer(this.model);
    this.face = duoFace(this.model);
    this.play('Idle');
    this.mixer.update(0);
    const bounds = new T.Box3().setFromObject(this.model, true);
    this.target = (bounds.min.y + bounds.max.y) / 2;
    this.size = (bounds.max.y - bounds.min.y) * (ink ? 1.29 : 1.12);
    if (!ink) this.outfit = new NativeOutfit(this.meshes);
  }

  private dye(look: Look) {
    if (!this.outfit || look === this.look) return;
    this.look = look;
    this.outfit.apply(look);
  }

  private play(name: string) {
    if (this.action?.getClip().name === name) return;
    const clip = this.source?.animations.find(c => c.name === name);
    if (!clip) return;
    const previous = this.action;
    this.action = this.mixer!.clipAction(clip);
    if (!this.ink && /^(Sit_Down|Stand_Up|Jump_Start|Jump_End|Death)$/.test(name)) {
      this.action.setLoop(T.LoopOnce, 1);
      this.action.clampWhenFinished = true;
    }
    this.blend.start(previous, this.action, 0.19);
  }

  draw(dt: number, name: string, turn: number, look?: Look) {
    const canvas = this.renderer.domElement, stage = canvas.parentElement;
    if (!stage) return;
    const w = stage.clientWidth, h = stage.clientHeight;
    if (!w || !h) return;
    if (w !== this.width || h !== this.height) this.renderer.setSize(this.width=w,this.height=h,false);
    if (look) this.dye(look);
    this.legs?.restore();
    this.play(name);
    this.blend.advance(dt);
    this.mixer?.update(dt);
    if (this.blend.blendingLegs) this.legs?.align();
    this.face?.(dt,name);
    const moving = /Jump|Flying|Hover|Swim|Tread|Death|Roll|Defeat/.test(name);
    const height = Math.max(this.size * (moving ? 1.35 : 1), (this.ink ? 4.05 : 2.35) * h/w) / this.zoom;
    const y = (this.ink && !moving && this.zoom === 1 ? height * .405 : this.target) + Math.max(0, (this.size - height) * .43) + (/Jump|Flying|Hover/.test(name) ? .43 : 0);
    const cam = this.camera;
    const ease = this.frameHeight ? -Math.expm1(-13 * dt) : 1;
    this.frameHeight += (height - this.frameHeight) * ease;
    this.focusY += (y - this.focusY) * ease;
    cam.top = this.frameHeight/2; cam.bottom = -cam.top;
    cam.right = cam.top*w/h; cam.left = -cam.right;
    cam.position.set(0,this.focusY+.36,10);
    cam.lookAt(0,this.focusY,0);
    cam.updateProjectionMatrix();
    if (this.model) this.model.rotation.y = turn + (this.ink ? -.38 : -.16);
    this.renderer.render(this.scene,cam);
  }

  clear() {
    this.blend.clear();
    this.legs = undefined;
    this.frameHeight = 0;
    this.mixer?.stopAllAction();
    this.model?.removeFromParent();
    for (const mesh of this.meshes) {
      if (!this.ink) mesh.geometry.dispose();
      if (mesh instanceof T.SkinnedMesh) mesh.skeleton.dispose();
    }
    for (const material of this.portraits) material.dispose();
    this.portraits.length = 0;
    this.meshes.length = 0;
    this.action = this.model = this.mixer = this.outfit = this.source = this.look = this.face = undefined;
    this.zoom = 1;
    this.renderer.clear();
  }

  dispose() {
    this.clear();
    this.renderer.domElement.remove();
    this.renderer.dispose();
    this.renderer.forceContextLoss();
  }
}
