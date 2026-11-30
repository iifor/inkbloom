const task=await taskSpace(7),page=task.page('p1');
const result=await page.evaluate(()=>{const q=window.jobsQA;const result=q.step(25);return {...result,busy:q.units.map(u=>({job:u.fighter.jobKey,busy:u.fighter.busy})),frameSystems:window.inkbloom.game.loop.systems.map(s=>s.id).filter(id=>id==='npc-battles')};});
await (await import('node:fs/promises')).writeFile('C:/Users/Administrator/Desktop/inkbloom/artifacts/npc-jobs-20261129/live-complete.json',JSON.stringify(result,null,2));
console.log({seconds:result.seconds,monsters:result.monsters,events:result.events,shots:result.shots.length,busy:result.busy,frameSystems:result.frameSystems});
