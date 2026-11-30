const task=await taskSpace(3),page=task.page('p1');
await page.cdp('Emulation.setDeviceMetricsOverride',{width:2560,height:1440,deviceScaleFactor:1,mobile:false});
await page.cdp('Page.addScriptToEvaluateOnNewDocument',{source:`window.requestAnimationFrame=cb=>setTimeout(()=>cb(performance.now()),16);window.cancelAnimationFrame=id=>clearTimeout(id);`});
await page.goto('http://127.0.0.1:5192/?world=rain-sky-20261130&seed=4242');
await page.waitForFunction(()=>!!window.inkbloom?.game.loop.isRunning,undefined,{timeout:60000});
const {prepare,measure}=await import('./profile-rain.mjs');await prepare(page,'lake');
await page.evaluate(()=>{const r=inkbloom.ctx.renderer;window.optimizedSky=r.post.fragmentShader;window.legacySky=optimizedSky.replace('if (body >= 1.0) return cloud;','');});
for(const [name,opt]of [['sky-fast-a',true],['sky-old-a',false],['sky-fast-b',true],['sky-old-b',false]]){
 await page.evaluate(async(opt)=>{const r=inkbloom.ctx.renderer;r.post.fragmentShader=opt?optimizedSky:legacySky;r.post.needsUpdate=true;await r.renderer.compileAsync(r.postScene,r.postCam);r.render();},opt);
 await measure(page,name,{rain:1,cloud:1,wet:1});
}
await page.evaluate(async()=>{const r=inkbloom.ctx.renderer;r.post.fragmentShader=optimizedSky;r.post.needsUpdate=true;await r.renderer.compileAsync(r.postScene,r.postCam);r.render();});
await measure(page,'sky-fast-full',{rain:1,cloud:1,wet:1,fullLoop:true,thunder:1});
