import json,re,subprocess
from pathlib import Path
ROOT=Path(__file__).resolve().parent
timing=json.loads((ROOT/'timing.json').read_text('utf8'));duration=timing['duration']
shots=[
 ('village-reveal','overview',5.0,7.3,0.3),
 ('river-pan','hills',12.3,8.0,0.3),
 ('riverside','river',20.3,10.35,1.0),
 ('painting','paint',30.65,7.0,0.3),
 ('village-detail','overview',37.65,8.0,7.5),
 ('village-stroll','street',45.65,12.1,4.6),
 ('countryside','hills',57.75,7.9,5.7),
 ('closing-village','overview',65.65,duration-65.65,8.4),
]
for _,name,_,length,offset in shots:
 p=ROOT/'assets'/f'{name}.mp4'
 if not p.exists():raise RuntimeError(f'Missing actual gameplay recording: {p.name}')
 probe=json.loads(subprocess.check_output(['ffprobe','-v','error','-show_format','-of','json',str(p)]))
 assert offset+length<=float(probe['format']['duration'])+.04,(name,offset,length)
world=ROOT/'compositions/world.html';s=world.read_text('utf8')
s=s.replace('</style>', '.gameplay-media{position:absolute;inset:0;width:1080px;height:1920px;object-fit:cover;z-index:1}.world-title{z-index:3}.source-label{position:absolute;left:120px;top:288px;color:#fff8e7;background:rgba(24,43,29,.86);padding:9px 14px;font-family:InkSans,sans-serif;font-size:28px;line-height:36px;border-radius:6px;z-index:4}</style>')
videos=''.join(f'<video id="{id}" class="clip gameplay-media" src="assets/{name}.mp4" data-start="{start:.4f}" data-duration="{length:.4f}" data-media-start="{offset:.4f}" data-track-index="1" muted playsinline></video>' for id,name,start,length,offset in shots)
s=s.replace('<div id="world-beat-0"',videos+'<div id="world-beat-0"',1)
s=s.replace('<div id="world-concept">AI 概念演绎</div>',f'<div id="source-concept" class="clip" data-start="0" data-duration="5" data-track-index="3" style="z-index:4"><div class="source-label">AI 概念图</div></div><div id="source-game" class="clip" data-start="5" data-duration="{duration-5:.4f}" data-track-index="3" style="z-index:4"><div class="source-label">游戏实机录制</div></div>')
s=re.sub(r'(<div id="world-beat-\d+"[^>]*data-track-index=")0("[^>]*>)',r'\g<1>2\2',s)
s=re.sub(r'(<div id="world-beat-\d+" class="clip")',r'\1 style="z-index:3"',s)
world.write_text(s,'utf8')
p=ROOT/'index.html';s=p.read_text('utf8')
s=re.sub(r'<audio id="voice".*?</audio>\s*<audio id="music".*?</audio>',f'<audio id="master-audio" class="clip" src="assets/master-continuous.wav" data-start="0" data-duration="{duration:.4f}" data-volume="1" data-track-index="2"></audio>',s,flags=re.S)
p.write_text(s,'utf8')
(ROOT/'edit-decisions.json').write_text(json.dumps({'duration':duration,'concept_seconds':5,'gameplay_seconds':duration-5,'shots':shots},ensure_ascii=False,indent=2),'utf8')
print(json.dumps({'duration':duration,'actual_gameplay_seconds':duration-5,'shots':len(shots)}))
