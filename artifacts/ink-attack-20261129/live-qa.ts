import * as THREE from 'three';
import { NpcFighter, npcBattles } from '/src/systems/combat/npc-combat';
import { ResidentFigure } from '/src/systems/figures/kaykit-villager';
import { loadResident, residentMotions } from '/src/systems/figures/resident-models';
import { GeometryBuilder, ALWAYS_COLOR } from '/src/engine/render/geometry-builder';
import { makeInkMaterial } from '/src/engine/render/ink-material';
import { color } from '/src/content/palette';
const a = (window as any).inkbloom, ctx = a.ctx;
a.game.loop.stop();
const originalInfection = ctx.state.infectedAt;
const physics = ctx.scenes.active.physics, battles = npcBattles(ctx);
const base = new THREE.Vector3(350, 14, 200), root = new THREE.Group();
ctx.renderer.scene.add(root);
physics.addBox('ink-feedback-qa-floor', {x:340,y:13.7,z:188},{x:360,y:14,z:213},{tag:'walk-surface'});
const board = new GeometryBuilder();
board.mesh(new THREE.BoxGeometry(20,.3,25),new THREE.Matrix4().makeTranslation(350,13.85,200.5),color('cream'),ALWAYS_COLOR);
root.add(new THREE.Mesh(board.build(), makeInkMaterial()));
const units = await Promise.all([['animated/DoctorFemaleYoung','villager'],['knight','guard']].map(async([key,job],i) => {
  const actor = new ResidentFigure(await loadResident(key),0,residentMotions(key),9000+i,()=>14);
  const fighter = new NpcFighter(battles,physics,new THREE.Vector3(355,14,197+i*4),undefined,job as any);
  actor.root.position.copy(fighter.position); root.add(actor.root); return {actor,fighter};
}));
const systems = a.game.loop.systems;
const infection = systems.find(s=>s.id==='infection'), fx = systems.find(s=>s.id==='effects');
const hud = systems.find(s=>s.id==='hud'), overlay = systems.find(s=>s.id==='combat-overlay');
const audio = systems.find(s=>s.id==='audio');
const log:any[] = [], sounds:any[] = [];
for(const type of ['ink:attack','ink:impact','villager:hit','player:hurt'])
  ctx.events.on(type,e=>log.push({type,time:ctx.state.clock,...e}));
for(const kind of ['noise','tone']) {
  const original = audio.synth[kind].bind(audio.synth);
  audio.synth[kind] = (options) => { sounds.push({kind,...options});return original(options); };
}
ctx.player.teleport(base);ctx.player.yaw=0;ctx.player.pitch=0;ctx.player.forward.set(0,0,-1);
ctx.state.infectedAt={scene:ctx.scenes.active.ref,x:350,y:14,z:200,kills:0};
ctx.combat.alive=true;ctx.combat.hp=ctx.combat.maxHp;
infection.update(3);ctx.player.update(.001);
audio.synth.setListener(ctx.player.eye,{x:1,y:0,z:0});
function camera(side=false) {
 const c=ctx.renderer.camera;
 if(side){c.position.set(353.8,16.7,203);c.lookAt(350,14.8,199.4);}
 else {c.position.set(350,15.75,203.08);c.lookAt(350,15.4,197);}
 c.updateMatrixWorld();overlay.update(0);ctx.renderer.render();
}
function step(seconds:number) {
 for(let t=0;t<seconds-1e-8;t+=.005){const dt=Math.min(.005,seconds-t);ctx.input.update();ctx.state.clock+=dt;infection.update(dt);
  for(const u of units){const f=u.fighter;f.hurt=Math.max(0,f.hurt-dt);f.blocking=Math.max(0,f.blocking-dt);u.actor.root.position.copy(f.position);u.actor.combatPose(dt,f);}
  fx.update(dt);overlay.update(dt);
 }
 hud.update(0);camera();return status();
}
function prepare(which=0,kills=0,hp?:number) {
 ctx.input.setHeld('use',false);step(1);
 ctx.state.infectedAt={scene:ctx.scenes.active.ref,x:350,y:14,z:200,kills};
 ctx.player.teleport(base);ctx.player.yaw=0;ctx.player.forward.set(0,0,-1);
 units.forEach((u,i)=>{u.fighter.position.set(i===which?350:356,14,i===which?198.5:198);u.fighter.hp=u.fighter.maxHp;u.fighter.down=0;u.fighter.hurt=u.fighter.blocking=0;});
 if(hp!==undefined)units[which].fighter.hp=hp;
 log.length=0;sounds.length=0;step(.005);return status();
}
function press(){ctx.input.setHeld('use',true);step(.005);ctx.input.setHeld('use',false);return status();}
function status(){return {hp:units.map(u=>u.fighter.hp),attackAge:infection.attackAge,hitstop:infection.hitstop,
 events:log.map(e=>({...e,anchor:undefined})),sounds:sounds.map(s=>({kind:s.kind,freq:s.freq,dur:s.dur,gain:s.gain})),
 marker:document.querySelector('.hud-cross')?.className,floaters:[...document.querySelectorAll('.dmg')].map(e=>e.textContent),
 audio:audio.synth.ctx?.state,particles:fx.mesh.count};}
(window as any).inkQA={step,prepare,press,status,camera,units,infection,ctx,log,sounds,audio,
 restore(){ctx.state.infectedAt=originalInfection;ctx.input.setHeld('use',false);}};
export const result=prepare();
