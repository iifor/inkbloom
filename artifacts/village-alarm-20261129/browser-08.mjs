const task=await taskSpace(4),page=task.page('p1');
await page.reload();
await page.waitForFunction(()=>!!window.inkbloom,undefined,{timeout:30000});
console.log(await page.snapshot());
