const task=await taskSpace(18),a=task.page('p1'),b=task.page('p2');
for(const p of [a,b])await p.evaluate(()=>{const q=window.netQA;q.ready();q.ctx.events.on('ink:impact',()=>setTimeout(()=>{q.freeze();q.render();},40));});
console.log(await a.evaluate(()=>({target:window.netQA.ctx.net.remote.inkTarget(false,2.2),canvas:document.querySelector('canvas').getBoundingClientRect().toJSON()})));
await a.mouse.click(550,650,{label:'墨怪玩家主动攻击'});
await b.waitForFunction(()=>window.netQA.log.some(e=>e.type==='ink:impact'),undefined,{timeout:10000});
const results={a:await a.evaluate(()=>window.netQA.status()),b:await b.evaluate(()=>window.netQA.status())};console.log(results);
for(const [p,name] of [[a,'hit-attacker'],[b,'hit-victim']])console.log(await p.screenshot({path:'C:/Users/Administrator/Desktop/inkbloom/artifacts/ink-net-20261129/'+name+'.png'}));
await(await import('node:fs/promises')).writeFile('C:/Users/Administrator/Desktop/inkbloom/artifacts/ink-net-20261129/hit.json',JSON.stringify(results,null,2));
