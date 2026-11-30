const task = await taskSpace(3), page = task.page('p1');
console.log(await page.snapshot());
