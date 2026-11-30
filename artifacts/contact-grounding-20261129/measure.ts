import { readFile } from 'node:fs/promises';
import * as T from 'three';
import { GLTFLoader } from 'three/examples/jsm/loaders/GLTFLoader.js';
import { characterModelPath, defaultLook } from '../../src/content/characters';
import { makeInkMaterial } from '../../src/engine/render/ink-material';
import { CourierActor } from '../../src/systems/figures/quaternius-courier';
import { ResidentFigure } from '../../src/systems/figures/kaykit-villager';
import { residentMotions } from '../../src/systems/figures/resident-models';
const load = async (path:string) => {const b=await readFile('public/'+path); return new GLTFLoader().parseAsync(b.buffer.slice(b.byteOffset,b.byteOffset+b.byteLength),'');};
const floor=(root:T.Object3D)=>{root.updateMatrixWorld(true); return new T.Box3().setFromObject(root,true).min.y;};
const p={x:0,y:0,z:0,yaw:0,pitch:0,walk:0,stride:0,air:false,glide:false,hurt:0,dying:-1,t:0};
for(const key of ['courier','ranger','casual','cube/Character_Female_2','platformer/Character'] as const){
 const model=await load(characterModelPath(key)!); const mat=makeInkMaterial({cloth:true}); const actor=new CourierActor(model.scene,mat);
 const values=[]; for(const stride of [0,1,1.7]) {let min=Infinity,max=-Infinity;for(let i=0;i<64;i++){actor.pose(defaultLook(key),{...p,stride,walk:i/64*Math.PI*2,t:i/60}); const y=floor(actor.model);min=Math.min(min,y);max=Math.max(max,y);}values.push({stride,min,max});}
 console.log('player',key,values);actor.dispose();mat.dispose();
}
const shared=(await load('models/quaternius/animated/BaseCharacter.glb')).animations;
for(const key of ['rogue','animated/CasualFemale','rpg/Wizard','cube/Character_Female_2','platformer/Character'] as const){
 const source=await load('models/'+(key==='rogue'?'kaykit/':'quaternius/')+key+'.glb');if(key.startsWith('animated/'))source.animations=shared;
 const actor=new ResidentFigure(source,0.37,residentMotions(key));const values=[];
 for(const motion of ['idle','walk'] as const){let min=Infinity,max=-Infinity;for(let i=0;i<120;i++){actor.update(1/60,false,motion);const y=floor(actor.root);min=Math.min(min,y);max=Math.max(max,y);}values.push({motion,min,max});}
 console.log('npc',key,values);actor.dispose();
}
