const task=await taskSpace(18),a=task.page('p1'),b=task.page('p2');
console.log('diagnostic',await a.evaluate(()=>({s:window.netQA.status(),swing:window.inkbloom.game.loop.systems.find(s=>s.id==='infection').swing,awaiting:window.netQA.ctx.input.awaitingCanvas})));
const all={};
for(const [name,hp,shield] of [['blocked',100,20],['partial-block',100,5],['down',5,0]]){
 await b.evaluate(({hp,shield})=>window.netQA.ready(hp,shield),{hp,shield});await a.evaluate(()=>window.netQA.ready());
 await a.waitForFunction(()=>window.inkbloom.game.loop.systems.find(s=>s.id==='infection').swing===0,undefined,{timeout:5000});
 await a.mouse.click(550,650,{label:'验证联机防御结算'});
 await b.waitForFunction(()=>window.netQA.log.some(e=>e.type==='ink:impact'),undefined,{timeout:10000});
 const result={a:await a.evaluate(()=>window.netQA.status()),b:await b.evaluate(()=>window.netQA.status())};all[name]=result;
 console.log(name,{a:{events:result.a.log,marker:result.a.marker,numbers:result.a.numbers},b:{hp:result.b.hp,shield:result.b.shield,alive:result.b.alive,events:result.b.log}});
 for(const [p,side] of [[a,'attacker'],[b,'victim']])console.log(await p.screenshot({path:'C:/Users/Administrator/Desktop/inkbloom/artifacts/ink-net-20261129/'+name+'-'+side+'.png'}));
}
await(await import('node:fs/promises')).writeFile('C:/Users/Administrator/Desktop/inkbloom/artifacts/ink-net-20261129/defence-results.json',JSON.stringify(all,null,2));
