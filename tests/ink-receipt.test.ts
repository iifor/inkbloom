import * as slices from '@/world/net/slices';
import { expect, it, vi } from 'vitest';
import { WorldHost } from '@/world/net/host';
import { createWorldState } from '@/world/state';
import { defaultLook } from '@/content/characters';
import { GROUNDED, parseClientMessage } from '@/world/net/protocol';
import { headless } from './support/headless';
function setup() {
 const host=new WorldHost(createWorldState('receipt',7));
 const join=(token:string)=>{const r=host.join(token,token,defaultLook('courier'));if(!r.ok)throw Error(r.reason);return r.id;};
 const a=join('receipt-a'),scene={kind:'wild'} as const;
 const slice = slices.newSlice();
 const mock = vi.spyOn(slices, 'newSlice').mockReturnValueOnce({ ...slice, observing: false, infectedAt: null });
 const b=join('receipt-b');
 mock.mockRestore();
 for(const [id,z] of [[a,0],[b,-1.5]])host.move(id!,{p:[0,0,z!],v:[0,0,0],yaw:0,pitch:0,f:GROUNDED},scene,null);
 expect(host.patch(a,{kind:'chooseFaction',faction:'ink'}).ok).toBe(true);
 const blow=host.inkTouch(a,b,false)[0]!.m;if(blow.t!=='inkBlow')throw Error('blow');
 return {host,a,b,serial:blow.serial,scene};
}
it.each([[12,0,.88],[5,0,0]])('broadcasts actual duel damage %s and shield %s once', (amount,absorbed,hp)=>{
 const {host,a,b,serial}=setup();
 const result=host.inkReceipt(b,serial,amount!,absorbed!,hp!);
 expect(result.map(r=>r.to).sort()).toEqual([a,b]);
 expect(result[0]!.m).toMatchObject({t:'inkResult',amount,absorbed,hp,attacker:a,target:b});
 expect(host.inkReceipt(b,serial,amount!,absorbed!,hp!)).toEqual([]);
});
it('rejects forged ownership, unknown, expired and excessive receipts',()=>{
 const {host,a,b,serial}=setup();
 expect(host.inkReceipt(a,serial,12,0,.88)).toEqual([]);
 expect(host.inkReceipt(b,serial+1,12,0,.88)).toEqual([]);
 expect(host.inkReceipt(b,serial,18,0,.82)).toEqual([]);
 expect(host.inkReceipt(b,serial,7,5,.93)).toEqual([]);
 expect(host.inkReceipt(b,serial,12,0,NaN)).toEqual([]);
 host.tick(3.1);expect(host.inkReceipt(b,serial,12,0,.88)).toEqual([]);
});

it('lets a ranger hit an opposing ink player in range with the equipped role and enforces recovery', () => {
 const {host,a,b,scene}=setup();
 host.updateProfile(b,'弓手',defaultLook('rpg/Ranger'));
 const move = (distance:number) => host.move(b,{p:[0,0,-distance],v:[0,0,0],yaw:Math.PI,pitch:0,f:GROUNDED},scene,null);
 move(31);
 expect(host.roleHit(b,a,false)).toEqual([]);
 move(20);
 expect(host.roleHit(b,b,false)).toEqual([]);
 expect(host.roleHit(b,a,false)[0]?.m).toMatchObject({t:'inkBlow', damage:22, ranged:true, human:true});
 expect(host.roleHit(b,a,false)).toEqual([]);
});
it('keeps the finishing receipt after the victim death patch clears kill credit tokens',()=>{
 const {host,b,serial,scene}=setup();
 host.patch(b,{kind:'death',inkMonster:true,inkBlow:serial,scene,x:0,y:0,z:-1.5});
 expect(host.inkReceipt(b,serial,5,0,0)[0]!.m).toMatchObject({t:'inkResult',hp:0});
});
it('does not broadcast ignored damage or accept it twice',()=>{
 const {host,b,serial}=setup();expect(host.inkReceipt(b,serial,0,0,1)).toEqual([]);
 expect(host.inkReceipt(b,serial,12,0,.88)).toEqual([]);
});
it('validates receipt values at the network boundary',()=>{
 for(const hp of [-1,2,null,'1'])expect(parseClientMessage(JSON.stringify({t:'inkReceipt',serial:1,amount:12,absorbed:0,hp}))).toBeNull();
 expect(parseClientMessage(JSON.stringify({t:'inkReceipt',serial:1,amount:0,absorbed:12,hp:1}))).toMatchObject({t:'inkReceipt'});
});
it('shows only the health actually lost on a lethal blow',()=>{
 const h=headless();h.combat.hp=5;h.combat.damagePlayer(12,undefined,{inkMonster:true});
 expect(h.combat.hp).toBe(0);
 expect(h.log.find(e=>e.type==='player:hurt')!.payload).toMatchObject({amount:5,absorbed:0});
});

it('requires a timed server charge for a heavy spell and consumes it on hit', () => {
  const {host,a,b,scene}=setup();
  host.updateProfile(b,'牧师',defaultLook('rpg/Cleric'));
  const move=()=>{
    host.move(b,{p:[0,0,-10],v:[0,0,0],yaw:Math.PI,pitch:0,f:GROUNDED},scene,null);
    host.move(a,{p:[0,0,0],v:[0,0,0],yaw:0,pitch:0,f:GROUNDED},scene,null);
  };
  move();
  expect(host.roleHit(b,a,false,'alternateHeavy')).toEqual([]);
  host.chargeRole(b,true);
  host.tick(0.4); move();
  expect(host.roleHit(b,a,false,'alternateHeavy')).toEqual([]);
  host.tick(0.85); move();
  host.tick(0.80); move(); // Automatic release at two seconds, then the native clip reaches contact.
  expect(host.roleHit(b,a,false,'alternateHeavy')[0]?.m).toMatchObject({t:'inkBlow',ranged:true,damage:21*1.65});
  host.tick(1.3); move();
  host.chargeRole(b,true);
  host.tick(1.8); host.chargeRole(b,true); // Duplicate press must not refresh its starting time.
  host.tick(1.7); move(); // A stale reservation cannot authorize another heavy hit.
  expect(host.roleHit(b,a,false,'alternateHeavy')).toEqual([]);
});
