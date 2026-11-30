import fs from "node:fs/promises";
import {createRequire} from "node:module";
const require=createRequire(import.meta.url);
const sdk=require(require.resolve("microsoft-cognitiveservices-speech-sdk",{paths:["C:/Users/Administrator/Desktop/AI项目/CONSENSUS/packages/server","C:/Users/Administrator/Desktop/AI项目/CONSENSUS"]}));
const key=process.env.AZURE_SPEECH_KEY;
const region=process.env.AZURE_SPEECH_REGION;
if(!key || !/^[a-z0-9-]+$/.test(region||"")) throw new Error("Azure Speech configuration is missing.");
const cfg=JSON.parse(await fs.readFile(new URL("narration.json",import.meta.url),"utf8"));
const voice=cfg.voice;
const catalogResp=await fetch("https://"+region+".tts.speech.microsoft.com/cognitiveservices/voices/list",{headers:{"Ocp-Apim-Subscription-Key":key},signal:AbortSignal.timeout(30000)});
if(!catalogResp.ok) throw new Error("Azure voice catalogue failed: HTTP "+catalogResp.status);
const catalog=await catalogResp.json();
const found=catalog.find(v=>v.ShortName===voice);
if(!found) throw new Error("Requested voice is unavailable in this Azure region.");
const style=(found.StyleList||[]).includes("narration-relaxed")?"narration-relaxed":undefined;
const escape=s=>s.replaceAll("&","&amp;").replaceAll("<","&lt;").replaceAll(">","&gt;");
const paragraphs=cfg.paragraphs.map(p=>"<p>"+escape(p)+"</p>").join("");
const body='<prosody rate="+0%">'+paragraphs+"</prosody>";
const ssml='<speak version="1.0" xmlns="http://www.w3.org/2001/10/synthesis" xmlns:mstts="https://www.w3.org/2001/mstts" xml:lang="zh-CN"><voice name="'+voice+'">'+(style?'<mstts:express-as style="'+style+'" styledegree="1.0">'+body+"</mstts:express-as>":body)+"</voice></speak>";
const speechConfig=sdk.SpeechConfig.fromSubscription(key,region);
speechConfig.speechSynthesisVoiceName=voice;
speechConfig.speechSynthesisOutputFormat=sdk.SpeechSynthesisOutputFormat.Audio48Khz192KBitRateMonoMp3;
speechConfig.setProperty(sdk.PropertyId.SpeechServiceResponse_RequestWordBoundary,"true");
const synth=new sdk.SpeechSynthesizer(speechConfig,null);
const words=[];
synth.wordBoundary=(_,e)=>{
 if(e.boundaryType===sdk.SpeechSynthesisBoundaryType.Word || e.boundaryType===undefined || /\p{L}|\p{N}/u.test(e.text)){
  words.push({text:e.text,start:e.audioOffset/1e7,end:(e.audioOffset+(typeof e.duration==="number"?e.duration:0))/1e7,boundaryType:e.boundaryType});
 }
};
try{
const result=await new Promise((resolve,reject)=>{
 const timeout=setTimeout(()=>reject(new Error("Azure synthesis timed out")),120000);
 synth.speakSsmlAsync(ssml,r=>{clearTimeout(timeout);resolve(r)},e=>{clearTimeout(timeout);reject(new Error(String(e)))});
});
if(result.reason!==sdk.ResultReason.SynthesizingAudioCompleted) {
 const details=sdk.SpeechSynthesisCancellationDetails.fromResult(result);
 throw new Error("Azure synthesis failed: "+details.reason+" code "+details.ErrorCode);
}
await fs.writeFile(new URL("assets/narration-azure.mp3",import.meta.url),Buffer.from(result.audioData));
await fs.writeFile(new URL("word-boundaries.json",import.meta.url),JSON.stringify(words,null,2));
await fs.writeFile(new URL("azure-synthesis.json",import.meta.url),JSON.stringify({provider:"Microsoft Azure Speech",sdk:"1.53.0",voice,style:style||"neutral",rate:"+0%",audioDuration:result.audioDuration/1e7,wordBoundaries:words.length},null,2));
console.log(JSON.stringify({provider:"Azure Speech",voice,style,seconds:result.audioDuration/1e7,words:words.length}));
}finally{synth.close();}

