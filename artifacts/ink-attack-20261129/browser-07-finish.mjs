const task=await taskSpace(10),page=task.page('p1');
await page.evaluate(()=>window.inkQA.restore());
await task.finish({keep:[]});
