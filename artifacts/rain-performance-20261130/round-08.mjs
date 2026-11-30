const task=await taskSpace(3),page=task.page('p1');
await page.click('loc=role:button[name="开始：世界 33 · Lv 1"]');
await page.cdp('Emulation.setDeviceMetricsOverride',{width:2560,height:1440,deviceScaleFactor:1,mobile:false});
const {prepare,measure}=await import('./profile-rain.mjs');await prepare(page,'lake');
for(let i=0;i<4;i++)await measure(page,`final-audio-rain-${i}`,{rain:1,cloud:1,wet:1,fullLoop:true,thunder:1,strikes:true});
console.log(await page.evaluate(()=>{const audio=inkbloom.game.loop.systems.find(s=>s.id==='audio');return {audio:audio.synth.ctx?.state,rainPlaying:audio.rainBed?.playing,renderPrograms:inkbloom.ctx.renderer.renderer.info.programs.length};}));
