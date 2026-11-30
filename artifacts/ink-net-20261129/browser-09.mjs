const task=await taskSpace(18);
for(const label of ['p1','p2']){
 const p=task.page(label);await p.evaluate(()=>window.netQA.stop());await p.reload();
 await p.waitForFunction(()=>!!window.inkbloom?.ctx.net,undefined,{timeout:45000});
 await p.evaluate(()=>window.inkbloom.game.loop.stop());
 console.log(label,await p.evaluate(()=>({me:window.inkbloom.ctx.net.me,infected:window.inkbloom.ctx.combat.infected})));
}
