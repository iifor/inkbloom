export async function prepare(page, location='lake') {
 console.log(await page.evaluate(async(location)=>{
  const api=inkbloom,r=api.ctx.renderer;api.game.loop.stop();api.fly(true);
  const p=location==='lake'?[120,4,-102]:[64,4,64];api.teleport(p[0],p[2],p[1]);api.look(0,-0.55);
  r.maxPixelRatio=1;r.pixelRatio=1;r.resize();r.governor.frame=()=>false;
  for(let i=0;i<180;i++){api.game.loop.step(1/60);await new Promise(resolve=>setTimeout(resolve,17));}
  api.game.loop.stop();Object.assign(r.atmosphere,{hour:12,year:.375,seaTemp:25});
  Object.assign(r.atmosphere.weather,{rain:0,cloud:0,wet:0,snowfall:0,freshSnow:0,frost:0,litter:0,fog:0,windX:1,windZ:1,flash:0,rainbow:0});
  const gl=r.renderer.getContext();window.rainProbe={queries:[],programs:[]};
  const original=gl.getProgramInfoLog.bind(gl);gl.getProgramInfoLog=(program)=>{const t=performance.now();const result=original(program);rainProbe.programs.push({ms:performance.now()-t,pass:r.timer.current?.name,headers:gl.getAttachedShaders(program).map(s=>gl.getShaderSource(s).split('\n').filter(l=>l.startsWith('#define')).slice(0,35))});return result;};
  return {position:api.info().pos,buffer:[gl.drawingBufferWidth,gl.drawingBufferHeight],running:api.game.loop.isRunning};
 },location));
}

export async function measure(page, label, config) {
 const result=await page.evaluate(async(config)=>{
  const r=inkbloom.ctx.renderer,gl=r.renderer.getContext();
  if(inkbloom.game.loop.isRunning)throw Error('loop running');
  Object.assign(r.atmosphere.weather,{rain:config.rain,cloud:config.cloud,wet:config.wet});
  const oldPrecip=r.precipitation.render;
  if(config.noParticles)r.precipitation.render=()=>{};
  const postMesh=r.postScene.children[0],oldBefore=postMesh.onBeforeRender;
  if(config.noRings)postMesh.onBeforeRender=()=>{r.post.uniforms.uRainfall.value=0;};
  if(config.noPuddles)postMesh.onBeforeRender=()=>{r.post.uniforms.uWet.value=0;};
  const originalSky=r.skyReflection?.render;
  if(config.uncached){postMesh.onBeforeRender=()=>{r.post.uniforms.uCachedSky.value=false;};r.skyReflection.render=()=>{};}
  const atmosphere=inkbloom.game.loop.systems.find(s=>s.id==='atmosphere'),originalWeather=atmosphere.weather;
  const cpu=new Map();
  if(config.fullLoop){atmosphere.weather=(...args)=>({...originalWeather(...args),precip:config.rain,snow:0,wetness:config.wet,cloud:config.cloud,thunder:config.thunder??0,snowCover:0,frost:0,fog:0});atmosphere.weatherT=0;atmosphere.snap=true;atmosphere.update(0);inkbloom.game.loop.profile=cpu;}
  const waitGpu=async()=>{const sync=gl.fenceSync(gl.SYNC_GPU_COMMANDS_COMPLETE,0);gl.flush();const start=performance.now();while(gl.clientWaitSync(sync,0,0)===gl.TIMEOUT_EXPIRED){if(performance.now()-start>5000)throw Error('GPU timeout');await new Promise(resolve=>setTimeout(resolve,1));}gl.deleteSync(sync);};
  await waitGpu();rainProbe.programs=[];
  const frames=[],intervals=[],gpu={};const totals=new Map();const oldSet=totals.set.bind(totals);
  totals.set=(name,value)=>{const delta=value-(totals.get(name)??0);(gpu[name]??=[]).push(delta);return oldSet(name,value);};
  r.passTimes=totals;let next=performance.now(),last=0;
  try {
   for(let f=0;f<150;f++){
    let delay=next-performance.now();while(delay>0){await new Promise(resolve=>setTimeout(resolve,delay));delay=next-performance.now();}
    const t=performance.now();if(last)intervals.push(t-last);last=t;next=t+1000/60;if(config.strikes&&f%30===0)r.strike({x:120,y:0,z:-115},f+1);if(config.fullLoop)inkbloom.game.loop.step(1/60);else r.render();frames.push(performance.now()-t);gl.flush();
   }
   await waitGpu();r.passTimes=null;
  }finally{r.passTimes=null;r.precipitation.render=oldPrecip;postMesh.onBeforeRender=oldBefore;atmosphere.weather=originalWeather;inkbloom.game.loop.profile=null;if(config.uncached)r.skyReflection.render=originalSky;}
  const summary=values=>{const a=[...values].sort((a,b)=>a-b);return {mean:a.reduce((a,b)=>a+b,0)/a.length,p50:a[Math.floor(a.length*.5)],p95:a[Math.floor(a.length*.95)],max:a.at(-1)};};
  return {config,buffer:[gl.drawingBufferWidth,gl.drawingBufferHeight],frames,intervals,gpu,programs:rainProbe.programs,summary:{cpu:summary(frames),systems:Object.fromEntries([...cpu].map(([k,v])=>[k,v/frames.length])),interval:summary(intervals),gpu:Object.fromEntries(Object.entries(gpu).map(([k,v])=>[k,summary(v)]))},error:gl.getError()};
 },config);
 await (await import('node:fs/promises')).writeFile(`C:/Users/Administrator/Desktop/inkbloom/artifacts/rain-performance-20261130/${label}.json`,JSON.stringify(result,null,2));
 console.log(label,JSON.stringify({summary:result.summary,programs:result.programs,error:result.error}));
}
