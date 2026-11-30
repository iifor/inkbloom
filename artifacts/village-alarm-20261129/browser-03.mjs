const task=await taskSpace(4),page=task.page('p1');
await page.click('loc=role:button[name*="开始："]');
console.log(await page.evaluate(()=>{const a=window.inkbloom;const city=a.enterNearestCity();return {city,info:a.info()};}));
await page.waitForFunction(()=>window.inkbloom.game.scenes.active.residents?.people.size>3,undefined,{timeout:30000}).catch(e=>console.log(String(e)));
console.log(await page.evaluate(()=>{const a=window.inkbloom;a.game.loop.stop();const c=a.game.scenes.active,r=c.residents;return {scene:a.info(),keys:Object.keys(r??{}),altar:r?.alarmVillage?.altar,people:r?.people?[...r.people].slice(0,6).map(([key,v])=>({key,keys:Object.keys(v),p:v.fighter?.position.toArray()})):[]};}));
