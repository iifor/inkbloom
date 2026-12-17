import * as T from 'three';
import { Garden, type GardenPacket } from './garden';
import { Light } from './light';
import { Plan } from './routes';

export function generateGarden(variant: number, seed: number) {
  const fx = new Light(new T.Scene(), variant, new T.PerspectiveCamera());
  const boxes: GardenPacket['boxes'] = [];
  const garden = new Garden(fx, variant, seed, new Plan(variant, seed), new T.DataTexture(), {
    addBox: (...args) => boxes.push(args),
  });
  for (const _ of garden.build()) {
    /* one dedicated worker per request */
  }
  return garden.pack(boxes);
}
