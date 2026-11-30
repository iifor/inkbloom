const task=await taskSpace(18);
for(const label of ['p1','p2']){
 const p=task.page(label);await p.waitForFunction(()=>!!window.inkbloom?.ctx.net,undefined,{timeout:45000});
 console.log(label,await p.evaluate(()=>{const a=window.inkbloom;a.game.loop.stop();return {me:a.ctx.net.me,systems:a.game.loop.systems.map(s=>s.id),p:a.ctx.player.position.toArray(),net:a.ctx.net.remote.list()};}));
}
