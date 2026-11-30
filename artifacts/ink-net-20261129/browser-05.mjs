const task=await taskSpace(18);
for(const label of ['p1','p2'])console.log(label,await task.page(label).evaluate(()=>({status:window.netQA.status(),awaiting:window.netQA.ctx.input.awaitingCanvas,down:window.netQA.ctx.net.down})));
console.log(await task.page('p1').snapshot());
