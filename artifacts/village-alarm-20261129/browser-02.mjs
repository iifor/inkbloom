const entry=(await listTaskSpaces()).find(s=>s.name==='InkBloom village alarm 20261129');
console.log({entry});
if(entry){const task=await taskSpace(entry.id),page=task.page('p1');console.log(await page.snapshot());}
