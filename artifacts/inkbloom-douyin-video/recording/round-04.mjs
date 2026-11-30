const task=await taskSpace(1);const page=task.page('p1');
await page.cdp('Emulation.setDeviceMetricsOverride',{width:1080,height:1920,deviceScaleFactor:1,mobile:false});
console.log(await page.snapshot());
