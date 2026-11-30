import {readFile} from 'node:fs/promises';
for(const key of ['quaternius/rpg/Ranger','quaternius/rpg/Warrior','quaternius/rpg/Cleric','quaternius/animated/DoctorFemaleYoung','quaternius/animated/KnightMale','kaykit/knight']){
 const b=await readFile('public/models/'+key+'.glb'),j=JSON.parse(b.subarray(20,20+b.readUInt32LE(12)).toString());
 console.log(JSON.stringify({key,meshes:j.nodes.filter(n=>n.mesh!==undefined).map(n=>n.name),hands:j.nodes.filter(n=>/hand|wrist/i.test(n.name)).map(n=>({name:n.name,translation:n.translation,rotation:n.rotation})),animations:j.animations?.map(a=>a.name)}));
}
