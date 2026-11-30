const task=await taskSpace(7),page=task.page('p1');
console.log(await page.evaluate(async()=>{const q=await import('/artifacts/npc-jobs-20261129/live-qa.ts');return q.result;}));
console.log(await page.screenshot({path:'C:/Users/Administrator/Desktop/inkbloom/artifacts/npc-jobs-20261129/team-start.png'}));
