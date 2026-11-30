import * as THREE from 'three';
import { makeInkMaterial } from '../../src/engine/render/ink-material';
import { GeometryBuilder, ALWAYS_COLOR } from '../../src/engine/render/geometry-builder';
import { loadCourier, CourierActor } from '../../src/systems/figures/quaternius-courier';
import { loadResident, residentMotions } from '../../src/systems/figures/resident-models';
import { ResidentFigure } from '../../src/systems/figures/kaykit-villager';
import { defaultLook } from '../../src/content/characters';
import { color } from '../../src/content/palette';
import { MonsterGroup } from '../../src/systems/combat/monsters';
import { ENEMIES, enemyIndex } from '../../src/content/enemies';
const api=(window as any).inkbloom;api.game.loop.stop();
const {ctx}=api;const root=ctx.scenes.active.root,physics=ctx.scenes.active.physics;
const mat=makeInkMaterial(),cloth=makeInkMaterial({cloth:true});
const y=8,x=64,z=64;
const b=new GeometryBuilder();b.mesh(new THREE.BoxGeometry(18,.2,18),new THREE.Matrix4().makeTranslation(x,y-.1,z),color('sand'),ALWAYS_COLOR);
const stage=new THREE.Mesh(b.build(),mat);root.add(stage);
physics.addBox('grounding-qa',{x:x-9,y:y-.2,z:z-9},{x:x+9,y,z:z+9});
const player=new CourierActor(await loadCourier('ranger'),cloth);root.add(player.model);
const npcKey='cube/Character_Female_2';
const npc=new ResidentFigure(await loadResident(npcKey),.37,residentMotions(npcKey));root.add(npc.root);npc.root.position.set(x+1.3,y,z);npc.root.rotation.y=Math.PI;
const monsters=[new MonsterGroup(ctx,physics,root,mat),new MonsterGroup(ctx,physics,root,mat)];
monsters[0].spawn(enemyIndex('giant'),new THREE.Vector3(x-2,y,z-5),{tag:'qa'});
monsters[1].spawn(enemyIndex('blot'),new THREE.Vector3(x-2,y,z-5),{tag:'qa'});
monsters[1].spawn(enemyIndex('weasel'),new THREE.Vector3(x+2,y,z-5),{tag:'qa'});
ctx.player.teleport(new THREE.Vector3(x,y,z+6));
let t=0,smallest=Infinity,feet=Infinity;
const radii=[ENEMIES[enemyIndex('giant')]!.halfWidth,ENEMIES[enemyIndex('blot')]!.halfWidth,ENEMIES[enemyIndex('weasel')]!.halfWidth];
function camera(mode='feet'){
 const c=ctx.renderer.camera;c.fov=45;c.updateProjectionMatrix();
 if(mode==='feet'){c.position.set(x, y+1.45,z+7.3);c.lookAt(x,y+.7,z);}
 else {c.position.set(x+10,y+10,z+13);c.lookAt(x,y+.6,z-1);}
 c.updateMatrixWorld(true);
}
function step(frames=1){for(let i=0;i<frames;i++){
 t+=1/60;ctx.state.clock+=1/60;
 player.pose(defaultLook('ranger'),{x:x-1.3,y,z,yaw:Math.PI,pitch:0,walk:t*6,stride:1,air:false,glide:false,hurt:0,dying:-1,t});
 npc.update(1/60,false,'walk');
 monsters.forEach(g=>g.update(1/60));
 const at=monsters.flatMap(g=>g.living());
 if(t>1)for(let a=0;a<at.length;a++)for(let c=a+1;c<at.length;c++)smallest=Math.min(smallest,Math.hypot(at[a]!.x-at[c]!.x,at[a]!.z-at[c]!.z)-radii[a]!-radii[c]!);
 player.model.updateMatrixWorld(true);npc.root.updateMatrixWorld(true);
 feet=Math.min(feet,new THREE.Box3().setFromObject(player.model,true).min.y-y,new THREE.Box3().setFromObject(npc.root,true).min.y-y);
}ctx.renderer.render();return {t,minimumMonsterGap:smallest,minimumSoleClearance:feet,positions:monsters.flatMap(g=>g.living()).map(p=>p.toArray())};}
(window as any).groundingQA={step,camera,player,npc,monsters};camera();step(80);
export {step,camera};
