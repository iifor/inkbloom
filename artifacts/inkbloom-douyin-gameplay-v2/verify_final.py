import json,pathlib,subprocess,numpy as np
root=pathlib.Path(__file__).resolve().parent
video=root/'inkbloom-douyin-gameplay-v2.mp4'
def run(args):return subprocess.run(args,check=True,capture_output=True)
probe=json.loads(run(['ffprobe','-v','error','-show_format','-show_streams','-of','json',str(video)]).stdout)
v=next(x for x in probe['streams'] if x['codec_type']=='video');a=next(x for x in probe['streams'] if x['codec_type']=='audio')
assert (v['width'],v['height'])==(1080,1920)
assert v['r_frame_rate']=='30/1'
assert abs(float(probe['format']['duration'])-75)<.1
decode=run(['ffmpeg','-v','error','-i',str(video),'-f','null','NUL']);assert not decode.stderr.strip(),decode.stderr
def samples(path):return np.frombuffer(run(['ffmpeg','-v','error','-i',str(path),'-vn','-ac','1','-ar','16000','-f','f32le','-']).stdout,dtype=np.float32)
source=samples(root/'assets/master-continuous.wav');final=samples(video);n=min(len(source),len(final));assert abs(len(source)-len(final))<2048
corr=[]
for start in range(16000,n-16000,16000):
 x=source[start:start+16000];y=final[start:start+16000]
 if np.sqrt(np.mean(x*x))>.001:corr.append(float(np.corrcoef(x,y)[0,1]))
assert min(corr)>.98,('Audio continuity mismatch',min(corr))
loud=run(['ffmpeg','-hide_banner','-i',str(video),'-vn','-af','loudnorm=I=-16:TP=-1.5:LRA=11:print_format=json','-f','null','NUL']).stderr.decode('utf8',errors='replace')
metrics=json.JSONDecoder().raw_decode(loud[loud.rfind('{'):])[0];assert float(metrics['input_tp'])<0
run(['ffmpeg','-hide_banner','-loglevel','error','-y','-i',str(video),'-vf',r'select=eq(n\,30)+eq(n\,240)+eq(n\,840)+eq(n\,1020)+eq(n\,2130),scale=270:480,tile=5x1','-frames:v','1',str(root/'final-review.jpg')])
summary={'duration':float(probe['format']['duration']),'dimensions':[v['width'],v['height']],'fps':v['r_frame_rate'],'codec':v['codec_name'],'audio_codec':a['codec_name'],'size_MiB':round(video.stat().st_size/1048576,2),'decode':'passed','audio_min_1s_correlation':round(min(corr),6),'audio_median_1s_correlation':round(float(np.median(corr)),6),'integrated_LUFS':float(metrics['input_i']),'true_peak_dBTP':float(metrics['input_tp']),'actual_gameplay_seconds':70,'voice':'Azure zh-CN-YunxiNeural continuous PCM source'}
(root/'final-validation.json').write_text(json.dumps(summary,indent=2),'utf8');(root/'final-probe.json').write_text(json.dumps(probe,indent=2),'utf8');(root/'final-audio-analysis.txt').write_text(loud,'utf8');print(json.dumps(summary,ensure_ascii=False))
