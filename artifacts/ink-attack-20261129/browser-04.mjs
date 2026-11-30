const task=await taskSpace(10),page=task.page('p1');
console.log(await page.evaluate(()=>{
 const q=window.inkQA;
 q.press=()=>{q.ctx.input.setHeld('use',true);q.ctx.input.update();q.step(.005);q.ctx.input.setHeld('use',false);q.ctx.input.update();return q.status();};
 q.prepare();q.press();q.step(.2);q.camera(true);return q.status();
}));
console.log(await page.screenshot({path:'C:/Users/Administrator/Desktop/inkbloom/artifacts/ink-attack-20261129/windup-verified.png'}));
console.log(await page.evaluate(()=>{const q=window.inkQA;q.step(.13);q.camera(true);return q.status();}));
console.log(await page.screenshot({path:'C:/Users/Administrator/Desktop/inkbloom/artifacts/ink-attack-20261129/hit.png'}));
