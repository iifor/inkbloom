const task=await taskSpace(1);const page=task.page('p1');
await page.click('@2');
console.log(await page.evaluate(()=>({info:inkbloom.info(),world:inkbloom.ctx.state.id,seed:inkbloom.ctx.state.seed,canvas:[document.querySelector('canvas').width,document.querySelector('canvas').height]})));
console.log(await page.screenshot({path:'C:/Users/Administrator/Desktop/inkbloom/artifacts/inkbloom-douyin-video/recording/start.png'}));
