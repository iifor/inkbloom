import * as THREE from 'three';
import { NpcFighter,npcBattles } from '/src/systems/combat/npc-combat';
import { MonsterGroup } from '/src/systems/combat/monsters';
import { ResidentFigure } from '/src/systems/figures/kaykit-villager';
import { loadResident,residentMotions } from '/src/systems/figures/resident-models';
import { combatJobForModel } from '/src/content/npc-jobs';
import { GeometryBuilder,ALWAYS_COLOR } from '/src/engine/render/geometry-builder';
import { makeInkMaterial } from '/src/engine/render/ink-material';
import { color } from '/src/content/palette';
const a=(window as any).inkbloom,ctx=a.ctx,city=a.game.scenes.active;
a.game.loop.stop();
const root=new THREE.Group();ctx.renderer.scene.add(root);
const base=new THREE.Vector3(350,14,200),physics=city.physics,battles=npcBattles(ctx);
physics.addBox('job-qa-floor',{x:330,y:13.7,z:177},{x:370,y:14,z:220},{tag:'walk-surface'});
const board=new GeometryBuilder();board.mesh(new THREE.BoxGeometry(40,.3,43),new THREE.Matrix4().makeTranslation(350,13.85,198.5),color('cream'),ALWAYS_COLOR);
root.add(new THREE.Mesh(board.build(),makeInkMaterial()));
const specs=[['knight',-4,0],['rpg/Warrior',0,0],['rpg/Ranger',-7,10],['animated/DoctorFemaleYoung',1,6],['rpg/Wizard',7,10],['barbarian',4,0],['animated/ChefFemale',-3,6],['animated/WorkerMale',6,5]] as const;
const units=await Promise.all(specs.map(async([key,x,z],i)=>{
 const model=await loadResident(key),actor=new ResidentFigure(model,0,residentMotions(key),2000+i,()=>14);
 const fighter=new NpcFighter(battles,physics,base.clone().add(new THREE.Vector3(x,0,z)),undefined,combatJobForModel(key));
 actor.root.position.copy(fighter.position);root.add(actor.root);return {key,actor,fighter};
}));
units[0].fighter.hp=40;
const group=new MonsterGroup(ctx,physics,root,makeInkMaterial());
for(const [i,x,z] of [[0,-4,-5],[0,4,-5],[1,0,-13]])group.spawn(i,base.clone().add(new THREE.Vector3(x,0,z)),{tag:'job-qa'});
for(const m of (group as any).monsters)m.hp=500;
const log:any[]=[];for(const type of ['npc:skill','monster:hit','villager:hit','villager:healed'] as const)ctx.events.on(type,e=>log.push({type,...e,time:ctx.state.clock}));
ctx.player.teleport(base.clone().add(new THREE.Vector3(60,12,60)));a.fly(true);
const systems=a.game.loop.systems,fx=systems.find(s=>s.id==='effects'),hud=systems.find(s=>s.id==='combat-overlay');
const start=ctx.state.clock;
function step(seconds:number){
 for(let i=0;i<Math.round(seconds*60);i++){
  const dt=1/60;ctx.state.clock+=dt;
  for(const u of units){const f=u.fighter;f.update(dt,()=>14);u.actor.root.position.copy(f.position);const target=f.target??f.patient;
   if(f.approachHeading!==undefined)u.actor.root.rotation.y=f.approachHeading;
   else if(target)u.actor.root.rotation.y=Math.atan2(target.position.x-f.position.x,target.position.z-f.position.z);
   if(f.busy)u.actor.combatPose(dt,f);else u.actor.update(dt,false);
  }
  group.update(dt);battles.update(dt);fx.update(dt);hud.update(dt);
 }
 camera();return status();
}
function camera(target=base,near=false){const c=ctx.renderer.camera;c.position.set(target.x+(near?4:19),target.y+(near?3:19),target.z+(near?5:25));c.lookAt(target.x,target.y+.7,target.z);c.updateMatrixWorld();ctx.renderer.render();}
function status(){return {seconds:ctx.state.clock-start,units:units.map(u=>({key:u.key,job:u.fighter.jobKey,hp:u.fighter.hp,max:u.fighter.maxHp,position:u.fighter.position.toArray(),swing:u.fighter.swing,heal:u.fighter.healing,block:u.fighter.blocking,clip:(u.actor as any).current.getClip().name,props:(u.actor as any).equipment?.map(p=>p.name)})),shots:[...battles.projectiles.shots].map(s=>({kind:s.kind,p:s.position.toArray()})),monsters:(group as any).monsters.map(m=>({hp:m.hp,p:m.body.pos.toArray(),dead:m.dead})),events:log.reduce((m,e)=>(m[e.type+(e.kind?':'+e.kind:'')]=(m[e.type+(e.kind?':'+e.kind:'')]??0)+1,m),{})};}
(window as any).jobsQA={step,status,camera,units,group,log,ctx,battles};
export const result=step(.55);
