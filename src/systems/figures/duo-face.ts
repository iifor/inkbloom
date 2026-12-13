import { MathUtils, Mesh, type Object3D } from 'three';
import { characterWetness } from '@/engine/render/character-paint';
import { shared } from '@/engine/render/ink-material';

// Use the authored eyelid bones and expression targets on each copy of the rig.
export function duoFace(model: Object3D) {
  let target: Mesh | undefined;
  model.traverse(m => {
    if (m instanceof Mesh && m.geometry.hasAttribute('_inkweather') && m.morphTargetDictionary?.Joy !== undefined) target = m;
  });
  const face = target;
  if (!face) return;
  const weights = face.morphTargetInfluences!, names = face.morphTargetDictionary!;
  const lids = model.getObjectByName('Lids'), line = model.getObjectByName('Blink'), eyes = model.getObjectByName('Eyes');
  const open = lids?.position.clone(), closed = line?.position.clone();
  let wet = 0;
  let time = 0, next = 1.6 + (model.id % 13) * 0.1;
  return (dt: number, clip: string) => {
    time += dt;
    const swimming = clip === 'Swim' || clip === 'TreadWater';
    const soak = swimming ? 1 : shared.uCharacterRain.value;
    wet = MathUtils.damp(wet, soak, swimming ? 4.8 : soak > wet ? 0.65 : 0.19, dt);
    characterWetness.set(face, wet < 0.005 ? 0 : wet);
    const age = time - next;
    const blink = MathUtils.smoothstep(age, 0, .067) * (1 - MathUtils.smoothstep(age, .105, .207));
    if (age > .21) next = time + 2.3 + 1.7 * Math.abs(Math.sin(time * 3.1));
    if (eyes) eyes.scale.y = 1 - blink * .977;
    if (lids && line && open && closed) {
      lids.scale.y = 1 - .994 * blink;
      lids.position.lerpVectors(open, closed, .42 * MathUtils.smoothstep(blink, .82, 1));
      line.position.lerpVectors(closed, open, blink);
    }
    const mood = /Death|Defeat/.test(clip) ? 'Sleepy' : /Hit/.test(clip) ? 'Sad'
      : /Attack|Punch|Slash|Shoot|Run|Sprint|Flying|Swim/.test(clip) ? 'Focus'
      : /Victory/.test(clip) ? 'Joy' : /Jump/.test(clip) ? 'Surprise' : 'Smirk';
    for (const [key, i] of Object.entries(names))
      weights[i] = MathUtils.damp(weights[i]!, key === mood ? (key === 'Smirk' ? .23 : key === 'Surprise' ? .35 : .84) : 0, 9, dt);
  };
}
