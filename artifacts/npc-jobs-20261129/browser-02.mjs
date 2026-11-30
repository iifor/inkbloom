const task=await taskSpace(7),page=task.page('p1');
await page.goto('http://127.0.0.1:5197/?world=npc-jobs-qa-20261129&seed=7');
await page.waitForFunction(()=>!!window.inkbloom,undefined,{timeout:30000});
console.log(await page.snapshot());
