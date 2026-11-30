const task=await taskSpace(1);const page=task.page('p1');
await page.waitForSelector('loc=role:button[name^="开始"]',{state:'visible',timeout:60000});
await page.cdp('Emulation.setDeviceMetricsOverride',{width:1080,height:1920,deviceScaleFactor:1,mobile:false});
console.log(await page.snapshot());
