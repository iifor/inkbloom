const task=await taskSpace(18);
for(const label of ['p1','p2']){const p=task.page(label);console.log(label,await p.evaluate(()=>({url:location.href,qa:!!window.netQA,me:window.inkbloom?.ctx.net?.me,netDown:window.inkbloom?.ctx.net?.down})));console.log(await p.snapshot());}
