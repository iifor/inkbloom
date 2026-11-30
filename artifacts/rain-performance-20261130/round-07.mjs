const task=await taskSpace(3),page=task.page('p1');
await page.cdp('Emulation.setDeviceMetricsOverride',{width:2560,height:1440,deviceScaleFactor:1,mobile:false});
await page.cdp('Page.addScriptToEvaluateOnNewDocument',{source:`window.requestAnimationFrame=cb=>setTimeout(()=>cb(performance.now()),16);window.cancelAnimationFrame=id=>clearTimeout(id);`});
await page.goto('http://127.0.0.1:5192/?world=rain-final-20261130&seed=4242');
await page.waitForFunction(()=>!!window.inkbloom?.game.loop.isRunning,undefined,{timeout:60000});
await page.evaluate(()=>inkbloom.game.loop.stop());
console.log(await page.snapshot());
