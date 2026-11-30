const task=await taskSpace(3),page=task.page('p1');
await page.cdp('Emulation.setDeviceMetricsOverride',{width:2560,height:1440,deviceScaleFactor:1,mobile:false});
await page.cdp('Profiler.enable');await page.cdp('Profiler.start');
console.log(await page.evaluate(async()=>{
 const api=inkbloom,loop=api.game.loop,wild=api.game.scenes.wild,stats={},restore=[];
 const wrap=(obj,key,label)=>{const old=obj?.[key];if(typeof old!=='function')return;obj[key]=function(...a){const t=performance.now();try{return old.apply(this,a);}finally{const ms=performance.now()-t;const v=stats[label]??(stats[label]={n:0,total:0,max:0});v.n++;v.total+=ms;v.max=Math.max(v.max,ms);}};restore.push(()=>obj[key]=old);};
 for(const [key,obj] of Object.entries(wild))if(obj&&typeof obj.update==='function')wrap(obj,'update',key);
 const a=loop.systems.find(s=>s.id==='atmosphere'),weather=a.weather;a.weather=(...args)=>({...weather(...args),precip:1,snow:0,wetness:1,cloud:1,thunder:1});a.weatherT=0;
 const frames=[];
 for(let f=0;f<300;f++){const t=performance.now();loop.step(1/60);frames.push(performance.now()-t);await new Promise(resolve=>setTimeout(resolve,Math.max(0,17-(performance.now()-t))));}
 a.weather=weather;restore.forEach(f=>f());return {world:api.ctx.state.id,seed:api.ctx.wilderness.seed,stats,max:Math.max(...frames),avg:frames.reduce((a,b)=>a+b,0)/frames.length};
}));
const {profile}=await page.cdp('Profiler.stop');await(await import('node:fs/promises')).writeFile('C:/Users/Administrator/Desktop/inkbloom/artifacts/rain-performance-20261130/rain-full.cpuprofile',JSON.stringify(profile));
console.log(profile.nodes.filter(n=>n.callFrame.url.includes('/src/')).sort((a,b)=>(b.hitCount??0)-(a.hitCount??0)).slice(0,18).map(n=>({f:n.callFrame.functionName,file:n.callFrame.url.split('/src/')[1],hits:n.hitCount})));
