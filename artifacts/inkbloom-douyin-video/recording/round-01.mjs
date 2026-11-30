const task = await taskSpace("InkBloom gameplay recording");
const page = task.page("p1");
await page.goto("http://localhost:5190",{timeout:30000});
console.log({spaceId:task.spaceId,page:page.label});
console.log(await page.snapshot());
