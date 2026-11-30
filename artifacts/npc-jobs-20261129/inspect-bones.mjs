import {readFile} from 'node:fs/promises';
for(const key of ['quaternius/rpg/Ranger','quaternius/rpg/Warrior','quaternius/animated/DoctorFemaleYoung']){
 const b=await readFile('public/models/'+key+'.glb'),j=JSON.parse(b.subarray(20,20+b.readUInt32LE(12)).toString());
 console.log({key,nodes:j.nodes.filter(n=>n.mesh===undefined).map(n=>n.name)});
}
