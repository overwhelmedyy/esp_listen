"""
把 Spanish for False Beginners 的双语 PDF 解析成结构化文本。

PDF 的排版：每页左栏西语、右栏英语，同一段的西语和英语顶端对齐。
输出：段落列表，每段 {speaker, es, en, sentences:[西语句子...]}

用法（单独测试）：python parse_pdf.py "某集.pdf"
"""
import re
import sys
import statistics
import pdfplumber

ZWSP = "​"
HEADER_RE = re.compile(r"^(Español|English|Flashcards|Spanish|Inglés)$", re.I)
SPEAKER_RE = re.compile(r"^(C|I|César|Cesar|El Inglés|Inglés|The Englishman|Englishman)\s*:\s*", re.I)
# 西语句子切分：句末标点后 + 空格 + 下一句开头（大写/¿/¡/引号）
SENT_SPLIT_RE = re.compile(r"(?<=[.!?…])[\"”»)]?\s+(?=[¿¡«\"“(]?[A-ZÁÉÍÓÚÑÜ0-9])")


def _clean(s):
    s = s.replace(ZWSP, " ").replace(" ", " ")
    return re.sub(r"\s+", " ", s).strip()


def _page_columns(page):
    """返回 (左栏行, 右栏行, 分段标记的 y 坐标)，每行 = (top, bottom, text)"""
    words = page.extract_words(keep_blank_chars=False, use_text_flow=False, x_tolerance=1.5)
    mid = (page.bbox[0] + page.bbox[2]) / 2
    cols = ([], [])
    seps = []
    for w in words:
        if not _clean(w["text"]):
            if ZWSP in w["text"]:
                seps.append(w["top"])   # 只有零宽空格的行 = 段落分隔
            continue
        cols[0 if w["x0"] < mid - 2 else 1].append(w)
    out = []
    for ws in cols:
        ws.sort(key=lambda w: (round(w["top"]), w["x0"]))
        lines = []
        for w in ws:
            if lines and abs(w["top"] - lines[-1]["top"]) <= 3:
                lines[-1]["words"].append(w)
                lines[-1]["bottom"] = max(lines[-1]["bottom"], w["bottom"])
            else:
                lines.append({"top": w["top"], "bottom": w["bottom"], "words": [w]})
        res = []
        for ln in lines:
            ln["words"].sort(key=lambda w: w["x0"])
            t = _clean(" ".join(w["text"] for w in ln["words"]))
            if t:
                res.append((ln["top"], ln["bottom"], t))
        out.append(res)
    return out[0], out[1], seps


def _paragraphs(lines, seps=()):
    """按行间距（和零宽空格分隔行）把一栏的行合并成段落，返回 [(top, bottom, text)]"""
    if not lines:
        return []
    gaps = [b[0] - a[0] for a, b in zip(lines, lines[1:]) if 0 < b[0] - a[0] < 40]
    step = statistics.median(gaps) if gaps else 14
    paras, cur = [], [lines[0]]
    for prev, ln in zip(lines, lines[1:]):
        sep_between = any(prev[0] + 2 < y < ln[0] - 2 for y in seps)
        if ln[0] - prev[0] > step * 1.45 or sep_between:
            paras.append(cur)
            cur = [ln]
        else:
            cur.append(ln)
    paras.append(cur)
    return [(p[0][0], p[-1][1], _clean(" ".join(l[2] for l in p))) for p in paras]


def _pair(es_paras, en_paras):
    """按垂直位置把英语段落配给西语段落。"""
    rows = [{"top": t, "bottom": b, "es": s, "en": []} for t, b, s in es_paras]
    orphans = []
    for t, b, s in en_paras:
        best, best_score = None, None
        for r in rows:
            overlap = min(b, r["bottom"]) - max(t, r["top"])
            score = overlap if overlap > 0 else -abs(t - r["top"])
            if best_score is None or score > best_score:
                best, best_score = r, score
        if best is not None and best_score > -25:
            best["en"].append((t, s))
        else:
            orphans.append((t, b, s))
    for r in rows:
        r["en"] = " ".join(s for _, s in sorted(r["en"]))
    # 只有英语没有西语的段落（少见）：作为空西语段保留，便于后面合并
    for t, b, s in orphans:
        rows.append({"top": t, "bottom": b, "es": "", "en": s})
    rows.sort(key=lambda r: r["top"])
    return rows


