const task=await taskSpace(4),page=task.page('p1');
console.log(await page.evaluate(async()=>{const q=window.alarmQA;const {VillageAlarms}=await import('/src/systems/combat/village-alarm.ts?qa=detour');Object.setPrototypeOf(q.b.alarms,VillageAlarms.prototype);window.inkbloom.game.loop.start();return q.stats().runners;}));
await page.waitForFunction(()=>window.alarmQA.events.length>1,undefined,{timeout:45000});
const result=await page.evaluate(()=>{window.inkbloom.game.loop.stop();const q=window.alarmQA,s=q.stats();const c=q.ctx.renderer.camera,p=q.victim.position;const eye=c.position.clone().set(p.x,p.y+18,p.z+8);c.parent?.updateMatrixWorld(true);c.position.copy(c.parent?c.parent.worldToLocal(eye):eye);c.lookAt(p.x,p.y+1,p.z);q.ctx.renderer.render();return s;});
await (await import('node:fs/promises')).writeFile('C:/Users/Administrator/Desktop/inkbloom/artifacts/village-alarm-20261129/real-time-result.json',JSON.stringify(result,null,2));
console.log({...result,people:{total:result.people.length,visible:result.people.filter(p=>p.actor).length,help:result.people.filter(p=>p.role==='help').length}});
console.log(await page.screenshot({path:'C:/Users/Administrator/Desktop/inkbloom/artifacts/village-alarm-20261129/real-time-help.png'}));
