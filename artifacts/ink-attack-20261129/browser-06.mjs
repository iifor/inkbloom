const task=await taskSpace(10),page=task.page('p1');
console.log(await page.evaluate(()=>{const q=window.inkQA;q.prepare();q.camera();return {canvas:document.querySelector('canvas').getBoundingClientRect().toJSON(),awaiting:q.ctx.input.awaitingCanvas};}));
await page.mouse.click(550,650,{label:'测试玩家左键攻击'});
const result=await page.evaluate(async()=>{
 const q=window.inkQA;q.ctx.input.update();const held=q.ctx.input.held('use');q.step(.005);q.ctx.input.update();
 const s=q.audio.synth,analyser=s.ctx.createAnalyser();analyser.fftSize=2048;s.buses.get('sfx').connect(analyser);
 const samples=new Float32Array(analyser.fftSize);let peak=0;const start=performance.now();let last=start;
 await new Promise(resolve=>{function frame(now){const dt=Math.min(.05,(now-last)/1000);last=now;q.step(dt);
  analyser.getFloatTimeDomainData(samples);for(const x of samples)peak=Math.max(peak,Math.abs(x));
  if(now-start<650)requestAnimationFrame(frame);else resolve();}requestAnimationFrame(frame);});
 s.buses.get('sfx').disconnect(analyser);return {manualMouseHeld:held,audioPeak:peak,...q.status()};
});
console.log(result);
await (await import('node:fs/promises')).writeFile('C:/Users/Administrator/Desktop/inkbloom/artifacts/ink-attack-20261129/manual-input.json',JSON.stringify(result,null,2));
