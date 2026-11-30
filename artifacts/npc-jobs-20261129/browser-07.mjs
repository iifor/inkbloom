const task=await taskSpace(7),page=task.page('p1');
const result=await page.evaluate(()=>{const q=window.jobsQA;for(let i=0;i<150;i++){q.step(1/60);if(q.units[2].fighter.swing>.35&&q.units[2].fighter.swing<.6)break;}q.camera(q.units[2].fighter.position,true);return q.status();});
await (await import('node:fs/promises')).writeFile('C:/Users/Administrator/Desktop/inkbloom/artifacts/npc-jobs-20261129/live-result.json',JSON.stringify(result,null,2));
console.log({archer:result.units[2],shots:result.shots,events:result.events});
console.log(await page.screenshot({path:'C:/Users/Administrator/Desktop/inkbloom/artifacts/npc-jobs-20261129/archer-shooting.png'}));
console.log(await page.evaluate(()=>{const q=window.jobsQA;q.camera(q.units[3].fighter.position,true);return q.status().units[3];}));
console.log(await page.screenshot({path:'C:/Users/Administrator/Desktop/inkbloom/artifacts/npc-jobs-20261129/doctor-healing.png'}));
