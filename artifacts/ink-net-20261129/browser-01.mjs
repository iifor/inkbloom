const task=await taskSpace('InkBloom two browser ink combat 20261129');
console.log({space:task.spaceId});
const a=task.page('p1');await a.goto('http://127.0.0.1:5197/?server=127.0.0.1:5198');
await a.waitForFunction(()=>!!window.inkbloom,undefined,{timeout:45000});
console.log(await a.snapshot());
const b=await task.newPage();await b.goto('http://localhost:5197/?server=127.0.0.1:5198');
await b.waitForFunction(()=>!!window.inkbloom,undefined,{timeout:45000});
console.log(await b.snapshot());
