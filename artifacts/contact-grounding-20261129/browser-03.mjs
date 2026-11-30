const task=await taskSpace(1);const page=task.page('p1');
await page.click('loc=role:button[name*="开始："]');
console.log(await page.evaluate(()=>({href:location.href,state:inkbloom.ctx.state.id,info:inkbloom.info(),keys:Object.keys(inkbloom.game)})));
console.log(await page.snapshot());
