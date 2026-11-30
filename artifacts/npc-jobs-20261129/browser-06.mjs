const task=await taskSpace(7),page=task.page('p1');
console.log(await page.evaluate(()=>window.jobsQA.step(6)));
console.log(await page.evaluate(()=>{const q=window.jobsQA;return {damage:q.log.filter(e=>e.type==='monster:hit').slice(0,12).map(e=>e.amount),received:q.log.filter(e=>e.type==='villager:hit').slice(0,12).map(e=>e.amount),heals:q.log.filter(e=>e.type==='villager:healed').length};}));
console.log(await page.screenshot({path:'C:/Users/Administrator/Desktop/inkbloom/artifacts/npc-jobs-20261129/team-combat.png'}));
console.log(await page.evaluate(()=>{const q=window.jobsQA;q.camera(q.units[2].fighter.position,true);return q.status().units[2];}));
console.log(await page.screenshot({path:'C:/Users/Administrator/Desktop/inkbloom/artifacts/npc-jobs-20261129/archer.png'}));
