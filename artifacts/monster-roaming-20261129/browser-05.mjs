const task=await taskSpace(2);const page=task.page('p1');
await page.click('loc=role:button[name*="开始："]');
console.log(await page.evaluate(async()=>{await import('/artifacts/monster-roaming-20261129/visual.ts?case=no-target');return roamingQA.step(1);}));
console.log(await page.screenshot({path:'C:/Users/Administrator/Desktop/inkbloom/artifacts/monster-roaming-20261129/idle-start.png'}));
const result=await page.evaluate(()=>roamingQA.step(1200));console.log(result);
const fs=await import('node:fs/promises');await fs.writeFile('C:/Users/Administrator/Desktop/inkbloom/artifacts/monster-roaming-20261129/metrics.json',JSON.stringify(result,null,2));
console.log(await page.screenshot({path:'C:/Users/Administrator/Desktop/inkbloom/artifacts/monster-roaming-20261129/idle-after-20s.png'}));
