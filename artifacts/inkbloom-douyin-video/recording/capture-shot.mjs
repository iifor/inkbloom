import fs from 'node:fs/promises';
export async function captureShot(page,shot,seconds){
 const root='C:/Users/Administrator/Desktop/inkbloom/artifacts/inkbloom-douyin-gameplay-v2/assets';
 console.log(await page.evaluate(async({shot,seconds})=>{
  const a=inkbloom,e=promoTown,ctx=a.ctx,c=ctx.renderer.renderer.domElement;
  const {TUNING}=await import('/src/content/tuning.ts');
  const {calendarAt,calendarClock}=await import('/src/world/climate/calendar.ts');
  const hour=calendarAt(calendarClock(ctx.state)).hour;
  if(hour<8||hour>12)ctx.state.calendarOffset+=((10-hour+24)%24)*TUNING.day.length/24;
  ctx.input.clear();a.fly(true);
  if(shot==='overview'){a.game.scenes.enterCity(e);a.teleport(e.x+75,e.z+95,e.y+36);a.look(Math.atan2(75,95),-.26);}
  if(shot==='hills'){a.exitCity();a.teleport(105,32,18);a.look(-1.45,-.12);}
  if(shot==='river'){a.exitCity();const v=ctx.wilderness.riverAt(0,100);window.promoRiver=v;a.teleport(v.x-v.half-12,100,6);a.look(-2.1,-.12);}
  if(shot==='street'){a.game.scenes.enterCity(e);a.teleport(282,190);a.fly(false);a.look(-Math.PI/2,-.04);}
  if(shot==='paint'){
   a.game.scenes.enterCity(e);const b=promoLayout.buildings[0];
   a.teleport(b.x+b.hw+4.2,b.z,b.foot+.08);a.fly(false);a.look(Math.PI/2,.08);
   a.game.belt.active.mode='graffiti';
   // Set the wall to blue through the real input path before the yellow take.
   a.game.belt.active.colorIndex=ctx.state.unlocked.indexOf(0);a.step(2);
   ctx.input.setHeld('use',true);await new Promise(resolve=>setTimeout(resolve,1500));ctx.input.setHeld('use',false);
   a.game.belt.active.colorIndex=ctx.state.unlocked.indexOf(3);
  }
  window.promoShot={shot,seconds,ready:false,done:false,frames:0,frameIntervals:[],prev:0};
  return {shot,info:a.info(),canvas:[c.width,c.height],river:window.promoRiver??null};
 },{shot,seconds}));
 // Let chunks and their genuine model assets settle before recording starts.
 await page.evaluate(()=>new Promise(resolve=>setTimeout(resolve,1800)));
 const image=await page.evaluate(()=>{inkbloom.ctx.renderer.render();return document.querySelector('canvas').toDataURL('image/png')});
 await fs.writeFile(`${root}/${shot}-first.png`,Buffer.from(image.split(',')[1],'base64'));
 await page.evaluate(({shot,seconds})=>{
  const a=inkbloom,e=promoTown,ctx=a.ctx,loop=a.game.loop,c=ctx.renderer.renderer.domElement;
  const stream=c.captureStream(30),chunks=[];
  const recorder=new MediaRecorder(stream,{mimeType:'video/mp4;codecs=avc1.42E01E',videoBitsPerSecond:14000000});
  recorder.ondataavailable=e=>{if(e.data.size)chunks.push(e.data)};
  const start=performance.now(),before=loop.before;
  loop.before=()=>{
   const now=performance.now(),t=Math.min(seconds,(now-start)/1000),u=t/seconds;
   if(promoShot.prev)promoShot.frameIntervals.push(now-promoShot.prev);promoShot.prev=now;promoShot.frames++;
   if(shot==='overview'){const angle=.668+u*.20;const radius=121-u*14;ctx.player.position.set(e.x+Math.sin(angle)*radius,e.y+36-u*4,e.z+Math.cos(angle)*radius);a.look(angle,-.26);}
   if(shot==='hills'){ctx.player.position.set(105+u*32,18+u*3,32+u*8);a.look(-1.45+u*.2,-.12);}
   if(shot==='river'){const v=promoRiver;ctx.player.position.set(v.x-v.half-12+u*5,6,100+u*23);a.look(-2.1+u*.15,-.12);}
   if(shot==='street'){ctx.input.setHeld('forward',t<seconds-1);a.look(-Math.PI/2+Math.sin(u*Math.PI)*.08,-.04);}
   if(shot==='paint'){ctx.input.setHeld('use',t>=1.5&&t<3.4);a.look(Math.PI/2+Math.max(0,t-4)*.012,.08);}
   before();
  };
  recorder.onstop=()=>{loop.before=before;ctx.input.clear();stream.getTracks().forEach(t=>t.stop());window.promoRecordedBlob=new Blob(chunks,{type:'video/mp4'});promoShot.done=true;};
  recorder.start(500);setTimeout(()=>recorder.stop(),seconds*1000);promoShot.ready=true;
 },{shot,seconds});
 await page.waitForFunction(()=>window.promoShot.done,undefined,{timeout:(seconds+12)*1000});
 const downloadWait=page.waitForEvent('download',{timeout:30000});
 await page.evaluate(shot=>{const link=document.createElement('a');link.href=URL.createObjectURL(promoRecordedBlob);link.download=`${shot}.mp4`;link.click();},shot);
 const download=await downloadWait;await download.saveAs(`${root}/${shot}.mp4`);
 const result=await page.evaluate(()=>{const s=promoShot;const sorted=[...s.frameIntervals].sort((a,b)=>a-b);return {shot:s.shot,seconds:s.seconds,frames:s.frames,p95FrameMs:sorted[Math.floor(sorted.length*.95)],maxFrameMs:Math.max(...sorted),recordedBytes:promoRecordedBlob.size,info:inkbloom.info(),brushHint:inkbloom.game.belt.active.hint};});
 await fs.writeFile(`${root}/${shot}-capture.json`,JSON.stringify(result,null,2));console.log(result);
}
