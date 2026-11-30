const key=process.env.AZURE_SPEECH_KEY,region=process.env.AZURE_SPEECH_REGION;
if(!key||!region)throw new Error('Azure Speech configuration missing');
const response=await fetch(`https://${region}.tts.speech.microsoft.com/cognitiveservices/voices/list`,{
  headers:{'Ocp-Apim-Subscription-Key':key},signal:AbortSignal.timeout(30000)});
if(!response.ok)throw new Error(`Azure voice catalogue HTTP ${response.status}`);
const voices=await response.json();
console.log(voices.filter(v=>['zh-CN-XiaoxiaoNeural','zh-CN-YunxiNeural','zh-CN-XiaoyiNeural','zh-CN-YunjianNeural'].includes(v.ShortName)).map(v=>({name:v.ShortName,styles:v.StyleList})));
