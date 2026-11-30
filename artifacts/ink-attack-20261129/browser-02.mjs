const task = await taskSpace(10), page = task.page('p1');
await page.waitForSelector('loc=role:button[name*="开始："]', { state: 'visible', timeout: 30000 });
await page.click('loc=role:button[name*="开始："]');
console.log(await page.evaluate(() => ({ city: window.inkbloom.enterNearestCity() })));
await page.waitForFunction(() => window.inkbloom.game.scenes.active.residents.actors.size >= 4, undefined, { timeout: 30000 });
console.log(await page.evaluate(() => {
  const a = window.inkbloom; a.game.loop.stop();
  return { systems: a.game.loop.systems.map(s => s.id), position: a.ctx.player.position.toArray() };
}));
