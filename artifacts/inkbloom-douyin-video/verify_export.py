import json, pathlib, subprocess
root = pathlib.Path(__file__).resolve().parent
video = root / 'inkbloom-douyin.mp4'
probe = subprocess.run(['ffprobe','-v','error','-show_format','-show_streams','-of','json',str(video)],check=True,capture_output=True,text=True)
info=json.loads(probe.stdout)
(root/'final-probe.json').write_text(json.dumps(info,indent=2),encoding='utf-8')
v=next(s for s in info['streams'] if s['codec_type']=='video')
a=next(s for s in info['streams'] if s['codec_type']=='audio')
assert (v['width'],v['height'])==(1080,1920)
assert v['r_frame_rate']=='30/1'
assert abs(float(info['format']['duration'])-75)<0.15
assert a['sample_rate']=='48000'
decode=subprocess.run(['ffmpeg','-v','error','-i',str(video),'-f','null','NUL'],capture_output=True,text=True)
(root/'final-decode.txt').write_text(decode.stderr,encoding='utf-8')
assert decode.returncode==0 and not decode.stderr.strip(),decode.stderr
loudness=subprocess.run(['ffmpeg','-hide_banner','-i',str(video),'-vn','-af','loudnorm=I=-16:TP=-1.5:LRA=11:print_format=json','-f','null','NUL'],capture_output=True,text=True,check=True)
(root/'final-loudness.txt').write_text(loudness.stderr,encoding='utf-8')
metrics=json.JSONDecoder().raw_decode(loudness.stderr[loudness.stderr.rfind('{'):])[0]
assert float(metrics['input_tp'])<0,metrics
subprocess.run(['ffmpeg','-hide_banner','-loglevel','error','-y','-i',str(video),'-vf',r'select=eq(n\,30)+eq(n\,1050)+eq(n\,2220),scale=360:640,tile=3x1','-frames:v','1',str(root/'final-frames.jpg')],check=True)
summary={'duration':info['format']['duration'],'width':v['width'],'height':v['height'],'fps':v['r_frame_rate'],'video_codec':v['codec_name'],'audio_codec':a['codec_name'],'audio_channels':a['channels'],'file_size_mb':round(video.stat().st_size/1024/1024,2),'loudness_lufs':float(metrics['input_i']),'true_peak_dbtp':float(metrics['input_tp']),'decode':'passed'}
(root/'final-validation.json').write_text(json.dumps(summary,indent=2),encoding='utf-8')
print(json.dumps(summary,ensure_ascii=False))
