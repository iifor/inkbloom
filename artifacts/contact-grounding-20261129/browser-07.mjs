const task=await taskSpace(1);const page=task.page('p1');
console.log(await page.evaluate(async()=>{
 if(!window.groundingQA) await import('/artifacts/contact-grounding-20261129/visual.ts');
 inkbloom.game.loop.stop();const q=groundingQA;
 const started=performance.now();for(let i=0;i<300;i++)q.npc.update(1/60,false,'walk');
 const ms=(performance.now()-started)/300;
 const samples=q.npc.soles.samples.reduce((n,s)=>n+s.indices.length,0);
 const result=q.step(80);q.camera('crowd');inkbloom.ctx.renderer.render();
 return {...result,npcAnimationMs:ms,soleVertices:samples};
}));
console.log(await page.screenshot({path:'C:/Users/Administrator/Desktop/inkbloom/artifacts/contact-grounding-20261129/crowd.png'}));
console.log(await page.snapshot());
