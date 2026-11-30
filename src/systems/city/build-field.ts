import { color } from '@/content/palette';
import type { GeometryBuilder } from '@/engine/render/geometry-builder';
import { Rng } from '@/world/math/rng';
import type { VillageField } from '@/world/city/fields';

export function buildField(g: GeometryBuilder, field: VillageField, ground: (x:number,z:number)=>number) {
  const rng=new Rng(field.seed);
  const up={x:0,y:1,z:0};
  const phaseOffset=rng.range(0,Math.PI*2), sections=2*field.length;
  const point=(u:number,v:number,lift:number)=>{
    const x=field.x+u+0.52*Math.sin(v*0.36+phaseOffset)+0.17*Math.sin(v*0.93+u*0.27);
    const z=field.z+v+0.65*Math.sin(u*0.63+phaseOffset)+v/field.length*Math.cos(u*0.87);
    return {x,y:ground(x,z)+lift,z};
  };
  for(let row=0;row<field.rows;row++){
    const u=(row-(field.rows-1)/2)*1.2;
    // Continuous rounded shoulders on each ridge, tapering into the headland.
    for(let j=0;j<sections;j++) {
      const section=(k:number)=>{
        const v=k/2-field.length/2, taper=Math.min(1,k/2,(sections-k)/2);
        return [-0.6,-0.35,0,0.35,0.6].map((w,i)=>{
          const s=u+w;
          // Use the same edge displacement on both sides of a shared seam.
          return point(s,v,0.045+[0,0.10,0.15,0.10,0][i]!*taper);
        });
      };
      const a=section(j),b=section(j+1);
      for(let i=0;i<4;i++) {
        const normal={x:[-0.36,-0.15,0.15,0.36][i]!,y:1,z:0};
        g.quad(a[i]!,b[i]!,b[i+1]!,a[i+1]!,normal,color('brown'),-3);
        const left=row===0 && i===0,right=row===field.rows-1 && i===3,last=j===sections-1;
        if(left || right || j===0 || last)
          g.pathEdge([left || j===0?1:0,left || last?1:0,right || last?1:0,right || j===0?1:0]);
      }
    }
    for(let v=-field.length/2+rng.range(0.5,1.1);v<field.length/2-0.5;v+=rng.range(0.66,0.82)){
      const center=point(u+rng.range(-0.09,0.09),v,0.16);
      const phase=rng.range(0,Math.PI*2), size=rng.range(0.78,1.18);
      for(let leaf=0;leaf<7;leaf++){
        const a=phase+leaf*2.4, tall=leaf>3;
        const p=(r:number,w:number,h:number)=>({
          x:center.x+size*(Math.cos(a)*r-Math.sin(a)*w),
          z:center.z+size*(Math.sin(a)*r+Math.cos(a)*w),y:center.y+size*h
        });
        const left=p(0.13,-0.08,0.17),right=p(0.13,0.08,0.17),mid=p(0.15,0,0.22);
        const tip=p(tall?0.21:0.32,0,tall?0.38:0.18),root=p(0,0,0);
        g.quad(root,right,tip,mid,up,color(tall?'leaf':'forest'));
        g.quad(root,mid,tip,left,up,color(tall?'green':'leaf'));
      }
    }
  }
}
