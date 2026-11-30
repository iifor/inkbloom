const task=await taskSpace(2);const page=task.page('p1');
await page.click('loc=role:button[name*="开始："]');
console.log(await page.evaluate(async()=>{await import('/artifacts/monster-roaming-20261129/visual.ts');return roamingQA.step(1);}));
console.log(await page.screenshot({path:'C:/Users/Administrator/Desktop/inkbloom/artifacts/monster-roaming-20261129/start.png'}));
console.log(await page.evaluate(()=>roamingQA.step(720)));
console.log(await page.screenshot({path:'C:/Users/Administrator/Desktop/inkbloom/artifacts/monster-roaming-20261129/after-12s.png'}));
