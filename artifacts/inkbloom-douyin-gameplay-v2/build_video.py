import json, re, html, math, subprocess
from pathlib import Path

ROOT=Path(__file__).resolve().parent
cfg=json.loads((ROOT/"narration.json").read_text("utf-8"))
words=json.loads((ROOT/"word-boundaries.json").read_text("utf-8"))
def normalize(s):
    return "".join(c for c in s if c.isalnum())
plain=normalize("".join(cfg["paragraphs"]))
chars=[]
for w in words:
    letters=normalize(w["text"])
    if not letters: continue
    step=(w["end"]-w["start"])/len(letters)
    chars.extend({"text":c,"start":w["start"]+i*step,"end":w["start"]+(i+1)*step} for i,c in enumerate(letters))
spoken="".join(w["text"] for w in chars)
if spoken.lower()!=plain.lower():
    from difflib import SequenceMatcher
    raise RuntimeError("Narration/text mismatch: "+str([x for x in SequenceMatcher(None,plain.lower(),spoken.lower()).get_opcodes() if x[0]!="equal"]))
offset=0.28
azure_meta=json.loads((ROOT/"azure-synthesis.json").read_text("utf-8"))
duration=float(math.ceil(azure_meta["audioDuration"]+offset+2))
phrase_groups=json.loads((ROOT/"caption-phrases.json").read_text("utf-8"))
cursor=0
paras=[]
captions=[]
for pi,p in enumerate(cfg["paragraphs"]):
    plen=len(normalize(p))
    paras.append({"index":pi,"start":chars[cursor]["start"]+offset,"end":chars[cursor+plen-1]["end"]+offset})
    pieces=[normalize(x) for x in re.split(r"[，。；、？！——…]+",p) if normalize(x)]
    lines=[]
    for piece in pieces:
        if lines and len(lines[-1])<5 and len(lines[-1])+len(piece)<=12:
            lines[-1]+=piece
        else:
            while len(piece)>12:
                # Prefer a naturally spoken word boundary near the line limit.
                piececut=12
                for cut in range(12,7,-1):
                    if piece[cut:cut+1] in "的了着里上":
                        continue
                    piececut=cut
                    break
                lines.append(piece[:piececut]);piece=piece[piececut:]
            if piece: lines.append(piece)
    lines=phrase_groups[pi]
    assert normalize("".join(lines))==normalize(p), f"Phrase mismatch at paragraph {pi}"
    for line in lines:
        n=len(line)
        assert plain[cursor:cursor+n].lower()==line.lower()
        captions.append({"text":line,"start":chars[cursor]["start"]+offset,"speech_end":chars[cursor+n-1]["end"]+offset,"paragraph":pi})
        cursor+=n
assert cursor==len(chars)
for i,c in enumerate(captions):
    nxt=captions[i+1]["start"] if i+1<len(captions) else duration-0.7
    c["end"]=max(c["speech_end"],nxt-0.005)
    assert c["end"]>c["start"]
    if i+1<len(captions): assert c["end"]<=nxt, "Caption overlap"
(ROOT/"captions.json").write_text(json.dumps(captions,ensure_ascii=False,indent=2),"utf-8")
(ROOT/"timing.json").write_text(json.dumps({"duration":duration,"offset":offset,"paragraphs":paras},ensure_ascii=False,indent=2),"utf-8")
def stamp(t):
    ms=round(t*1000); h=ms//3600000;ms%=3600000;m=ms//60000;ms%=60000;s=ms//1000;ms%=1000
    return f"{h:02d}:{m:02d}:{s:02d},{ms:03d}"
