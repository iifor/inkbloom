const task=await taskSpace(18),a=task.page('p1'),b=task.page('p2');
await a.mouse.click(550,650,{label:'点击发动墨怪攻击'});
await b.waitForFunction(()=>window.netQA.log.some(e=>e.type==='ink:impact'),undefined,{timeout:10000});
const results={a:await a.evaluate(()=>window.netQA.status()),b:await b.evaluate(()=>window.netQA.status())};console.log(results);
for(const [p,name] of [[a,'hit-attacker'],[b,'hit-victim']])console.log(await p.screenshot({path:'C:/Users/Administrator/Desktop/inkbloom/artifacts/ink-net-20261129/'+name+'.png'}));
await(await import('node:fs/promises')).writeFile('C:/Users/Administrator/Desktop/inkbloom/artifacts/ink-net-20261129/hit.json',JSON.stringify(results,null,2));
