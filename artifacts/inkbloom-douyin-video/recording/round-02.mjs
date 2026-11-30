const task=await taskSpace(1);const page=task.page('p1');
await page.goto('http://127.0.0.1:5190/?world=promo-recording-20261128&seed=42',{timeout:45000});
console.log(await page.snapshot());