(ROOT/"inkbloom-subtitles.srt").write_text("\n\n".join(f'{i+1}\n{stamp(c["start"])} --> {stamp(c["end"])}\n{c["text"]}' for i,c in enumerate(captions))+"\n","utf-8")
fontcss="""@font-face{font-family:InkSans;src:url('assets/fonts/caption-bold.ttc')}@font-face{font-family:InkKai;src:url('assets/fonts/title-kai.ttf')}"""
roothtml='''<!doctype html><html lang="zh-CN" data-resolution="portrait" data-composition-variables='[{"id":"worldImage","type":"string","label":"村庄参考图","default":"assets/village.png"},{"id":"accent","type":"color","label":"强调颜色","default":"#ffe49a"}]'><head><meta charset="UTF-8"><meta name="viewport" content="width=1080,height=1920"><script src="assets/gsap.min.js"></script><style>*{box-sizing:border-box;margin:0}html,body{width:1080px;height:1920px;overflow:hidden;background:#8ac0d2}#root{position:relative;width:1080px;height:1920px;overflow:hidden}.clip{position:absolute;inset:0}</style></head><body><div id="root" data-composition-id="main" data-width="1080" data-height="1920" data-fps="30" data-duration="72.5">
<div id="world-host" class="clip" data-composition-id="world" data-composition-src="compositions/world.html" data-start="0" data-duration="72.5" data-track-index="0" data-track-kind="graphics"></div>
<div id="captions-host" class="clip" data-composition-id="captions" data-composition-src="compositions/captions.html" data-start="0" data-duration="72.5" data-track-index="1" data-track-kind="captions" style="z-index:5"></div>
<audio id="voice" class="clip" src="assets/narration-normalized.wav" data-start="0.28" data-duration="70.1" data-volume="1" data-track-index="2"></audio>
<audio id="music" class="clip" src="assets/music.mp3" data-start="0" data-duration="72.5" data-media-start="2" data-volume="0.13" data-fade-in="1.5" data-fade-out="2.5" data-track-index="3"></audio>
</div><script>const tl=gsap.timeline({paused:true});window.__timelines["main"]=tl;</script></body></html>'''
(ROOT/"index.html").write_text(roothtml.replace("72.5",f"{duration:.3f}").replace('data-duration="70.1"',f'data-duration="{azure_meta["audioDuration"]:.3f}"'),"utf-8")
# One image, continuous camera; no fabricated motion inside the illustration.
# Width at full-height is 3411.56px, so x in [-2331,0] always covers the portrait.
poses=[
    (0,-1050,0,1.025),
    (paras[1]["start"],-1130,-12,1.04),
    (paras[2]["start"],-550,-22,1.055),
    (paras[3]["start"],-1320,-38,1.07),
    (paras[4]["start"],-1760,-20,1.045),
    (paras[5]["start"],-1280,-30,1.06),
    (paras[6]["start"],-1060,-16,1.025),
    (duration,-1110,0,1.0)
]
beats=[
    (0,paras[1]["start"]-0.25,"我用 AI","做了一个世界","吉卜力风格 · 休闲探索","intro"),
    (paras[1]["start"],paras[2]["start"]-0.15,"重彩","InkBloom","走进画里，留下颜色","brand"),
    (paras[2]["start"]+0.6,paras[3]["start"]-0.5,"沿着小路","慢慢探索","","scenery"),
    (paras[3]["start"]+0.4,paras[4]["start"]-0.5,"为这个世界","添上你的颜色","","paint"),
    (paras[4]["start"]+0.2,paras[5]["start"]-0.4,"借助 AI","让想象有了模样","","making"),
    (paras[6]["start"],duration,"给自己放个小假","来画里走走","重彩 InkBloom","closing")
]
worldstyle=fontcss+"""
#root{position:absolute;inset:0;overflow:hidden;color:#fff8e7}
#world-photo{position:absolute;left:0;top:0;width:3411.5622px;height:1920px;transform-origin:0 0}
#world-photo img{width:100%;height:100%;display:block}
.world-title{position:absolute;left:120px;top:320px;width:760px;z-index:2;color:#fff8e7;font-family:InkSans,sans-serif;text-shadow:0 3px 12px #203426,0 0 4px #203426;-webkit-text-stroke:2px #28422e;paint-order:stroke fill}
.world-title .over{font-size:66px;line-height:1.32;letter-spacing:2px}
.world-title .main{font-family:InkKai,serif;font-size:92px;line-height:1.36;letter-spacing:0;color:#fff8e7}
.world-title .sub{font-family:InkSans,sans-serif;font-size:34px;line-height:1.7;margin-top:12px;letter-spacing:2px}
.world-title.brand .over{font-family:InkKai,serif;font-size:150px;line-height:1.2;letter-spacing:12px}
.world-title.brand .main{font-family:InkSans,sans-serif;font-size:48px;letter-spacing:6px}
.world-title.intro .over{color:#ffe49a;font-size:80px}
.world-title.closing .over{font-size:54px}
.world-title.closing .main{font-size:104px}
.world-title.making .over{color:#ffe49a}
#world-concept{position:absolute;left:120px;top:786px;color:#fff8e7;background:rgba(31,49,35,.84);padding:9px 14px;font-family:InkSans,sans-serif;font-size:28px;line-height:36px;border-radius:6px;z-index:3}
"""
markup=['<template id="world"><style>'+worldstyle+'</style><div id="root" data-composition-id="world" data-width="1080" data-height="1920" data-duration="72.5"><div id="world-photo" data-layout-allow-overflow><img id="world-image" data-var-src="worldImage" src="assets/village.png" alt=""></div>']
for i,(a,b,over,main,sub,cls) in enumerate(beats):
    markup.append(f'<div id="world-beat-{i}" class="clip" data-start="{a:.4f}" data-duration="{b-a:.4f}" data-track-index="0" data-beat="{html.escape(main)}"><div id="world-title-{i}" class="world-title {cls}"><div class="over">{html.escape(over)}</div><div class="main">{html.escape(main)}</div>'+ (f'<div class="sub">{html.escape(sub)}</div>' if sub else '')+'</div></div>')