def split_sentences(text):
    parts = [p.strip() for p in SENT_SPLIT_RE.split(text) if p.strip()]
    # 太短的碎片（如 "Sí." 以外的单个符号）并到前一句
    out = []
    for p in parts:
        if out and len(re.sub(r"\W", "", p)) == 0:
            out[-1] += " " + p
        else:
            out.append(p)
    return out


def is_exercise_only(pdf_path):
    with pdfplumber.open(pdf_path) as pdf:
        first = (pdf.pages[0].extract_text() or "")[:300]
        return len(pdf.pages) <= 2 and "Ejercicio" in first


def parse(pdf_path):
    rows = []
    with pdfplumber.open(pdf_path) as pdf:
        for page in pdf.pages:
            left, right, seps = _page_columns(page)
            left = [l for l in left if not HEADER_RE.match(l[2])]
            right = [l for l in right if not HEADER_RE.match(l[2])]
            page_rows = _pair(_paragraphs(left, seps), _paragraphs(right, seps))
            if page.page_number == 1:
                # 第一页顶部横跨两栏的大标题会被切进左栏且没有英文 → 丢掉
                while page_rows and not page_rows[0]["en"] and any(r["en"] for r in page_rows):
                    page_rows.pop(0)
            rows += page_rows

    paras = []
    for r in rows:
        es, en = r["es"], r["en"]
        if not es and not en:
            continue
        if not es and paras:          # 孤立英语段 → 并入上一段
            paras[-1]["en"] = (paras[-1]["en"] + " " + en).strip()
            continue
        # 去掉段尾的 "Flashcards" 标记（标题行常带）
        es = re.sub(r"\s*Flashcards\s*$", "", es).strip()
        en = re.sub(r"\s*Flashcards\s*$", "", en).strip()
        speaker = None
        m = SPEAKER_RE.match(es)
        if m:
            speaker = m.group(1)
            es = es[m.end():]
            en = SPEAKER_RE.sub("", en, count=1)
        if not es:
            continue
        paras.append({"speaker": _norm_speaker(speaker), "es": es, "en": en})

    for p in paras:
        p["sentences"] = split_sentences(p["es"])
    return paras


def _norm_speaker(s):
    if not s:
        return None
    s = s.lower()
    if s in ("c", "césar", "cesar"):
        return "César"
    return "El Inglés"


if __name__ == "__main__":
    ps = parse(sys.argv[1])
    for i, p in enumerate(ps[:12]):
        print(f"[{i}] {p['speaker'] or ''} ES: {p['es'][:110]}")
        print(f"     EN: {p['en'][:110]}")
        print(f"     句子数: {len(p['sentences'])}")
    print("段落:", len(ps), " 句子:", sum(len(p["sentences"]) for p in ps),
          " 缺英文的段:", sum(1 for p in ps if not p["en"]))


# ---------------------------------------------------------------------------
# 按顺序配对（2026-12）：有些 PDF 右栏英文会越来越往下错位，按垂直位置配对会配错。
# 这里把两栏各自的段落串成一整列（跨页断开的段先接上），再用动态规划按顺序配对：
# 说话人标记（C:/I:）一致、长度比例接近的段配在一起，允许 1-2 / 2-1 合并。
TERMINAL_RE = re.compile(r"[.!?…\"”»)\]:;]\s*$")
MARK_RE = re.compile(r"^(C|I|César|Cesar|El Inglés|Inglés|The Englishman|Englishman)\s*:\s*", re.I)
TRAIL_MARK_RE = re.compile(r"\s+(C|I)\s*:\s*$")


