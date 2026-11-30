const task=await taskSpace(1);const page=task.page('p1');
console.log(await page.evaluate(async()=>{await import('/artifacts/contact-grounding-20261129/visual.ts');return groundingQA.step(100);}));
console.log(await page.screenshot({path:'C:/Users/Administrator/Desktop/inkbloom/artifacts/contact-grounding-20261129/feet.png'}));
