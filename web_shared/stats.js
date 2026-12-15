/* =====================================================================
 * 学习统计（两个版本共用）
 *   收听片段 {n: 文件名, a: 起点ms, b: 终点ms, t: 开始时刻, ms: 实际用时, sp: 倍速}
 *   app 里由原生播放器记录（锁屏、后台也记），网页版由这里每秒采样。
 *   注释版另外用 stats.json（每句词数、词原形、时态）算听到的词、覆盖率、时态。
 * 页面需要提供 host：
 *   episodes() / byName(name) / align(n) / intro(n) / progress() / open(n, si) / lex() / study
 * =================================================================== */
(function () {
  'use strict';
  const KEY = 'stats';
  const LS = {
    get(d) { try { const v = localStorage.getItem(KEY); return v ? JSON.parse(v) : d; } catch { return d; } },
    set(v) { try { localStorage.setItem(KEY, JSON.stringify(v)); } catch {} },
  };
  const blank = () => ({ v: 1, since: Date.now(), days: {}, hours: Array(24).fill(0), eps: {}, heard: {}, lem: '', tense: {}, look: {}, rep: {} });
  let S = LS.get(null) || blank();
  let host = null, DATA = null, dataP = null, TOTAL_LEM = 0;
  const native = window.Android && typeof window.Android.drainListen === 'function';
  const esc = s => String(s).replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
  const dkey = t => { const d = new Date(t); return d.getFullYear() + '-' + String(d.getMonth() + 1).padStart(2, '0') + '-' + String(d.getDate()).padStart(2, '0'); };
  const day = k => S.days[k] || (S.days[k] = { ms: 0, w: 0, lk: 0, sp: {} });
  const ep = n => S.eps[n] || (S.eps[n] = { ms: 0, am: 0, w: 0, lk: 0, rp: 0 });
  const TL = { a: 'perf', b: 'pret', c: 'imp', d: 'subj', e: 'cond' };
  const TNAME = { perf: ['现在完成时', 'he comido'], pret: ['简单过去时', 'comí'], imp: ['过去未完成时', 'comía'], subj: ['虚拟式现在时', 'coma'], cond: ['条件式', 'comería'] };

  /* ---------- 网页版：自己采样 ---------- */
  const web = (() => {
    let seg = null, last = 0; const out = [];
    const close = () => { if (seg && seg.ms >= 1000 && seg.b > seg.a) out.push(seg); seg = null; };
    return {
      tick(s) {
        const now = Date.now();
        if (s && s.playing && s.name) {
          const dt = now - last, sp = s.speed || 1;
          if (seg && seg.n === s.name && last && dt > 0 && dt < 5000 && s.pos >= seg.b - 50 && s.pos - seg.b <= dt * sp * 1.5 + 800 && seg.sp === sp) {
            seg.b = Math.max(seg.b, s.pos); seg.ms += dt;
          } else { close(); seg = { n: s.name, a: s.pos, b: s.pos, t: now, ms: 0, sp }; }
          last = now;
        } else { close(); last = 0; }
      },
      drain() {
        if (seg && seg.ms >= 1000) { const o = seg; close(); seg = { n: o.n, a: o.b, b: o.b, t: Date.now(), ms: 0, sp: o.sp }; }
        return out.splice(0);
      },
    };
  })();

  /* ---------- stats.json（注释版） ---------- */
  function loadData() {
    if (!host.study) return Promise.resolve(null);
    if (!dataP) dataP = fetch('stats.json').then(r => r.ok ? r.json() : null).catch(() => null).then(d => {
      if (!d) return null;
      const all = new Set();
      for (const v of Object.values(d)) {
        v.L = v.l.split(';').map(x => x ? x.split(',').map(y => parseInt(y, 36)) : []);
        v.T = v.t.split(';');
        v.L.forEach(a => a.forEach(x => all.add(x)));
      }
      TOTAL_LEM = all.size; DATA = d; return d;
    });
    return dataP;
  }
  const lemGet = i => S.lem.charCodeAt(i) === 49;
  function lemSet(ids) {
    let max = 0; ids.forEach(i => { if (i > max) max = i; });
    let s = S.lem; if (s.length <= max) s += '0'.repeat(max + 1 - s.length);
    const a = s.split(''); ids.forEach(i => { a[i] = '1'; }); S.lem = a.join('');
  }

  /* ---------- 把收听片段计入统计 ---------- */
  function ingest(g) {
    const e = host.byName(g.n);
    const ms = Math.min(g.ms, 3 * 3600e3), am = Math.max(0, g.b - g.a);
    const dk = dkey(g.t), D = day(dk);
    D.ms += ms;
    const sp = String(+(+g.sp).toFixed(2)); D.sp[sp] = (D.sp[sp] || 0) + ms;
    // 跨整点的片段按时长分摊到各小时
    let t = g.t, left = ms;
    while (left > 0) { const h = new Date(t).getHours(); const next = new Date(t); next.setMinutes(60, 0, 0); const part = Math.min(left, next - t); S.hours[h] += part; left -= part; t += part; }
    if (!e) return;
    const E = ep(e.n);
    E.ms += ms; E.am += am; E.last = g.t; if (!E.first) E.first = g.t;
    const intro = host.intro(e.n) || 0;
    const main = am ? Math.max(0, g.b - Math.max(g.a, intro)) / am : 0;
    D.mm = (D.mm || 0) + ms * main; E.mm = (E.mm || 0) + ms * main;
    const prog = host.progress()[e.n];
    const dur = (prog && prog.dur) || estDur(e.n);
    if (!E.done && ((prog && prog.done) || (dur && E.am >= dur * 0.9))) E.done = g.t;
    if (!DATA || !DATA[e.n]) return;
    const al = host.align(e.n), d = DATA[e.n];
    let h = S.heard[e.n] || '';
    if (h.length < d.w.length) h += '0'.repeat(d.w.length - h.length);
    const ha = h.split(''), lem = [];
    let words = 0;
    for (let i = 0; i < al.length && i < d.w.length; i++) {
      const s0 = al[i];
      if (s0 == null || s0 < g.a - 300 || s0 >= g.b) continue;
      words += d.w[i];
      ha[i] = String(Math.min(9, +ha[i] + 1));
      d.L[i].forEach(x => lem.push(x));
      for (const c of d.T[i] || '') S.tense[TL[c]] = (S.tense[TL[c]] || 0) + 1;
    }
    S.heard[e.n] = ha.join('');
    if (lem.length) lemSet(lem);
    D.w += words; E.w += words;
  }

  let pulling = false;
  async function pull() {
    if (pulling || !host) return;
    pulling = true;
    try {
      let segs = [];
      if (native) { try { segs = JSON.parse(window.Android.drainListen() || '[]'); } catch { segs = []; } }
      else segs = web.drain();
      if (segs.length) {
        await loadData();
        segs.forEach(g => { try { ingest(g); } catch (err) { console.error(err); } });
        LS.set(S);
      }
    } finally { pulling = false; }
  }

  /* ---------- 查词、重听（由页面调用） ---------- */
  let lastLook = '';
  function lookup(l, form, n) {
    if (l == null) return;
    const k = l + '@' + Math.floor(Date.now() / 10000);
    if (k === lastLook) return; lastLook = k;
    const now = Date.now(), L = S.look[l] || (S.look[l] = [0, 0, '', 0, now]);
    L[0]++; L[1] = now; L[2] = form; L[3] = n;
    day(dkey(now)).lk++; if (n != null) ep(n).lk++;
    LS.set(S);
  }
  // 往回跳（后退 5/10 秒、往回拖进度条、点前面句子的 ▶）：重新听到的句子各记一次
  function replay(n, from, to, text) {
    if (!host.study || n == null || !(to < from - 300) || from - to > 90000) return;
    const al = host.align(n); if (!al || !al.length) return;
    const at = pos => { let b = -1, bt = -1; for (let i = 0; i < al.length; i++) { const t = al[i]; if (t != null && t <= pos + 50 && t >= bt) { b = i; bt = t; } } return b; };
    const i0 = at(to), i1 = at(Math.max(to, from - 400));
    if (i0 < 0) return;
    for (let i = i0; i <= Math.max(i0, i1); i++) {
      const k = n + ':' + i, R = S.rep[k] || (S.rep[k] = [0, '', 0]);
      R[0]++; R[2] = Date.now(); if (!R[1]) R[1] = (text(i) || '').slice(0, 160);
      ep(n).rp++;
    }
    LS.set(S);
  }

  /* ---------- 汇总 ---------- */
  const sum = (o, f) => Object.values(o).reduce((a, x) => a + f(x), 0);
  const hm = ms => { const m = Math.round(ms / 60000); return m < 60 ? m + ' 分钟' : (m / 60).toFixed(m < 600 ? 1 : 0) + ' 小时'; };
  const big = n => n >= 10000 ? (n / 10000).toFixed(n >= 100000 ? 0 : 1) + ' 万' : String(Math.round(n));
  const ACTIVE = 60000;          // 一天听满 1 分钟才算打卡
  function streaks() {
    const set = new Set(Object.entries(S.days).filter(([, d]) => d.ms >= ACTIVE).map(([k]) => k));
    let cur = 0, t = new Date(); t.setHours(12);
    if (!set.has(dkey(t))) t.setDate(t.getDate() - 1);
    while (set.has(dkey(t))) { cur++; t.setDate(t.getDate() - 1); }
    let best = 0, run = 0, prev = null;
    [...set].sort().forEach(k => { const d = new Date(k + 'T12:00'); run = prev && (d - prev) < 36 * 3600e3 ? run + 1 : 1; best = Math.max(best, run); prev = d; });
    return { cur, best, days: set.size };
  }
  function weekStart(k) { const d = new Date(k + 'T12:00'); const w = (d.getDay() + 6) % 7; d.setDate(d.getDate() - w); return dkey(d); }
  function weeks(n) {
    const out = {}, t = new Date(); t.setHours(12);
    for (let i = n - 1; i >= 0; i--) { const d = new Date(t); d.setDate(d.getDate() - i * 7); out[weekStart(dkey(d))] = { ms: 0, w: 0, lk: 0, sp: {} }; }
    for (const [k, d] of Object.entries(S.days)) {
      const W = out[weekStart(k)]; if (!W) continue;
      W.ms += d.ms; W.w += d.w; W.lk += d.lk;
      for (const [s, v] of Object.entries(d.sp || {})) W.sp[s] = (W.sp[s] || 0) + v;
    }
    return out;
  }

  /* ---------- 统计页 ---------- */
  const css = `
  #statsScreen.hidden { display: none; }
  #statsScreen { position: fixed; inset: 0; z-index: 15; background: var(--bg); display: flex; flex-direction: column; }
  #statsBody { flex: 1; overflow-y: auto; padding: 4px 14px 40px; }
  .st-card { background: var(--card); border: 1px solid var(--line); border-radius: 14px; padding: 12px 14px; margin: 12px 0; }
  .st-card h3 { margin: 0 0 8px; font-size: 15px; display: flex; flex-wrap: wrap; justify-content: space-between; align-items: baseline; gap: 2px 8px; }
  .st-card h3 > span { white-space: nowrap; }
  .st-card h3 small { font-weight: 400; color: var(--muted); font-size: 12px; }
  .st-note { font-size: 12px; color: var(--muted); line-height: 1.5; }
  .st-tiles { display: grid; grid-template-columns: repeat(2, 1fr); gap: 8px; margin-top: 10px; }
  .st-tile { background: var(--card); border: 1px solid var(--line); border-radius: 12px; padding: 10px 12px; }
  .st-tile b { display: block; font-size: 22px; line-height: 1.2; color: var(--accent); }
  .st-tile span { font-size: 12px; color: var(--muted); }
  :root { --st1: #ddb29b; --st2: #d3896a; --st3: #c86135; --sw1: #dfbaa5; --sw2: #cf7953; }
  @media (prefers-color-scheme: dark) { :root { --st1: #704e31; --st2: #a16635; --st3: #d37f39; --sw1: #664930; --sw2: #b57036; } }
  .st-heatwrap { display: flex; gap: 4px; }
  .st-wk { display: grid; grid-template-rows: repeat(7, 1fr); gap: 2px; font-size: 9px; color: var(--muted); line-height: 1; align-items: center; }
  .st-heat { flex: 1; display: grid; grid-auto-flow: column; grid-template-rows: repeat(7, auto); grid-auto-columns: 1fr; gap: 2px; }
  .st-heat i { aspect-ratio: 1; border-radius: 2px; background: var(--line); }
  .st-heat i.f { visibility: hidden; }
  .st-heat i.l1 { background: var(--st1); } .st-heat i.l2 { background: var(--st2); } .st-heat i.l3 { background: var(--st3); } .st-heat i.l4 { background: var(--accent); }
  .st-heat i.td { outline: 1.5px solid var(--fg); outline-offset: 0; }
  .st-leg { display: flex; gap: 10px; flex-wrap: wrap; align-items: center; font-size: 11px; color: var(--muted); margin-top: 8px; }
  .st-leg i { display: inline-block; width: 11px; height: 11px; border-radius: 3px; vertical-align: -1px; margin-right: 3px; background: var(--line); }
  .st-wall { display: grid; grid-template-columns: repeat(auto-fill, minmax(30px, 1fr)); gap: 4px; }
  .st-wall button { height: 26px; border-radius: 5px; background: var(--line); font: 600 10px ui-monospace, monospace; color: var(--muted); }
  .st-wall button.s1 { background: var(--sw1); color: var(--fg); }
  .st-wall button.s2 { background: var(--sw2); color: #fff; }
  .st-wall button.s3 { background: var(--accent); color: #fff; }
  .st-wall button.s4 { background: var(--accent); color: #fff; box-shadow: inset 0 0 0 2px var(--fg); }
  .st-wall button.na { opacity: .35; }
  .st-badges { display: grid; grid-template-columns: repeat(auto-fill, minmax(96px, 1fr)); gap: 8px; }
  .st-badge { border: 1px solid var(--line); border-radius: 12px; padding: 8px 6px; text-align: center; font-size: 12px; line-height: 1.35; }
  .st-badge .ic { font-size: 22px; display: block; filter: grayscale(1); opacity: .35; }
  .st-badge.on { border-color: var(--accent); background: var(--accent-soft); }
  .st-badge.on .ic { filter: none; opacity: 1; }
  .st-badge small { display: block; color: var(--muted); font-size: 10.5px; }
  .st-bars { display: flex; align-items: flex-end; gap: 3px; height: 90px; }
  .st-bars div { flex: 1; background: var(--accent); border-radius: 3px 3px 0 0; min-height: 1px; opacity: .85; }
  .st-axis { display: flex; justify-content: space-between; font-size: 10px; color: var(--muted); margin-top: 3px; }
  .st-row { display: flex; align-items: center; gap: 8px; font-size: 13px; margin: 6px 0; }
  .st-row.wide > span:first-child { width: 6.6em; }
  .st-row > span:first-child { width: 4.6em; flex: none; color: var(--muted); font-size: 12px; }
  .st-row .st-bar { flex: 1; height: 12px; border-radius: 6px; background: var(--line); overflow: hidden; display: flex; }
  .st-row .st-bar i { display: block; height: 100%; }
  .st-row > b { width: 4.2em; flex: none; text-align: right; font-weight: 600; font-size: 12px; }
  .st-list { margin: 0; padding: 0; list-style: none; }
  .st-list li { padding: 8px 0; border-bottom: 1px solid var(--line); font-size: 14px; line-height: 1.45; display: flex; gap: 10px; align-items: flex-start; }
  .st-list li:last-child { border-bottom: 0; }
  .st-list .k { flex: none; min-width: 2.4em; text-align: center; font-weight: 700; color: var(--accent); font-size: 13px; padding-top: 1px; }
  .st-list .x { flex: 1; min-width: 0; }
  .st-list .x small { display: block; color: var(--muted); font-size: 12px; }
  .st-list li[data-open] { cursor: pointer; }
  .st-acts { display: flex; gap: 8px; margin-top: 10px; }
  .st-acts button { flex: 1; height: 38px; border-radius: 10px; border: 1px solid var(--line); font-size: 13px; font-weight: 600; }
  .st-more { display: block; width: 100%; margin-top: 6px; padding: 6px; font-size: 13px; color: var(--accent); }
  .st-ring { display: flex; gap: 14px; align-items: center; }
  .st-ring svg { flex: none; }
  `;
  let screen = null, body = null, showAll = {};
  function build() {
    if (screen) return;
    const st = document.createElement('style'); st.textContent = css; document.head.append(st);
    screen = document.createElement('section'); screen.id = 'statsScreen'; screen.className = 'hidden';
    screen.innerHTML = `<div class="bar"><button class="iconbtn" id="statsBack" aria-label="返回">←</button><div class="title">学习统计</div></div><div id="statsBody"></div>`;
    document.body.append(screen);
    body = screen.querySelector('#statsBody');
    screen.querySelector('#statsBack').onclick = close;
    body.addEventListener('click', ev => {
      const o = ev.target.closest('[data-open]');
      if (o) { const [n, si] = o.dataset.open.split(':'); close(); host.open(+n, si === '' || si == null ? null : +si); return; }
      const m = ev.target.closest('[data-more]');
      if (m) { showAll[m.dataset.more] = !showAll[m.dataset.more]; render(true); return; }
      const a = ev.target.closest('[data-st]');
      if (a && a.dataset.st === 'exportWords') exportWords();
      if (a && a.dataset.st === 'copyWords') copyWords();
    });
  }
  async function open() {
    build();
    screen.classList.remove('hidden');
    body.innerHTML = '<div class="st-note" style="padding:30px 0;text-align:center">正在计算…</div>';
    await pull(); await loadData();
    render();
  }
  function close() { if (screen) screen.classList.add('hidden'); }
  const isOpen = () => !!screen && !screen.classList.contains('hidden');

  function card(title, sub, inner) { return `<div class="st-card"><h3><span>${title}</span>${sub ? `<small>${sub}</small>` : ''}</h3>${inner}</div>`; }

  function heatmap() {
    const W = 22, t = new Date(); t.setHours(12, 0, 0, 0);
    const start = new Date(t); start.setDate(start.getDate() - ((t.getDay() + 6) % 7) - (W - 1) * 7);   // W 周前的周一
    let cells = '';
    for (let i = 0; i < W * 7; i++) {
      const d = new Date(start); d.setDate(d.getDate() + i);
      if (d > t) { cells += '<i class="f"></i>'; continue; }
      const k = dkey(d), ms = (S.days[k] || {}).ms || 0, m = ms / 60000;
      const lv = !ms ? 0 : m < 10 ? 1 : m < 25 ? 2 : m < 50 ? 3 : 4;
      cells += `<i class="l${lv}${k === dkey(t) ? ' td' : ''}" title="${k} · ${hm(ms)}"></i>`;
    }
    const mon = []; for (let c = 0; c < W; c += 4) { const d = new Date(start); d.setDate(d.getDate() + c * 7); mon.push(`<span>${d.getMonth() + 1}/${d.getDate()}</span>`); }
    return `<div class="st-heatwrap"><div class="st-wk"><span>一</span><span></span><span>三</span><span></span><span>五</span><span></span><span>日</span></div><div class="st-heat">${cells}</div></div>
      <div class="st-leg"><span>少</span><span><i></i> <i style="background:var(--st1)"></i> <i style="background:var(--st2)"></i> <i style="background:var(--st3)"></i> <i style="background:var(--accent)"></i></span><span>多（0 / 10 / 25 / 50 分钟以上）</span></div>`;
  }

  function estDur(n) {          // 没在 app 里播过的集：用时间轴最后一句的时间估个时长
    const al = host.align(n) || []; let m = 0; al.forEach(x => { if (x > m) m = x; });
    return m ? m + 30000 : 0;
  }
  function wall() {
    const prog = host.progress(), eps = host.episodes();
    let h = '', cnt = [0, 0, 0, 0, 0];
    for (const e of eps) {
      const E = S.eps[e.n] || {}, p = prog[e.n] || {};
      const dur = p.dur || estDur(e.n), times = dur ? (E.am || 0) / dur : 0;
      let s = 0;
      if (E.am > 0 || p.pos > 0) s = 1;
      if (p.done || E.done || times >= 0.9) s = 2;
      if (times >= 1.8) s = 3;
      if (times >= 2.8) s = 4;
      cnt[s]++;
      const label = String(e.n);
      h += `<button class="s${s}${e.hasAudio ? '' : ' na'}" data-open="${e.n}:" title="E${e.n} ${esc(e.title)}">${label}</button>`;
    }
    return { html: `<div class="st-wall">${h}</div><div class="st-leg"><span><i></i>没听 ${cnt[0]}</span><span><i style="background:var(--sw1)"></i>听了一部分 ${cnt[1]}</span><span><i style="background:var(--sw2)"></i>听完 ${cnt[2]}</span><span><i style="background:var(--accent)"></i>2 遍+ ${cnt[3]}</span><span><i style="background:var(--accent);box-shadow:inset 0 0 0 2px var(--fg)"></i>3 遍+ ${cnt[4]}</span></div>`, done: cnt[2] + cnt[3] + cnt[4], total: eps.length };
  }

  function badges(tot) {
    const B = [
      ['🎧', '第一次收听', tot.ms > 0, ''],
      ['⏱️', '1 小时', tot.ms >= 3600e3, hm(tot.ms) + ' / 1 小时'],
      ['🕙', '10 小时', tot.ms >= 36000e3, hm(tot.ms) + ' / 10'],
      ['🏅', '50 小时', tot.ms >= 180000e3, hm(tot.ms) + ' / 50'],
      ['🏆', '100 小时', tot.ms >= 360000e3, hm(tot.ms) + ' / 100'],
      ['📗', '听完 1 集', tot.done >= 1, ''],
      ['📚', '听完 10 集', tot.done >= 10, tot.done + ' / 10'],
      ['🗂️', '听完 50 集', tot.done >= 50, tot.done + ' / 50'],
      ['🎓', '听完 100 集', tot.done >= 100, tot.done + ' / 100'],
      ['👑', '全部听完', tot.done >= tot.total && tot.total > 0, tot.done + ' / ' + tot.total],
      ['🔥', '连续 7 天', tot.best >= 7, '最长 ' + tot.best + ' 天'],
      ['🔥', '连续 30 天', tot.best >= 30, '最长 ' + tot.best + ' 天'],
      ['☄️', '连续 100 天', tot.best >= 100, '最长 ' + tot.best + ' 天'],
    ];
    if (host.study) B.push(
      ['💬', '听满 1 万词', tot.w >= 1e4, big(tot.w) + ' / 1 万'],
      ['🗣️', '听满 10 万词', tot.w >= 1e5, big(tot.w) + ' / 10 万'],
      ['🌍', '听满 100 万词', tot.w >= 1e6, big(tot.w) + ' / 100 万'],
      ['🔤', '听到 2000 个词', tot.lem >= 2000, tot.lem + ' / 2000'],
    );
    const on = B.filter(b => b[2]).length;
    return { html: `<div class="st-badges">${B.map(([ic, name, ok, sub]) => `<div class="st-badge ${ok ? 'on' : ''}"><span class="ic">${ic}</span>${name}${!ok && sub ? `<small>${sub}</small>` : ''}</div>`).join('')}</div>`, on, all: B.length };
  }

  const SPC = { '0.75': '#94a3b8', '0.85': '#60a5fa', '1': 'var(--accent)', '1.15': '#a855f7', '1.25': '#db2777', '1.5': '#be123c' };
  function curves() {
    const W = weeks(10), ks = Object.keys(W);
    const label = k => { const d = new Date(k + 'T12:00'); return (d.getMonth() + 1) + '/' + d.getDate(); };
    let sp = '', speeds = new Set();
    for (const k of ks) {
      const w = W[k], tot = sum(w.sp, x => x);
      const parts = Object.entries(w.sp).sort((a, b) => +a[0] - +b[0]);
      parts.forEach(([s]) => speeds.add(s));
      const avg = tot ? parts.reduce((a, [s, v]) => a + s * v, 0) / tot : 0;
      sp += `<div class="st-row"><span>${label(k)} 起</span><div class="st-bar">${parts.map(([s, v]) => `<i style="width:${v / tot * 100}%;background:${SPC[s] || '#888'}" title="${s}× ${hm(v)}"></i>`).join('')}</div><b>${tot ? avg.toFixed(2) + '×' : '—'}</b></div>`;
    }
    const spLeg = [...speeds].sort((a, b) => a - b).map(s => `<span><i style="background:${SPC[s] || '#888'}"></i>${s}×</span>`).join('');
    let out = card('倍速变化', '每周各倍速的收听时长 · 右侧为平均倍速', sp + `<div class="st-leg">${spLeg || '<span>还没有数据</span>'}</div>`);
    if (host.study) {
      const rates = ks.map(k => W[k].w >= 200 ? W[k].lk / W[k].w * 100 : null);
      const mx = Math.max(0.5, ...rates.filter(x => x != null));
      let lr = '';
      ks.forEach((k, i) => {
        const r = rates[i];
        lr += `<div class="st-row"><span>${label(k)} 起</span><div class="st-bar"><i style="width:${r == null ? 0 : r / mx * 100}%;background:var(--accent)"></i></div><b>${r == null ? '—' : r.toFixed(2)}</b></div>`;
      });
      out += card('查词率', '每周每听 100 个词点开几次释义 · 越来越低说明越听越懂', lr + '<div class="st-note">一周听到不足 200 个词时不计算。</div>');
    }
    return out;
  }

  function lexWord(l) { const L = host.lex(); const x = L && L[l]; return x ? x : { w: '#' + l }; }
  function topWords() {
    return Object.entries(S.look).sort((a, b) => b[1][0] - a[1][0] || b[1][1] - a[1][1]);
  }
  function wordsHTML() {
    const all = topWords(), lim = showAll.words ? 200 : 20;
    if (!all.length) return card('最常查的词', '', '<div class="st-note">点开单词看释义时会记下来。查了好几次还在查的词，就是最该背的词。</div>');
    const now = Date.now(), quiet = all.filter(([, v]) => now - v[1] > 14 * 86400e3).length;
    const li = all.slice(0, lim).map(([l, v]) => { const x = lexWord(+l); return `<li><span class="k">${v[0]}×</span><div class="x"><b>${esc(x.w)}</b>${v[2] && v[2].toLowerCase() !== String(x.w).toLowerCase() ? ` <span style="color:var(--muted)">(${esc(v[2])})</span>` : ''}<small>${esc([x.p, x.en].filter(Boolean).join(' · '))}</small></div></li>`; }).join('');
    return card('最常查的词', `共 ${all.length} 个词 · ${quiet} 个已两周没再查`,
      `<ul class="st-list">${li}</ul>${all.length > 20 ? `<button class="st-more" data-more="words">${showAll.words ? '收起' : '显示更多'}</button>` : ''}
      <div class="st-acts"><button data-st="exportWords">导出生词表</button><button data-st="copyWords">复制</button></div>
      <div class="st-note" style="margin-top:6px">生词表是制表符分隔的文本（原形、次数、词性、释义、你见到的形式），可以直接粘进 Excel 或导入 Anki。</div>`);
  }
  function wordsTSV() {
    return 'word\tcount\tpos\tmeaning\tseen as\n' + topWords().map(([l, v]) => { const x = lexWord(+l); return [x.w, v[0], x.p || '', x.en || '', v[2] || ''].join('\t'); }).join('\n');
  }
  function exportWords() {
    const text = wordsTSV(), name = `esp_listen_words_${dkey(Date.now())}.txt`;
    if (native && window.Android.exportText) { window.Android.exportText(name, text); return; }
    try { const a = document.createElement('a'); a.href = URL.createObjectURL(new Blob([text], { type: 'text/plain' })); a.download = name; a.click(); } catch {}
  }
  function copyWords() {
    const text = wordsTSV();
    try { navigator.clipboard.writeText(text).then(() => host.toast('已复制 ' + topWords().length + ' 个词'), () => fallback()); } catch { fallback(); }
    function fallback() { const ta = document.createElement('textarea'); ta.value = text; document.body.append(ta); ta.select(); try { document.execCommand('copy'); host.toast('已复制'); } catch {} ta.remove(); }
  }

  function repsHTML() {
    const all = Object.entries(S.rep).sort((a, b) => b[1][0] - a[1][0] || b[1][2] - a[1][2]);
    if (!all.length) return card('重听最多的句子', '', '<div class="st-note">后退 5 / 10 秒、往回拖进度条、点前面句子的 ▶，重新听到的句子都会记一次。这里会列出你反复重听的句子——也就是你的听力难点。</div>');
    const lim = showAll.reps ? 100 : 20;
    const li = all.slice(0, lim).map(([k, v]) => { const [n] = k.split(':'); return `<li data-open="${k}"><span class="k">${v[0]}×</span><div class="x">${esc(v[1] || '…')}<small>E${String(n).padStart(3, '0')} · 点一下从这句播放</small></div></li>`; }).join('');
    return card('重听最多的句子', `${all.length} 句`, `<ul class="st-list">${li}</ul>${all.length > 20 ? `<button class="st-more" data-more="reps">${showAll.reps ? '收起' : '显示更多'}</button>` : ''}`);
  }

  function hardHTML() {
    const eps = host.episodes();
    const rows = Object.entries(S.eps).filter(([, E]) => E.w >= 300).map(([n, E]) => ({ n: +n, E, score: (E.lk + E.rp * 0.5) / E.w * 100 }))
      .filter(r => r.score > 0).sort((a, b) => b.score - a.score).slice(0, 10);
    if (!rows.length) return card('最难的几集', '', '<div class="st-note">按每 100 词的查词次数和重听次数排，一集听到 300 个词以上才参与排名。</div>');
    const li = rows.map(r => { const e = eps.find(x => x.n === r.n); return `<li data-open="${r.n}:"><span class="k">${r.score.toFixed(1)}</span><div class="x">E${String(r.n).padStart(3, '0')} ${esc(e ? e.title : '')}<small>查词 ${r.E.lk} 次 · 重听 ${r.E.rp} 句 · 听到 ${big(r.E.w)} 词</small></div></li>`; }).join('');
    return card('最难的几集', '难度 = 每百词的查词次数 + 重听次数 × 0.5', `<ul class="st-list">${li}</ul>`);
  }

  function coverageHTML(tot) {
    const pct = TOTAL_LEM ? tot.lem / TOTAL_LEM : 0;
    const looked = Object.keys(S.look).length, now = Date.now();
    const quiet = Object.values(S.look).filter(v => now - v[1] > 14 * 86400e3).length;
    const R = 34, C = 2 * Math.PI * R;
    const ring = `<svg width="86" height="86" viewBox="0 0 86 86"><circle cx="43" cy="43" r="${R}" fill="none" stroke="var(--line)" stroke-width="9"/><circle cx="43" cy="43" r="${R}" fill="none" stroke="var(--accent)" stroke-width="9" stroke-linecap="round" stroke-dasharray="${C * pct} ${C}" transform="rotate(-90 43 43)"/><text x="43" y="48" text-anchor="middle" font-size="16" font-weight="700" fill="var(--fg)">${Math.round(pct * 100)}%</text></svg>`;
    return card('词汇覆盖率', '', `<div class="st-ring">${ring}<div style="font-size:14px;line-height:1.7">全部节目里共有 <b>${TOTAL_LEM}</b> 个不同的词（按原形算）<br>你已经听到过 <b>${tot.lem}</b> 个<br>点开查过 <b>${looked}</b> 个，其中 <b>${quiet}</b> 个已两周没再查</div></div>`);
  }

  function tenseHTML() {
    const ks = ['imp', 'perf', 'pret', 'subj', 'cond'], mx = Math.max(1, ...ks.map(k => S.tense[k] || 0));
    const rows = ks.map(k => `<div class="st-row wide"><span>${TNAME[k][0]}</span><div class="st-bar"><i style="width:${(S.tense[k] || 0) / mx * 100}%;background:var(--t-${k})"></i></div><b>${big(S.tense[k] || 0)}</b></div>`).join('');
    return card('时态摄入量', '你听到过的各时态动词个数', rows + `<div class="st-note">颜色和正文里的时态底色一致；例：${ks.map(k => TNAME[k][1]).join(' · ')}</div>`);
  }

  function hoursHTML() {
    const mx = Math.max(1, ...S.hours), tot = S.hours.reduce((a, b) => a + b, 0);
    const seg = [['清晨', 5, 9], ['上午', 9, 12], ['中午', 12, 14], ['下午', 14, 18], ['晚上', 18, 22], ['深夜', 22, 29]];
    const segMs = seg.map(([name, a, b]) => { let s = 0; for (let h = a; h < b; h++) s += S.hours[h % 24]; return [name, s]; }).sort((a, b) => b[1] - a[1]);
    return card('收听时间段', tot ? `最常在${segMs[0][0]}听` : '', `<div class="st-bars">${S.hours.map((v, h) => `<div style="height:${v / mx * 100}%" title="${h}:00 · ${hm(v)}"></div>`).join('')}</div><div class="st-axis"><span>0 点</span><span>6</span><span>12</span><span>18</span><span>23</span></div>`);
  }

  function render(keepScroll) {
    const y = body.scrollTop;
    const tot = { ms: sum(S.days, d => d.ms), mm: sum(S.days, d => d.mm || 0), w: sum(S.days, d => d.w) };
    const sk = streaks(); tot.best = sk.best;
    const today = (S.days[dkey(Date.now())] || {}).ms || 0;
    const wl = wall(); tot.done = wl.done; tot.total = wl.total;
    tot.lem = (S.lem.match(/1/g) || []).length;
    const bd = badges(tot);
    let h = '<div class="st-tiles">';
    h += `<div class="st-tile"><b>${hm(tot.ms)}</b><span>累计收听</span></div>`;
    h += `<div class="st-tile"><b>${hm(today)}</b><span>今天</span></div>`;
    h += `<div class="st-tile"><b>${sk.cur} 天</b><span>连续打卡 · 最长 ${sk.best} 天</span></div>`;
    if (host.study) h += `<div class="st-tile"><b>${big(tot.w)}</b><span>听到的西语词（含重听）</span></div>`;
    else h += `<div class="st-tile"><b>${wl.done} 集</b><span>已听完 / 共 ${wl.total} 集</span></div>`;
    if (host.study) h += `<div class="st-tile"><b>${hm(tot.mm)}</b><span>西语正文（不含开场介绍）</span></div><div class="st-tile"><b>${wl.done} 集</b><span>已听完 / 共 ${wl.total} 集</span></div>`;
    h += '</div>';
    h += card('打卡日历', `${sk.days} 天有收听 · 每天听满 1 分钟算打卡`, heatmap());
    h += card('进度墙', `听完 ${wl.done} / ${wl.total} 集 · 点方块打开那一集`, wl.html);
    h += card('里程碑', `${bd.on} / ${bd.all}`, bd.html);
    if (host.study) { h += repsHTML(); h += wordsHTML(); h += hardHTML(); h += coverageHTML(tot); }
    h += curves();
    if (host.study) h += tenseHTML();
    h += hoursHTML();
    const since = new Date(S.since);
    h += `<div class="st-note" style="text-align:center;margin:14px 0">统计从 ${since.getFullYear()}-${since.getMonth() + 1}-${since.getDate()} 开始记录，只保存在这台设备上${host.study ? '；设置里的「导出」会一起备份' : ''}。</div>`;
    body.innerHTML = h;
    body.scrollTop = keepScroll ? y : 0;
  }

  /* ---------- 对外 ---------- */
  window.Stats = {
    init(h) {
      host = h;
      setInterval(() => { if (!native) web.tick(host.state()); }, 1000);
      setInterval(() => { if (!document.hidden) pull(); }, 15000);
      document.addEventListener('visibilitychange', () => { if (!document.hidden) pull(); else if (!native) pull(); });
      setTimeout(pull, 1500);
    },
    pull, open, close, isOpen, lookup, replay,
    markDone(n) { const E = ep(n); if (!E.done) { E.done = Date.now(); LS.set(S); } },
    exportData() { return S; },
    importData(d) { if (d && d.v === 1 && d.days) { S = d; LS.set(S); } },
  };
})();
