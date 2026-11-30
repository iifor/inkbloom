const task=await taskSpace(4),page=task.page('p1');
console.log(await page.evaluate(async()=>{const {result}=await import('/artifacts/village-alarm-20261129/live-qa.ts');return {...result,people:result.people.length};}));
console.log(await page.screenshot({path:'C:/Users/Administrator/Desktop/inkbloom/artifacts/village-alarm-20261129/alarm-attack.png'}));
