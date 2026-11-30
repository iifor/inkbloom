import fs from 'node:fs/promises';
const task=await taskSpace(1);const page=task.page('p1');
console.log(await page.evaluate(()=>{
 const a=inkbloom,e=promoTown,l=a.ctx.cities.byId(e.cityId);window.promoLayout=l;
 a.fly(true);a.teleport(e.x+75,e.z+95,e.y+36);a.look(Math.atan2(75,95),-.26);
 return {square:l.square,spawn:l.spawn,wheel:l.wheel,buildings:l.buildings.slice(0,3),surfaces:l.surfaces.slice(0,6),unlocked:a.ctx.state.unlocked,mediaTypes:['video/webm;codecs=vp9','video/webm;codecs=vp8','video/mp4;codecs=avc1.42E01E'].map(t=>[t,MediaRecorder.isTypeSupported(t)]),canvas:[document.querySelector('canvas').width,document.querySelector('canvas').height]};
}));
await page.waitForFunction(()=>inkbloom.ctx.renderer.renderer.info.render.calls>30,undefined,{timeout:20000});
const png=await page.evaluate(()=>{inkbloom.ctx.renderer.render();return document.querySelector('canvas').toDataURL('image/png')});
await fs.writeFile('C:/Users/Administrator/Desktop/inkbloom/artifacts/inkbloom-douyin-video/recording/overview.png',Buffer.from(png.split(',')[1],'base64'));
