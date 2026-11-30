import * as THREE from 'three';
import { MonsterGroup } from '/src/systems/combat/monsters';
import { npcBattles } from '/src/systems/combat/npc-combat';
const api=(window as any).inkbloom;
api.game.loop.stop();
const ctx=api.ctx,city=api.game.scenes.active,r=city.residents,b=npcBattles(ctx);
const victim=[...r.fighters.values()].sort((a:any,b:any)=>Math.abs(a.position.x-294)-Math.abs(b.position.x-294))[0] as any;
const events:any[]=[],audio:any[]=[];
ctx.events.on('npc:alarm',(e:any)=>events.push({...e,time:ctx.state.clock}));
const synth=api.game.loop.systems.find((s:any)=>s.id==='audio').synth;
const dialogue=synth.dialogue.bind(synth);
synth.dialogue=(name:any,at:any,opts:any)=>{const result=dialogue(name,at,opts);if(name.endsWith('-alarm'))audio.push({name,at:{...at},opts,played:!!result});return result;};
const group=new MonsterGroup(ctx,city.physics,city.root,new THREE.MeshStandardMaterial({color:0x181322}));
group.nav=r.alarmVillage.area().grid;
const p=victim.position.clone();p.x+=2.4;
group.spawn(0,p,{tag:'alarm-qa'});
const monster=(group as any).monsters[0];monster.hp=100000;victim.hp=10000;
const initial=new Map([...r.population()].map((s:any)=>[s.seed,{...r.poseFor(s)}]));
const start=ctx.state.clock;
function frame(){ctx.state.clock+=1/30;r.update(1/30);if(events.length)monster.stunT=10;group.update(1/30);}
function stats(){return {seconds:ctx.state.clock-start,events,audio,hp:monster.hp,dead:monster.dead,actors:r.actors.size,
 people:[...r.fighters].map(([s,f]:any)=>({seed:s.seed,name:s.name,role:f.alarmRole??null,p:f.position.toArray(),actor:r.actors.has(s),moved:Math.hypot(f.position.x-initial.get(s.seed).x,f.position.z-initial.get(s.seed).z)})),
 runners:[...r.fighters].filter(([s,f]:any)=>f.alarmRole==='report').map(([s,f]:any)=>({seed:s.seed,p:f.position.toArray(),altarDistance:Math.hypot(f.position.x-r.alarmVillage.altar.x,f.position.z-r.alarmVillage.altar.z)}))};}
function camera(at:any){ctx.player.teleport(new THREE.Vector3(at.x-12,at.y+6,at.z+16));ctx.renderer.camera.position.set(at.x-12,at.y+9,at.z+16);ctx.renderer.camera.lookAt(at.x,at.y+1,at.z);ctx.renderer.camera.updateMatrixWorld();ctx.renderer.render();}
function step(seconds:number){for(let i=0;i<seconds*30;i++)frame();camera(events.length>1?r.alarmVillage.altar:victim.position);return stats();}
for(let i=0;i<300&&!events.length;i++)frame();
camera(victim.position);
(window as any).alarmQA={step,stats,frame,camera,group,monster,r,b,ctx,victim,start,events,audio};
export const result=stats();
