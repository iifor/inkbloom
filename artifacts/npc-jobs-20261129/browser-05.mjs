const task=await taskSpace(7),page=task.page('p1');
await page.reload();
await page.waitForSelector('loc=role:button[name*="开始："]',{state:'visible',timeout:30000});
await page.click('loc=role:button[name*="开始："]');
await page.waitForFunction(()=>window.inkbloom.game.scenes.active.residents.actors.size>=3,undefined,{timeout:30000});
console.log(await page.evaluate(async()=>{window.inkbloom.game.loop.stop();const q=await import('/artifacts/npc-jobs-20261129/live-qa.ts');return q.result;}));
console.log(await page.screenshot({path:'C:/Users/Administrator/Desktop/inkbloom/artifacts/npc-jobs-20261129/team-start.png'}));
