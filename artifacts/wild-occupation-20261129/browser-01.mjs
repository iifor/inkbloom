const task = await taskSpace('InkBloom wilderness occupation 20261129');
const page = task.page('p1');
console.log({space:task.spaceId,page:page.label});
await page.goto('http://127.0.0.1:5190/?world=occupation-qa-20261129&seed=1');
await page.waitForFunction(()=>!!window.inkbloom,undefined,{timeout:30000});
console.log(await page.snapshot());
