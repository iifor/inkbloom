const task=await taskSpace(3),page=task.page('p1');
await page.cdp('Emulation.setDeviceMetricsOverride',{width:2560,height:1440,deviceScaleFactor:1,mobile:false});
const result=await page.evaluate(async()=>{
 const r=inkbloom.ctx.renderer,gl=r.renderer.getContext(),mesh=r.postScene.children[0],optimized=r.post;
 const old=optimized.clone();old.uniforms=optimized.uniforms;old.fragmentShader=optimized.fragmentShader.replace('if (body >= 1.0) return cloud;','');
 mesh.material=old;await r.renderer.compileAsync(r.postScene,r.postCam);mesh.material=optimized;
 const width=gl.drawingBufferWidth,height=gl.drawingBufferHeight,a=new Uint8Array(width*height*4),b=new Uint8Array(a.length);
 const nowFn=performance.now.bind(performance),now=nowFn();performance.now=()=>now;r.lastFrame=now;
 const cases=[];let shot;
 try{
  for(const [name,hour,cloud,rain]of [['rain-day',12,1,1],['rain-night',0,1,1],['cloud-break',12,.55,.4],['clear',12,0,0]]){
   r.atmosphere.hour=hour;Object.assign(r.atmosphere.weather,{cloud,rain,wet:rain,flash:0});
   mesh.material=optimized;r.render();gl.readPixels(0,0,width,height,gl.RGBA,gl.UNSIGNED_BYTE,a);
   if(name==='rain-day')shot=r.renderer.domElement.toDataURL('image/png');
   mesh.material=old;r.render();gl.readPixels(0,0,width,height,gl.RGBA,gl.UNSIGNED_BYTE,b);
   let total=0,max=0,changed=0;for(let i=0;i<a.length;i++){const delta=Math.abs(a[i]-b[i]);total+=delta;max=Math.max(max,delta);if(delta>1)changed++;}
   cases.push({name,meanChannelDifference:total/a.length,maxChannelDifference:max,channelsOverOne:changed});
  }
 }finally{mesh.material=optimized;old.dispose();performance.now=nowFn;}
 return {cases,shot,error:gl.getError(),buffer:[width,height]};
});
const fs=await import('node:fs/promises'),dir='C:/Users/Administrator/Desktop/inkbloom/artifacts/rain-performance-20261130/';
await fs.writeFile(dir+'final-rain.png',Buffer.from(result.shot.split(',')[1],'base64'));delete result.shot;
await fs.writeFile(dir+'visual-comparison.json',JSON.stringify(result,null,2));console.log(result);
