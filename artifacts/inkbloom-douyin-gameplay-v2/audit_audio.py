import subprocess,json,pathlib,numpy as np
root=pathlib.Path(__file__).resolve().parent
old=root.parent/'inkbloom-douyin-video'
def pcm(p):
 r=subprocess.run(['ffmpeg','-v','error','-i',str(p),'-vn','-ac','1','-ar','8000','-f','f32le','-'],capture_output=True,check=True)
 return np.frombuffer(r.stdout,dtype=np.float32)
source=pcm(old/'assets/narration-normalized.wav');encoded=pcm(old/'inkbloom-douyin.mp4')
rows=[]
for t in range(1,70):
 s=source[t*8000:(t+1)*8000]; e=encoded[int((t+.28)*8000):int((t+1+.28)*8000)]
 if np.sqrt(np.mean(s*s))<.008:continue
 corr=float(np.corrcoef(s[:len(e)],e)[0,1]);rows.append({'second':t,'correlation':round(corr,5)})
out={'method':'8kHz mono source/render waveform correlation, source offset +0.28 seconds','min_correlation':min(x['correlation'] for x in rows),'median_correlation':float(np.median([x['correlation'] for x in rows])),'low_correlation_windows':[x for x in rows if x['correlation']<.90]}
(root/'audio-original-comparison.json').write_text(json.dumps(out,indent=2),encoding='utf8');print(json.dumps(out))
