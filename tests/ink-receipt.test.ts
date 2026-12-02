import { useResidentPlayers } from './support/identified-player';
import { expect, it } from 'vitest';
import { WorldHost } from '@/world/net/host';
import { createWorldState } from '@/world/state';
import { defaultLook } from '@/content/characters';
import { GROUNDED, parseClientMessage } from '@/world/net/protocol';
import { headless } from './support/headless';
function setup() {
 const host=new WorldHost(createWorldState('receipt',7));
 const join=(token:string)=>{const r=host.join(token,token,defaultLook('courier'));if(!r.ok)throw Error(r.reason);return r.id;};
 const a=join('receipt-a'),b=join('receipt-b'),scene={kind:'wild'} as const;
 for(const [id,z] of [[a,0],[b,-1.5]])host.move(id!,{p:[0,0,z!],v:[0,0,0],yaw:0,pitch:0,f:GROUNDED},scene,null);
 host.patch(a,{kind:'death',inkMonster:true,scene,x:0,y:0,z:0});
 const blow=host.inkTouch(a,b,false)[0]!.m;if(blow.t!=='inkBlow')throw Error('blow');
 return {host,a,b,serial:blow.serial,scene};
}
it.each([[12,0,.88],[0,12,1],[7,5,.93],[5,0,0]])('broadcasts actual damage %s and shield %s once', (amount,absorbed,hp)=>{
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
 expect(host.inkReceipt(b,serial,13,0,.87)).toEqual([]);
 expect(host.inkReceipt(b,serial,12,0,NaN)).toEqual([]);
 host.tick(3.1);expect(host.inkReceipt(b,serial,12,0,.88)).toEqual([]);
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

useResidentPlayers();
