const task=await taskSpace('InkBloom NPC professions 20261129'),page=task.page('p1');
console.log({space:task.spaceId});
await page.goto('http://127.0.0.1:5190/?world=npc-jobs-qa-20261129&seed=7');
await page.waitForFunction(()=>!!window.inkbloom,undefined,{timeout:30000});
console.log(await page.snapshot());
