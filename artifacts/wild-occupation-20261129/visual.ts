import * as THREE from 'three';
import { findOccupationPack } from '../../tests/support/occupation';
import { shared } from '../../src/engine/render/ink-material';
import { occupationAmount } from '../../src/world/wilderness/occupation';
import { npcBattles } from '../../src/systems/combat/npc-combat';
const api=(window as any).inkbloom, {ctx}=api;
const pack=findOccupationPack(ctx.wilderness,(id:string)=>ctx.cities.progress(id));
const p=pack[0]!;
const scene=ctx.scenes.active;
ctx.player.teleport(new THREE.Vector3(p.x+70,ctx.wilderness.heightAt(p.x+70,p.z+60)+1,p.z+60));
api.game.loop.start();
let elapsed=0;
const metrics:any[]=[];
function record(label:string) {
  const areas=[...ctx.state.wildOccupations.entries()].map(([id,a]:any)=>({id,...a,amount:occupationAmount(a,ctx.state.clock)}));
  const data={label,elapsed,clock:ctx.state.clock,areas,uniforms:shared.uWildOccupationCount.value,
    packAlive:pack.filter(m=>scene.monsters.group.has(m.id)).length};
  metrics.push(data); return data;
}
function frame(){ctx.renderer.render();}
function begin(){
  api.game.loop.stop();
  scene.monsters.occupation.clear();
  const camera=ctx.renderer.camera;camera.fov=55;camera.updateProjectionMatrix();
  camera.position.set(p.x+28,p.y+24,p.z+38);camera.lookAt(p.x,p.y+1,p.z);camera.updateMatrixWorld(true);
  frame();return record('before');
}
function step(seconds:number,label:string){
  for(let i=0;i<Math.round(seconds*30);i++) {ctx.state.clock+=1/30;elapsed+=1/30;scene.monsters.update(1/30);}
  frame();return record(label);
}
function kill(count:number,npc:boolean){
  const positions=scene.monsters.group.occupants().filter((m:any)=>pack.some(p=>p.id===m.id));
  const selected=positions.slice(0,count);
  let hits=0;
  for(const m of selected){
    const foe=[...npcBattles(ctx).enemies].find((e:any)=>e.alive()&&Math.hypot(e.position.x-m.x,e.position.z-m.z)<.01) as any;
    if(!foe)throw new Error('missing combat target');
    if(npc){foe.damage(10000,new THREE.Vector3(m.x,m.y??p.y,m.z+2));hits++;}
    else {
      const pos=foe.position;
      const origin=new THREE.Vector3(pos.x,pos.y+0.7,pos.z+1.8);
      const target=scene.monsters.group.raycast(origin,new THREE.Vector3(0,0,-1),4);
      if(!target)throw new Error('player ray missed');
      target.damage(10000,origin);hits++;
    }
  }
  scene.monsters.update(0);frame();return {hits,...record(npc?'NPC kill':'player kill')};
}
(window as any).occupationQA={pack,scene,begin,step,kill,metrics,record};
export {pack};
