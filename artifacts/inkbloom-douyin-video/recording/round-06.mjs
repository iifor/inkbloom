import fs from 'node:fs/promises';
const task=await taskSpace(1);const page=task.page('p1');
console.log(await page.evaluate(()=>{
 const a=inkbloom,r=a.ctx.renderer,c=r.renderer.domElement;
 c.style.width='1080px';c.style.height='1920px';r.maxPixelRatio=1;r.pixelRatio=1;r.governor.frame=()=>false;r.resize();
 const towns=a.ctx.wilderness.entrancesNear(64,64,1).sort((a,b)=>Math.hypot(a.x-64,a.z-64)-Math.hypot(b.x-64,b.z-64));
 window.promoTown=towns[0];a.game.scenes.enterCity(promoTown);a.fly(true);
 return {towns:towns.slice(0,5),info:a.info(),canvas:[c.width,c.height]};
}));
const png=await page.evaluate(()=>{inkbloom.ctx.renderer.render();return document.querySelector('canvas').toDataURL('image/png')});
await fs.writeFile('C:/Users/Administrator/Desktop/inkbloom/artifacts/inkbloom-douyin-video/recording/city.png',Buffer.from(png.split(',')[1],'base64'));