markup.append('<div id="world-concept">AI 概念演绎</div></div><script>const tl=gsap.timeline({paused:true});')
p=poses[0]
markup.append(f'tl.set("#world-photo",{{x:{p[1]},y:{p[2]},scale:{p[3]},transformOrigin:"0 0"}},0);')
for p0,p1 in zip(poses,poses[1:]):
    markup.append(f'tl.to("#world-photo",{{x:{p1[1]},y:{p1[2]},scale:{p1[3]},duration:{p1[0]-p0[0]:.5f},ease:"power1.inOut"}},{p0[0]:.5f});')
for i,(a,b,over,main,sub,cls) in enumerate(beats):
    if i:
        markup.append(f'tl.fromTo("#world-title-{i}",{{opacity:0,y:12}},{{opacity:1,y:0,duration:.32,ease:"power2.out",immediateRender:false}},{a:.4f});')
    if b<duration:
        markup.append(f'tl.to("#world-title-{i}",{{opacity:0,duration:.25,ease:"power1.in"}},{b-0.25:.4f});')
markup.append('window.__timelines["world"]=tl;</script></template>')
(ROOT/"compositions/world.html").write_text("".join(markup).replace("72.5",f"{duration:.3f}").replace("top:320px","top:360px").replace("top:786px","top:288px"),"utf-8")
capstyle=fontcss+"""
#root{position:absolute;inset:0;pointer-events:none}
.caption-slot{position:absolute;left:120px;top:1110px;width:660px;height:130px;display:flex;align-items:center;justify-content:center;text-align:center}
.caption-text{max-width:660px;font-family:InkSans,sans-serif;font-size:50px;line-height:1.5;font-weight:700;color:#fff8e7;letter-spacing:0;padding:8px 20px;background:rgba(27,43,31,.88);border-radius:10px;white-space:nowrap}
"""
capmarkup=['<template id="captions"><style>'+capstyle+'</style><div id="root" data-composition-id="captions" data-width="1080" data-height="1920" data-duration="72.5">']
for i,c in enumerate(captions):
    capmarkup.append(f'<div id="caption-{i:03}" class="clip" data-start="{c["start"]:.5f}" data-duration="{c["end"]-c["start"]:.5f}" data-track-index="0"><div class="caption-slot"><div id="caption-text-{i:03}" class="caption-text">{html.escape(c["text"])}</div></div></div>')
capmarkup.append('</div><script>const tl=gsap.timeline({paused:true});')
for i,c in enumerate(captions):
    capmarkup.append(f'tl.fromTo("#caption-text-{i:03}",{{opacity:0}},{{opacity:1,duration:.07,immediateRender:false}},{c["start"]:.5f});')
capmarkup.append('window.__timelines["captions"]=tl;</script></template>')
(ROOT/"compositions/captions.html").write_text("".join(capmarkup).replace("72.5",f"{duration:.3f}"),"utf-8")
story="# InkBloom Douyin film\n\nUser-selected image and approved full narration. Single continuous image with six title beats and synchronized captions.\n"
for i,(a,b,o,m,s,cls) in enumerate(beats):
    story+=f"\n## Frame {i+1}\nstatus: built\nsrc: compositions/world.html\nstart: {a:.3f}\nend: {b:.3f}\nMotion: continuous pan/zoom on the image wrapper, power1.inOut; caption phrase appearance follows the voice boundaries.\nText: {o} / {m} / {s}\n"
(ROOT/"STORYBOARD.md").write_text(story,"utf-8")
(ROOT/"assets/provenance.json").write_text(json.dumps({"image":{"source":"../promo-storyboard-20261128/06-closing-village.png","type":"AI generated concept image selected by user"},"music":{"source":"public/sounds/music/inkbloom-colour-fields.mp3","provenance":"Existing user-supplied project music; see public/sounds/CREDITS.md"},"voice":{"provider":"Microsoft Azure Speech SDK 1.53.0","voice":cfg["voice"],"rate":cfg["rate"],"script":"SCRIPT.txt","normalization":"FFmpeg loudnorm target -16 LUFS / -1.5 dBTP"}},ensure_ascii=False,indent=2),"utf-8")
print(json.dumps({"matched_characters":len(chars),"caption_groups":len(captions),"duration":duration,"paragraphs":paras,"max_caption_chars":max(map(lambda c:len(c["text"]),captions))},ensure_ascii=False))

