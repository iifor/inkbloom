const task=await taskSpace(1);const page=task.page('p1');
await page.click('loc=role:button[name*="开始："]');
console.log(await page.evaluate(async()=>{
 if(!window.groundingQA) await import('/artifacts/contact-grounding-20261129/visual.ts');
 inkbloom.game.loop.stop();const r=groundingQA.step(240);
 const c=inkbloom.ctx.renderer.camera;c.position.set(64,9.4,56.6);c.lookAt(64,8.7,64);c.updateMatrixWorld(true);inkbloom.ctx.renderer.render();
 return r;
}));
console.log(await page.screenshot({path:'C:/Users/Administrator/Desktop/inkbloom/artifacts/contact-grounding-20261129/feet-close.png'}));