def _column_stream(pdf, side):
    out = []
    for page in pdf.pages:
        left, right, seps = _page_columns(page)
        lines = [l for l in (left if side == 0 else right) if not HEADER_RE.match(l[2])]
        paras = [p[2] for p in _paragraphs(lines, seps)]
        if out and paras and not TERMINAL_RE.search(out[-1]) and not MARK_RE.match(paras[0]):
            out[-1] = out[-1] + " " + paras.pop(0)          # 跨页断开的段落接回去
        out += paras
    # 栏头（Español / English）有时和正文连在一起；标题和第一句之间夹着 “Flashcards”
    cleaned = []
    for p in out:
        p = re.sub(r"^(?:Español|English|Spanish|Inglés)\s+(?=[A-ZÁÉÍÓÚÑ¿¡])", "", p) if re.match(r"^(?:Español|English|Spanish|Inglés)\s", p) and not re.match(r"^Inglés[,.]", p) else p
        if HEADER_RE.match(p.strip()): continue
        m = re.match(r"^((?:Episodio|Episode|E)\s*\d+.*?)\s+Flashcards\s+(\S.*)$", p)
        if m: cleaned += [m.group(1), m.group(2)]; continue
        cleaned.append(p)
    out = cleaned
    # 行尾孤立的说话人标记（“¿Cuántos años tenías? I:”）挪到下一段开头
    fixed = []
    for i, p in enumerate(out):
        m = TRAIL_MARK_RE.search(p)
        if m and i + 1 < len(out) and not MARK_RE.match(out[i + 1]):
            out[i + 1] = m.group(1) + ": " + out[i + 1]
            p = p[:m.start()]
        p = re.sub(r"\s*Flashcards\s*$", "", p).strip()
        if p: fixed.append(p)
    return fixed


def _mark(p):
    m = MARK_RE.match(p)
    return _norm_speaker(m.group(1)) if m else None


def _anchors(p):
    """段落里的“锚点”：数字和句中大写的词（专有名词、英文原词），两种语言里通常原样出现"""
    toks = re.findall(r"[A-Za-zÁÉÍÓÚÑáéíóúñ0-9']+", p)
    out = set()
    for i, t in enumerate(toks):
        if t.isdigit() and len(t) >= 2: out.add(t)
        elif t[0].isupper() and len(t) >= 3 and i > 0 and not re.search(r"[.!?¿¡:]\s*$", p[:p.find(t)] or "."):
            out.add(t.lower())
    return out - {"césar", "cesar", "inglés", "englishman", "spanish", "language", "coach"}

def _align(es, en):
    import math
    L = lambda ps: sum(len(p) for p in ps)
    mu = math.log((L(en) + 1) / (L(es) + 1))
    INF = float("inf")
    n, m = len(es), len(en)
    cost = [[INF] * (m + 1) for _ in range(n + 1)]
    back = [[None] * (m + 1) for _ in range(n + 1)]
    cost[0][0] = 0
    moves = [(1, 1, 0), (1, 0, 4), (0, 1, 4), (2, 2, 2.5)] + [(k, 1, 1.1 * (k - 1)) for k in range(2, 6)] + [(1, k, 1.1 * (k - 1)) for k in range(2, 6)]
    A_es = [_anchors(p) for p in es]; A_en = [_anchors(p) for p in en]
    for i in range(n + 1):
        for j in range(m + 1):
            c0 = cost[i][j]
            if c0 == INF: continue
            for di, dj, pen in moves:
                a, b = i + di, j + dj
                if a > n or b > m: continue
                se, sn = es[i:a], en[j:b]
                c = pen
                if se and sn:
                    r = math.log((L(sn) + 15) / (L(se) + 15))
                    c += abs(r - mu) * 4
                    me, mn = _mark(se[0]), _mark(sn[0])
                    if me and mn: c += -0.8 if me == mn else 3
                    elif me or mn: c += 0.6
                    # 合并进来的段如果自己带说话人标记，说明是另一个人说的，不该合
                    c += 2.5 * sum(1 for p in se[1:] + sn[1:] if _mark(p))
                    # 两边都出现的专有名词、数字、英文原词（Taylor Swift、2022、“If I were a boy”）是很强的配对线索
                    ae = set().union(*A_es[i:a]); an = set().union(*A_en[j:b])
                    if ae and an:
                        k = len(ae & an)
                        c += -1.2 * min(k, 3) if k else 0.8
                if c0 + c < cost[a][b]:
                    cost[a][b] = c0 + c; back[a][b] = (i, j)
    pairs, i, j = [], n, m
    while (i, j) != (0, 0):
        pi, pj = back[i][j]
        pairs.append((" ".join(es[pi:i]), " ".join(en[pj:j])))
        i, j = pi, pj
    return pairs[::-1]


