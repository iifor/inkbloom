const task=await taskSpace(7),page=task.page('p1');
console.log(await page.evaluate(async()=>{const q=window.jobsQA;const {color}=await import('/src/content/palette.ts');const mesh=q.units[0].actor.root.parent.children[0];mesh.geometry.getAttribute('aColor').array.fill(color('charcoal'));mesh.geometry.getAttribute('aColor').needsUpdate=true;
 const [{ResidentFigure},{loadResident,residentMotions},{NpcFighter},THREE]=await Promise.all([import('/src/systems/figures/kaykit-villager.ts'),import('/src/systems/figures/resident-models.ts'),import('/src/systems/combat/npc-combat.ts'),import('/node_modules/.vite/deps/three.js')]);
 const key='animated/KnightMale',actor=new ResidentFigure(await loadResident(key),0,residentMotions(key),2200,()=>14),fighter=new NpcFighter(q.battles,q.ctx.scenes.active.physics,new THREE.Vector3(340,14,201),undefined,'guard');
 actor.root.position.copy(fighter.position);q.units[0].actor.root.parent.add(actor.root);q.units.push({key,actor,fighter});q.step(.5);
 const p=fighter.position,c=q.ctx.renderer.camera;c.position.set(p.x-3,p.y+1.8,p.z-4);c.lookAt(p.x,p.y+.8,p.z);c.updateMatrixWorld();window.inkbloom.game.loop.systems.find(s=>s.id==='combat-overlay').update(0);q.ctx.renderer.render();
 return {job:fighter.jobKey,props:actor.equipment?.map(p=>({name:p.name,parent:p.parent.name,visible:p.visible})),clip:actor.current.getClip().name};}));
console.log(await page.screenshot({path:'C:/Users/Administrator/Desktop/inkbloom/artifacts/npc-jobs-20261129/guard-equipment.png'}));
