const task=await takeOverTaskSpace(1);
const page=(await task.pages())[0]??await task.adopt(task.userPage());
console.log({space:task.spaceId,page:page.label});
console.log(await page.evaluate(()=>({world:window.inkbloom?.ctx.state.id,info:window.inkbloom?.info(),shot:window.promoShot?{name:promoShot.shot,done:promoShot.done,frames:promoShot.frames}:null,blob:window.promoRecordedBlob?.size})));
console.log(await page.snapshot());
