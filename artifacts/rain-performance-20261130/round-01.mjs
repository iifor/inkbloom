const task=await taskSpace('InkBloom rain performance');const page=task.page('p1');
console.log({space:task.spaceId});
await page.cdp('Emulation.setDeviceMetricsOverride',{width:1600,height:900,deviceScaleFactor:1,mobile:false});
await page.cdp('Page.addScriptToEvaluateOnNewDocument',{source:`window.requestAnimationFrame=cb=>setTimeout(()=>cb(performance.now()),16);window.cancelAnimationFrame=id=>clearTimeout(id);`});
await page.goto('http://127.0.0.1:5192/?world=rain-performance-20261130&seed=4242');
await page.waitForFunction(()=>!!window.inkbloom?.game.loop.isRunning,undefined,{timeout:60000});
console.log(await page.evaluate(()=>{inkbloom.game.loop.stop();return {info:inkbloom.info(),weather:inkbloom.ctx.renderer.atmosphere,systems:inkbloom.game.loop.systems.map(s=>s.id),renderer:Object.keys(inkbloom.ctx.renderer)};}));
console.log(await page.snapshot());
