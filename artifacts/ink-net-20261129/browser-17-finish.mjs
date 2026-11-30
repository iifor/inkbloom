const task=await taskSpace(18);
for(const label of ['p1','p2'])await task.page(label).evaluate(()=>{window.netQA?.stop();window.inkbloom?.game.loop.stop();});
await task.finish({keep:[]});
