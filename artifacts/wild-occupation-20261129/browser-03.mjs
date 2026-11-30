const task=await taskSpace(3),page=task.page('p1');
await page.click('loc=role:button[name*="开始："]');
console.log(await page.evaluate(async()=>{const m=await import('/artifacts/wild-occupation-20261129/visual.ts');return m.pack;}));
await page.waitForFunction(()=>window.occupationQA.pack.every(m=>window.occupationQA.scene.monsters.group.has(m.id)),undefined,{timeout:30000});
console.log(await page.evaluate(()=>window.occupationQA.begin()));
console.log(await page.screenshot({path:'C:/Users/Administrator/Desktop/inkbloom/artifacts/wild-occupation-20261129/before.png'}));
