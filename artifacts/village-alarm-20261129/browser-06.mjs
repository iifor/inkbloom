const task=await taskSpace(4),page=task.page('p1');
for(let i=0;i<6;i++)console.log(await page.evaluate(()=>{const r=window.alarmQA.step(10);return {seconds:r.seconds,events:r.events,audio:r.audio,runners:r.runners,helpers:r.people.filter(p=>p.role==='help').length,hiddenHelpers:r.people.filter(p=>p.role==='help'&&!p.actor).length,hp:r.hp};}));
const result=await page.evaluate(()=>window.alarmQA.stats());
await (await import('node:fs/promises')).writeFile('C:/Users/Administrator/Desktop/inkbloom/artifacts/village-alarm-20261129/live-result-60s.json',JSON.stringify(result,null,2));
console.log(await page.screenshot({path:'C:/Users/Administrator/Desktop/inkbloom/artifacts/village-alarm-20261129/alarm-60s.png'}));
