const task=await taskSpace(4),page=task.page('p1');
console.log(await page.evaluate(()=>{const q=window.alarmQA;return {player:q.ctx.player.position.toArray(),actors:q.r.actors.size,wanted:q.r.wanted.size,loading:q.r.loading.size,failed:q.r.failed.size,nearest:q.stats().people.sort((a,b)=>a.p[0]-b.p[0]).slice(0,3)};}));
console.log(await page.evaluate(()=>{const q=window.alarmQA;q.ctx.player.teleport(q.victim.position.clone().add({x:10,y:2,z:10}));const update=q.r.update.bind(q.r);q.r.update=(dt)=>{update(dt);q.monster.stunT=10;q.group.update(dt)};window.inkbloom.look(Math.PI/4,-.2);window.inkbloom.fly(true);window.inkbloom.game.loop.start();return q.stats().people.filter(p=>p.role==='help'&&p.moved>50).length;}));
await page.waitForFunction(()=>window.alarmQA.r.actors.size>=16,undefined,{timeout:20000});
console.log(await page.evaluate(()=>{window.inkbloom.game.loop.stop();const q=window.alarmQA;return {actors:q.r.actors.size,visibleHelpers:q.stats().people.filter(p=>p.actor&&p.role==='help').length,failed:q.r.failed.size};}));
console.log(await page.screenshot({path:'C:/Users/Administrator/Desktop/inkbloom/artifacts/village-alarm-20261129/alarm-help.png'}));
