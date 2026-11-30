const task=await taskSpace(18);
for(const label of ['p1','p2']){
 const p=task.page(label);await p.goto(label==='p1'?'http://127.0.0.1:5197/?server=127.0.0.1:5198':'http://localhost:5197/?server=127.0.0.1:5198');
 await p.waitForFunction(()=>!!window.inkbloom?.ctx.net,undefined,{timeout:45000});
 console.log(label,await p.evaluate(async()=> (await import('/artifacts/ink-net-20261129/live.ts')).result));
}
await task.page('p1').evaluate(()=>window.netQA.ctx.apply({kind:'death',inkMonster:true,scene:{kind:'wild'},x:65,y:14,z:64}));
await task.page('p2').waitForFunction(()=>[...window.netQA.ctx.net.remote.players.values()].some(p=>(p.samples.at(-1)?.m.f&256)!==0),undefined,{timeout:10000});
console.log('both connected and infected attacker visible');
