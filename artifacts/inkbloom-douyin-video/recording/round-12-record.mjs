import fs from 'node:fs/promises';
import {captureShot} from './capture-shot.mjs';
const task=await taskSpace(1);const page=task.page('p1');
const dlWait=page.waitForEvent('download',{timeout:30000});
await page.evaluate(()=>{const a=document.createElement('a');a.href=URL.createObjectURL(promoRecordedBlob);a.download='hills.mp4';a.click();});
const dl=await dlWait;await dl.saveAs('C:/Users/Administrator/Desktop/inkbloom/artifacts/inkbloom-douyin-gameplay-v2/assets/hills.mp4');
console.log('Recovered completed hills recording');
await captureShot(page,'paint',11);
await captureShot(page,'street',17);
