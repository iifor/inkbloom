const task=await taskSpace(4),page=task.page('p1');
await page.click('loc=role:button[name*="开始："]');
console.log(await page.evaluate(()=>{const a=window.inkbloom;a.teleport(276,206);return a.info();}));
await page.waitForFunction(()=>window.inkbloom.game.scenes.active.residents.fighters.size>=10,undefined,{timeout:30000});
console.log(await page.evaluate(async()=>{const {result}=await import('/artifacts/village-alarm-20261129/live-qa.ts');const q=window.alarmQA;const update=q.r.update.bind(q.r);q.r.update=(dt)=>{update(dt);if(q.events.length)q.monster.stunT=10;q.group.update(dt)};window.inkbloom.teleport(q.victim.position.x+7,q.victim.position.z+7,q.victim.position.y+1);window.inkbloom.look(Math.PI/4,-.15);window.inkbloom.fly(true);window.inkbloom.game.loop.start();return {...result,people:result.people.length};}));
await page.waitForFunction(()=>window.alarmQA.events.some(e=>e.stage==='altar'),undefined,{timeout:45000});
console.log(await page.evaluate(()=>{window.inkbloom.game.loop.stop();const q=window.alarmQA,r=q.stats();return {...r,people:{total:r.people.length,visible:r.people.filter(p=>p.actor).length,help:r.people.filter(p=>p.role==='help').length}};}));
console.log(await page.screenshot({path:'C:/Users/Administrator/Desktop/inkbloom/artifacts/village-alarm-20261129/real-time-help.png'}));
