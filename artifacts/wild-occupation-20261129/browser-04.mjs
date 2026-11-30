const task=await taskSpace(3),page=task.page('p1');
await page.cdp('Emulation.setDeviceMetricsOverride',{width:1280,height:800,deviceScaleFactor:1,mobile:false});
console.log(await page.evaluate(()=>{
 const q=window.occupationQA,c=window.inkbloom.ctx.renderer.camera,p=q.pack[0];
 c.fov=65;c.updateProjectionMatrix();c.position.set(p.x+12,p.y+32,p.z+18);c.lookAt(p.x,p.y,p.z);c.updateMatrixWorld(true);
 return q.step(0.1,'camera ready');
}));
console.log(await page.screenshot({path:'C:/Users/Administrator/Desktop/inkbloom/artifacts/wild-occupation-20261129/before.png'}));
console.log(await page.evaluate(()=>window.occupationQA.step(59,'before threshold')));
console.log(await page.evaluate(()=>window.occupationQA.step(2,'threshold crossed')));
console.log(await page.evaluate(()=>window.occupationQA.step(10,'half drained')));
console.log(await page.screenshot({path:'C:/Users/Administrator/Desktop/inkbloom/artifacts/wild-occupation-20261129/half-drained.png'}));
console.log(await page.evaluate(()=>window.occupationQA.step(10,'fully drained')));
console.log(await page.screenshot({path:'C:/Users/Administrator/Desktop/inkbloom/artifacts/wild-occupation-20261129/drained.png'}));
