const task=await taskSpace(1);const page=task.page('p1');
await page.click('loc=role:button[name*="开始："]');
console.log(await page.evaluate(()=>{
 inkbloom.game.loop.stop();delete inkbloom.ctx.state.infectedAt;
 inkbloom.ctx.combat.hp=inkbloom.ctx.combat.maxHp;inkbloom.ctx.combat.alive=true;inkbloom.ctx.combat.grace=10000;
 const r=groundingQA.step(120);groundingQA.camera('crowd');inkbloom.ctx.renderer.render();return r;
}));
console.log(await page.screenshot({path:'C:/Users/Administrator/Desktop/inkbloom/artifacts/contact-grounding-20261129/crowd-final.png'}));
