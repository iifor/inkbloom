import {captureShot} from './capture-shot.mjs';
const task=await taskSpace(1);const page=task.page('p1');
await captureShot(page,'hills',14);
await captureShot(page,'river',14);
