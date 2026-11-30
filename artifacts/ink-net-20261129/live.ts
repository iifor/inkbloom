import * as THREE from 'three';
import { MonsterFigures } from '/src/systems/combat/monster-figure';
const a=(window as any).inkbloom,ctx=a.ctx,systems=a.game.loop.systems;
a.game.loop.stop();const me=ctx.net.me,attacker=location.hostname==='127.0.0.1';
const find=(id:string)=>systems.find(s=>s.id===id);
const log:any[]=[],poses:any[]=[],wire:any[]=[];
for(const type of ['ink:attack','ink:impact','player:hurt','rival:hit','player:died'])ctx.events.on(type,e=>log.push({type,...e}));
const draw=MonsterFigures.prototype.draw;MonsterFigures.prototype.draw=function(form,p){
 if(p.attack>=0)poses.push({form:form.key,x:p.x,z:p.z,phase:p.attack});return draw.call(this,form,p);
};
const handle=ctx.net.handle.bind(ctx.net);ctx.net.handle=m=>{wire.push(m);handle(m);};
ctx.player.teleport(new THREE.Vector3(65,14,attacker?64:62.5));ctx.player.yaw=attacker?0:Math.PI;ctx.player.pitch=0;
ctx.player.forward.set(0,0,attacker?-1:1);ctx.player.body.vel.set(0,0,0);
const floor=new THREE.Mesh(new THREE.BoxGeometry(14,.2,14),new THREE.MeshStandardMaterial({color:0xb8bb9c}));
floor.position.set(65,13.9,64);ctx.renderer.scene.add(floor);
ctx.combat.grace=0;ctx.combat.hp=ctx.combat.maxHp;
let frozen=false;
function render(){const cam=ctx.renderer.camera;cam.position.set(attacker?68:62,16.4,attacker?67:60);cam.lookAt(65,14.8,63.2);cam.updateMatrixWorld();find('combat-overlay').update(0);ctx.renderer.render();}
function status(){return {me,hp:ctx.combat.hp,maxHp:ctx.combat.maxHp,shield:ctx.combat.shieldLeft,alive:ctx.combat.alive,infected:ctx.combat.infected,
 log,poses:poses.slice(-35),wire:wire.filter(m=>['inkBlow','inkResult','gesture','inkStatus','rejected'].includes(m.t)),marker:document.querySelector('.hud-cross')?.className,
 numbers:[...document.querySelectorAll('.dmg')].map(e=>e.textContent),particles:find('effects').mesh.count};}
const timer=setInterval(()=>{ctx.input.update();ctx.state.clock+=.02;ctx.net.update(.02);
 if(!frozen){find('infection').update(.02);ctx.net.remote.update(.02);find('effects').update(.02);find('hud').update(.02);find('combat-overlay').update(.02);render();}
},20);
(window as any).netQA={ctx,log,poses,wire,status,render,freeze(v=true){frozen=v;},clear(){log.length=poses.length=wire.length=0;},
 ready(hp=100,shield=0){frozen=false;ctx.combat.hp=hp;ctx.combat.alive=true;ctx.combat.grace=0;ctx.combat.shieldLeft=0;ctx.combat.shield(shield,10);ctx.input.setHeld('use',false);this.clear();},
 stop(){clearInterval(timer);ctx.input.setHeld('use',false);}};
export const result=status();
