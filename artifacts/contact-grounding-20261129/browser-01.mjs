const task = await taskSpace('InkBloom collision and foot grounding 20261129');
const page = task.page('p1');
console.log({space:task.spaceId,page:page.label});
await page.goto('http://127.0.0.1:5190/?world=contact-grounding-20261129&seed=42');
console.log(await page.snapshot());
