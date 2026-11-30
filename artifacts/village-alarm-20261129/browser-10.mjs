const task=await taskSpace(4),page=task.page('p1');
console.log(await page.evaluate(()=>{const q=window.alarmQA,a=window.inkbloom;a.game.loop.stop();const s=q.stats();return {running:a.game.loop.isRunning,seconds:s.seconds,events:s.events,runners:s.runners,hp:s.hp,roles:s.people.filter(p=>p.role).length,actors:q.r.actors.size,failed:q.r.failed.size,orders:[...q.b.alarms.orders].filter(([f,o])=>o.role==='report').map(([f,o])=>({p:f.position.toArray(),goal:o.goal,path:o.path?.slice(0,8),blocked:o.blocked,repath:o.repath})),audio:s.audio};}));
console.log(await page.snapshot());
console.log(await page.screenshot({path:'C:/Users/Administrator/Desktop/inkbloom/artifacts/village-alarm-20261129/real-time-status.png'}));
