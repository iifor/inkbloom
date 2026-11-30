const task=await taskSpace(18);
for(const label of ['p1','p2'])console.log(label,await task.page(label).evaluate(async()=> (await import('/artifacts/ink-net-20261129/live.ts')).result));
console.log(await task.page('p1').evaluate(()=>{const q=window.netQA;return q.ctx.apply({kind:'death',inkMonster:true,scene:{kind:'wild'},x:65,y:14,z:64});}));
await task.page('p1').waitForFunction(()=>window.netQA.ctx.combat.infected,undefined,{timeout:10000});
await task.page('p2').waitForFunction(()=>[...window.netQA.ctx.net.remote.players.values()].some(p=>(p.samples.at(-1)?.m.f&256)!==0),undefined,{timeout:10000}).catch(e=>console.log('flag wait',String(e)));
console.log(await task.page('p1').evaluate(()=>window.netQA.status()));
