const task=await taskSpace(3),page=task.page('p1');
await page.cdp('Emulation.setDeviceMetricsOverride',{width:2560,height:1440,deviceScaleFactor:1,mobile:false});
const {prepare,measure}=await import('./profile-rain.mjs');
await prepare(page,'lake');
await measure(page,'full-clear-1440',{rain:0,cloud:0,wet:0,fullLoop:true});
await measure(page,'full-rain-1440',{rain:1,cloud:1,wet:1,fullLoop:true,thunder:1});
await measure(page,'rain-1440-no-puddles',{rain:1,cloud:1,wet:1,noPuddles:true});
await measure(page,'rain-1440-no-rings',{rain:1,cloud:1,wet:1,noRings:true});
await measure(page,'rain-1440-all',{rain:1,cloud:1,wet:1});
