"""
重新配对西语 / 英语段落（2026-12）：
原来按垂直位置配对，有些 PDF 右栏英文逐渐往下错位，导致英文和西语对不上（如第 4 集）。
parse_method.json 记录每集用哪种解析：seq = 按顺序配段落，sent = 逐句对齐后按西语段落收回英文；没列出的保持原解析。
PATCH 是解析后仍需手工修正的个别段落英文。
  python3 fix_pairing.py <transcription 文件夹>
"""
import json, glob, os, sys
from parse_pdf import parse_seq, parse_sent

HERE = os.path.dirname(os.path.abspath(__file__))
TR = os.path.join(HERE, "..", "web_shared", "transcripts.json")
PATCH = {
    34: {55: "Well, with artificial intelligence, anything is possible. Maybe I'll leave...", 56: "Could you do a duet with Beyonce?"},
    132: {50: "Sweet things don’t attract you as much,", 51: "No.", 52: "You like a good pastry.", 53: "A Cornish pastry.", 54: "A Cornish pastry."},
}

def main(src):
    method = json.load(open(os.path.join(HERE, "parse_method.json")))
    data = json.load(open(TR, encoding="utf-8"))
    for e in data["episodes"]:
        m = method.get(str(e["n"]))
        if not m: continue
        f = glob.glob(os.path.join(src, f"E{e['n']:03d}*.pdf"))[0]
        ps = (parse_sent if m == "sent" else parse_seq)(f)
        paras = []
        for p in ps:
            d = {"es": p["es"]}
            if p["en"]: d["en"] = p["en"]
            if p["speaker"]: d["s"] = p["speaker"]
            paras.append(d)
        for i, en in PATCH.get(e["n"], {}).items():
            paras[i]["en"] = en
        e["paras"] = paras
        print(e["n"], m, len(paras))
    json.dump(data, open(TR, "w", encoding="utf-8"), ensure_ascii=False, separators=(",", ":"))

if __name__ == "__main__":
    main(sys.argv[1])
