const task = await taskSpace('InkBloom player ink attack feedback 20261129');
const page = task.page('p1');
console.log({ space: task.spaceId });
await page.goto('http://127.0.0.1:5197/?world=ink-attack-feedback-20261129&seed=7');
await page.waitForFunction(() => !!window.inkbloom, undefined, { timeout: 30000 });
console.log(await page.snapshot());
