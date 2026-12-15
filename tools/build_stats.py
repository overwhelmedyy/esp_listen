"""web/stats.json：每集每句的西语词数、词原形编号、常见时态，供"学习统计"使用。
格式：{ "<n>": { "w": [词数...], "l": "句1的原形(36进制,逗号分隔);句2...", "t": "句1时态字母;..." } }
时态字母：a 现在完成时  b 简单过去时  c 过去未完成时  d 虚拟式现在时  e 条件式"""
import json, os, glob, re
HERE = os.path.dirname(os.path.abspath(__file__))
WEB = os.path.join(HERE, '..', 'web')
LEX = json.load(open(os.path.join(WEB, 'lex.json'), encoding='utf-8'))
HABER = {i for i, x in enumerate(LEX) if x.get('w') == 'haber'}
TL = {'perf': 'a', 'pret': 'b', 'imp': 'c', 'subj': 'd', 'cond': 'e'}
b36 = lambda n: (b36(n // 36) if n >= 36 else '') + '0123456789abcdefghijklmnopqrstuvwxyz'[n % 36]
out = {}
for f in sorted(glob.glob(os.path.join(WEB, 'ann', '*.json')), key=lambda x: int(re.findall(r'\d+', os.path.basename(x))[0])):
    a = json.load(open(f, encoding='utf-8'))
    W, L, T = [], [], []
    for p in a['paras']:
        starts = sorted(set(p['s']))
        for k, s0 in enumerate(starts):
            s1 = starts[k + 1] if k + 1 < len(starts) else len(p['t'])
            wc, lem, tt = 0, [], ''
            for tok in p['t'][s0:s1]:
                info = tok[2] if len(tok) > 2 else None
                if not info: continue
                wc += 1
                if info.get('l') is not None and info['l'] not in lem: lem.append(info['l'])
                t = info.get('t')
                if t and not (t == 'perf' and info.get('l') in HABER): tt += TL[t]
            W.append(wc); L.append(','.join(b36(x) for x in lem)); T.append(tt)
    out[str(a['n'])] = {'w': W, 'l': ';'.join(L), 't': ';'.join(T)}
json.dump(out, open(os.path.join(WEB, 'stats.json'), 'w', encoding='utf-8'), ensure_ascii=False, separators=(',', ':'))
print(len(out), 'episodes', sum(len(v['w']) for v in out.values()), 'sentences', sum(sum(v['w']) for v in out.values()), 'words')
