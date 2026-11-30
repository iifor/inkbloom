const task=await taskSpace(2);const page=task.page('p1');
console.log(await page.evaluate(async()=>{
 roamingQA.group.dispose();
 await import('/artifacts/monster-roaming-20261129/visual.ts?case=no-target');return roamingQA.step(1);
}));
console.log(await page.screenshot({path:'C:/Users/Administrator/Desktop/inkbloom/artifacts/monster-roaming-20261129/idle-start.png'}));
console.log(await page.evaluate(()=>roamingQA.step(720)));
console.log(await page.screenshot({path:'C:/Users/Administrator/Desktop/inkbloom/artifacts/monster-roaming-20261129/idle-after-12s.png'}));