def parse_seq(pdf_path):
    with pdfplumber.open(pdf_path) as pdf:
        es, en = _column_stream(pdf, 0), _column_stream(pdf, 1)
    paras = []
    for e, n in _align(es, en):
        speaker = None
        m = MARK_RE.match(e)
        if m:
            speaker = m.group(1); e = e[m.end():]
        n = MARK_RE.sub("", n, count=1)
        if not e:
            if paras and n: paras[-1]["en"] = (paras[-1]["en"] + " " + n).strip()
            continue
        paras.append({"speaker": _norm_speaker(speaker), "es": _clean(e), "en": _clean(n)})
    for p in paras:
        p["sentences"] = split_sentences(p["es"])
    return paras


# 段落配不齐的少数 PDF（两栏的分段方式完全不同）：改成逐句对齐，再按西语段落把英文句子收回来
EN_SPLIT_RE = re.compile(r"(?<=[.!?…])[\"”»)]?\s+(?=[\"“(]?[A-Z0-9])")

def parse_sent(pdf_path):
    import math
    with pdfplumber.open(pdf_path) as pdf:
        es_paras, en_paras = _column_stream(pdf, 0), _column_stream(pdf, 1)
    es, owner = [], []
    for pi, p in enumerate(es_paras):
        for s in split_sentences(p): es.append(s); owner.append(pi)
    en = [s for p in en_paras for s in (x.strip() for x in EN_SPLIT_RE.split(p)) if s]
    A_es = [_anchors(s) for s in es]; A_en = [_anchors(s) for s in en]
    mu = math.log((sum(map(len, en)) + 1) / (sum(map(len, es)) + 1))
    INF = float("inf"); n, m = len(es), len(en)
    cost = [[INF] * (m + 1) for _ in range(n + 1)]; back = [[None] * (m + 1) for _ in range(n + 1)]
    cost[0][0] = 0
    moves = [(1, 1, 0), (1, 2, 1.0), (2, 1, 1.0), (1, 0, 3), (0, 1, 3), (2, 2, 2.0), (1, 3, 2.2), (3, 1, 2.2)]
    for i in range(n + 1):
        lo = max(0, int(i * m / max(1, n)) - 60); hi = min(m, int(i * m / max(1, n)) + 60)   # 只在对角线附近搜索
        for j in range(lo, hi + 1):
            c0 = cost[i][j]
            if c0 == INF: continue
            for di, dj, pen in moves:
                a, b = i + di, j + dj
                if a > n or b > m: continue
                c = pen
                if di and dj:
                    le, ln = sum(map(len, es[i:a])), sum(map(len, en[j:b]))
                    c += abs(math.log((ln + 10) / (le + 10)) - mu) * 4
                    ae = set().union(*A_es[i:a]); an = set().union(*A_en[j:b])
                    if ae and an: c += -1.0 * min(len(ae & an), 3) if ae & an else 0.6
                    if a - i == 2 and owner[i] != owner[i + 1]: c += 1.5        # 不跨西语段落合并
                if c0 + c < cost[a][b]: cost[a][b] = c0 + c; back[a][b] = (i, j)
    i, j = n, m; links = []
    while (i, j) != (0, 0):
        pi, pj = back[i][j]; links.append((pi, i, pj, j)); i, j = pi, pj
    en_for = [[] for _ in es_paras]
    for pi, i, pj, j in reversed(links):
        if pj == j: continue
        tgt = owner[pi] if pi < i else (owner[pi - 1] if pi > 0 else 0)
        en_for[tgt] += en[pj:j]
    paras = []
    for p, ens in zip(es_paras, en_for):
        speaker = None; m_ = MARK_RE.match(p)
        if m_: speaker = m_.group(1); p = p[m_.end():]
        e = _clean(" ".join(ens)); e = MARK_RE.sub("", e, count=1)
        if not p.strip():
            if paras and e: paras[-1]["en"] = (paras[-1]["en"] + " " + e).strip()
            continue
        paras.append({"speaker": _norm_speaker(speaker), "es": _clean(p), "en": e})
    for p in paras: p["sentences"] = split_sentences(p["es"])
    return paras
