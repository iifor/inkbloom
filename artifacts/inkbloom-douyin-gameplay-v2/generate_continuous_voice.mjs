import fs from 'node:fs/promises';
import {createRequire} from 'node:module';
const require=createRequire(import.meta.url);
const sdk=require(require.resolve('microsoft-cognitiveservices-speech-sdk',{paths:['C:/Users/Administrator/Desktop/AI项目/CONSENSUS/packages/server','C:/Users/Administrator/Desktop/AI项目/CONSENSUS']}));
const envText=await fs.readFile('C:/Users/Administrator/Desktop/AI项目/CONSENSUS/.env','utf8');
const settings=Object.fromEntries(envText.split(/\r?\n/).map(s=>s.match(/^\s*(AZURE_SPEECH_(?:KEY|REGION))\s*=\s*(.*?)\s*$/)).filter(Boolean).map(m=>[m[1],m[2].replace(/^['"]|['"]$/g,'')]));
if(!settings.AZURE_SPEECH_KEY||!settings.AZURE_SPEECH_REGION)throw new Error('Azure voice settings missing');
const cfg=JSON.parse(await fs.readFile(new URL('narration.json',import.meta.url),'utf8'));
const sc=sdk.SpeechConfig.fromSubscription(settings.AZURE_SPEECH_KEY,settings.AZURE_SPEECH_REGION);
sc.speechSynthesisVoiceName='zh-CN-YunxiNeural';
sc.speechSynthesisOutputFormat=sdk.SpeechSynthesisOutputFormat.Riff48Khz16BitMonoPcm;
sc.setProperty(sdk.PropertyId.SpeechServiceResponse_RequestWordBoundary,'true');
const synth=new sdk.SpeechSynthesizer(sc,null);const words=[];
synth.wordBoundary=(_,e)=>{if(e.boundaryType===sdk.SpeechSynthesisBoundaryType.Word||/\p{L}|\p{N}/u.test(e.text))words.push({text:e.text,start:e.audioOffset/1e7,end:(e.audioOffset+(typeof e.duration==='number'?e.duration:0))/1e7,boundaryType:e.boundaryType});};
try{
const result=await new Promise((resolve,reject)=>{const timer=setTimeout(()=>reject(new Error('Azure timed out')),120000);synth.speakTextAsync(cfg.paragraphs.join(''),r=>{clearTimeout(timer);resolve(r)},e=>{clearTimeout(timer);reject(new Error(String(e)))});});
if(result.reason!==sdk.ResultReason.SynthesizingAudioCompleted)throw new Error('Azure synthesis did not complete');
await fs.writeFile(new URL('assets/narration-continuous.wav',import.meta.url),Buffer.from(result.audioData));
await fs.writeFile(new URL('word-boundaries.json',import.meta.url),JSON.stringify(words,null,2));
const meta={provider:'Microsoft Azure Speech',sdk:'1.53.0',voice:sc.speechSynthesisVoiceName,style:'neutral continuous speech',format:'48kHz 16bit mono PCM',rate:'+0%',audioDuration:result.audioDuration/1e7,wordBoundaries:words.length};
await fs.writeFile(new URL('azure-synthesis.json',import.meta.url),JSON.stringify(meta,null,2));console.log(JSON.stringify(meta));
}finally{synth.close();}
