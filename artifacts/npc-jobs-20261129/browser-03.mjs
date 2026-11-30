const task=await taskSpace(7),page=task.page('p1');
await page.waitForSelector('loc=role:button[name*="开始："]',{state:'visible',timeout:30000});
await page.click('loc=role:button[name*="开始："]');
console.log(await page.evaluate(()=>({city:window.inkbloom.enterNearestCity(),info:window.inkbloom.info()})));
await page.waitForFunction(()=>window.inkbloom.game.scenes.active.residents.actors.size>=8,undefined,{timeout:30000});
console.log(await page.evaluate(()=>{const a=window.inkbloom;a.game.loop.stop();const r=a.game.scenes.active.residents;const all=r.alarmVillage.gather(r.alarmVillage.altar,1000);return {jobs:all.reduce((m,p)=>(m[p.jobKey]=(m[p.jobKey]??0)+1,m),{}),models:r.actors.size,altar:r.alarmVillage.altar};}));
