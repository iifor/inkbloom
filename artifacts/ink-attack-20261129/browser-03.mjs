const task=await taskSpace(10),page=task.page('p1');
console.log(await page.evaluate(async()=> (await import('/artifacts/ink-attack-20261129/live-qa.ts')).result));
console.log(await page.evaluate(()=>{const q=window.inkQA;q.press();return q.step(.2);}));
console.log(await page.screenshot({path:'C:/Users/Administrator/Desktop/inkbloom/artifacts/ink-attack-20261129/windup.png'}));
