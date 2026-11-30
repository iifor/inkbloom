import * as THREE from 'three';
import { MonsterGroup } from '../../src/systems/combat/monsters';
import { makeInkMaterial } from '../../src/engine/render/ink-material';
import { enemyIndex } from '../../src/content/enemies';
const api=(window as any).inkbloom;api.game.loop.stop();
const {ctx}=api,physics=ctx.scenes.active.physics;
// A separate combatant registry isolates the no-target case from resident NPCs already nearby.
const group=new MonsterGroup({...ctx},physics,ctx.scenes.active.root,makeInkMaterial());
const homes=[new THREE.Vector3(61,ctx.wilderness.heightAt(61,64),64),new THREE.Vector3(67,ctx.wilderness.heightAt(67,64),64),new THREE.Vector3(64,ctx.wilderness.heightAt(64,69),69)];
['blot','spitter','weasel'].forEach((key,i)=>group.spawn(enemyIndex(key),homes[i]!,{tag:'roaming-qa'}));
ctx.player.teleport(new THREE.Vector3(200,5,200));
const camera=ctx.renderer.camera;camera.fov=55;camera.updateProjectionMatrix();camera.position.set(64,9,79);camera.lookAt(64,1.5,64);camera.updateMatrixWorld(true);
let t=0;const walked=[0,0,0],paused=[0,0,0],farthest=[0,0,0];
function step(frames=1){for(let f=0;f<frames;f++){
 const before=group.living().map(p=>p.clone());t+=1/60;ctx.state.clock+=1/60;group.update(1/60);
 group.living().forEach((p,i)=>{const d=p.distanceTo(before[i]!);walked[i]!+=d;if(d<.001)paused[i]!+=1/60;farthest[i]=Math.max(farthest[i]!,p.distanceTo(homes[i]!));});
}ctx.renderer.render();return {seconds:t,walked,paused,farthest,positions:group.living().map(p=>p.toArray()),aggro:(group as any).monsters.map(m=>m.aggro)};}
(window as any).roamingQA={step,group,homes};step();
