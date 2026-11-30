import asyncio, json
from pathlib import Path
import edge_tts

ROOT = Path(__file__).resolve().parent
async def main():
    cfg = json.loads((ROOT / "narration.json").read_text(encoding="utf-8"))
    out = ROOT / "assets"
    out.mkdir(exist_ok=True)
    boundaries = []
    text = "\n\n".join(cfg["paragraphs"])
    speech = edge_tts.Communicate(text, cfg["voice"], rate=cfg["rate"], boundary="WordBoundary", connect_timeout=30, receive_timeout=90)
    with (out / "narration.mp3").open("wb") as audio:
        async for part in speech.stream():
            if part["type"] == "audio":
                audio.write(part["data"])
            elif part["type"] in ("WordBoundary", "SentenceBoundary"):
                boundaries.append({"text":part["text"],"start":part["offset"]/10000000,"end":(part["offset"]+part["duration"])/10000000})
    (ROOT / "word-boundaries.json").write_text(json.dumps(boundaries,ensure_ascii=False,indent=2),encoding="utf-8")
    print(json.dumps({"bytes":(out/"narration.mp3").stat().st_size,"words":len(boundaries),"last_word_end":boundaries[-1]["end"] if boundaries else None},ensure_ascii=False))
asyncio.run(main())
