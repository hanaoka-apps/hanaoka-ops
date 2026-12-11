/* ============================================================
   GSE 生産管理（試作）の追加の画面（gse_kanri_tabs.js）
   gse_kanri.html の中の変数・関数（S, G, $, esc, fmt, mdS, WD, flash, updTrial など）を使う。
     ② 当て込み（人 × 日。計画を見ながら仕事を入れる）
     ④ 管理表印刷（班ごとの掲示用・1 週間。受注数・月の計画・先週までの実績の枠、実績・累計実績は手書き欄、備考に理由）
     ⑤ 月次サマリ（完組＝完成台数を月ごとに）
     ⑥ マスタ・営業（人員・案件マスタ・工程一覧・中長期販売計画・〇〇 2026年度。Excel の表のまま入れられる）
     ⑦ 使い方
   ============================================================ */

/* ---------- ② 当て込み ---------- */
const ATE_DAYS = 14;
function ateData() { return (S.src === 'html' && S.K && S.K.ate) || (S.xl && S.xl.ate) || null; }
function ateEditable() { return S.src === 'html' && !!S.kj && !!(S.K && S.K.ate); }
function renderAte() {
  const ate = ateData(), K = S.K || S.xl, box = $('ateBody');
  if (!ate || !K) { box.innerHTML = '<div class="sub" style="padding:14px">当て込みのデータがありません。</div>'; return; }
  if (!$('atHan').options.length) $('atHan').innerHTML = '<option value="">すべて</option>' + G.hans(K, ate).map(h => `<option>${esc(h)}</option>`).join('');
  if (!$('atStart').value) { const t = G.day0(S.today); $('atStart').value = G.isoDay(G.addDays(t, -((t.getDay() + 6) % 7))); }
  const han = $('atHan').value, start = G.fromIso($('atStart').value);
  const aIdx = {}; ate.dates.forEach((d, j) => { aIdx[G.isoDay(d)] = j; });
  const kIdx = {}; K.dates.forEach((d, j) => { kIdx[G.isoDay(d)] = j; });
  const byXl = {}; K.rows.forEach(r => { byXl[r.xlRow] = r; });
  const days = []; for (let i = 0; i < ATE_DAYS; i++) days.push(G.addDays(start, i));
  const tday = G.day0(S.today).getTime(), edit = ateEditable();
  S.ateView = { days, people: [] };
  let h = '<table class="kg at"><thead><tr><th class="fx" style="left:0;width:120px">名前</th><th class="fx" style="left:120px;width:70px">班</th>' +
    days.map(d => { const ki = kIdx[G.isoDay(d)], off = ki != null ? K.off[ki] : (d.getDay() === 0 || d.getDay() === 6); return `<th class="${off ? 'off' : ''}${d.getTime() === tday ? ' tod' : ''}">${mdS(d)}<small>${WD[d.getDay()]}</small></th>`; }).join('') + '</tr></thead><tbody>';
  ate.people.forEach((p, pi) => {
    if (han && G.norm(p.han) !== G.norm(han)) return;
    S.ateView.people.push(pi);
    [1, 2, 3].forEach(slot => {
      h += `<tr class="${slot === 1 ? 'p1' : 'p2'}"><td class="fx" style="left:0">${slot === 1 ? esc(p.name) : `<span class="sub">└ ${slot}つ目</span>`}</td><td class="fx" style="left:120px">${slot === 1 ? esc(p.han) : ''}</td>`;
      days.forEach((d, di) => {
        const j = aIdx[G.isoDay(d)], lb = j == null ? null : slotArr(p, slot)[j];
        const r = lb && lb.xlRow ? byXl[lb.xlRow] : null, ki = kIdx[G.isoDay(d)], q = r && ki != null ? r.plan[ki] : null;
        const off = ki != null ? K.off[ki] : (d.getDay() === 0 || d.getDay() === 6);
        const lk = edit && d.getTime() < tday ? ' lk' : '', chg = S.ateEdits[G.ateKey(p.name, G.isoDay(d), slot)] ? ' chgd' : '';
        const none = slot === 1 && !lb && !off ? ' none' : '';
        h += `<td class="ac${off ? ' off' : ''}${lk}${chg}${none}"${none ? ' title="この日は当て込みがありません"' : ''} data-p="${pi}" data-s="${slot}" data-d="${di}" ${lb ? ` title="${esc(lb.text)}"` : ''}>${lb ? `<span class="tx">${esc(lb.text)}</span>${q ? `<b>${fmt(q)}台</b>` : ''}` : ''}</td>`;
      });
      h += '</tr>';
    });
  });
  h += '</tbody></table>';
  box.innerHTML = h;
  paintAteSel();
  $('atHint').innerHTML = edit
    ? 'マスをなぞって選ぶ（Shift でも広げられる）→ 右の候補から仕事を押すと、選んだマスに入ります。自分の班の工程が先、ほかの班（応援）はあと。台数は管理表のその日の計画。過ぎた日はしま模様で変えられません。'
    : (S.src === 'html' ? '「Excel から作成／同期」すると、HTML で当て込みを入れられます。' : 'Excel の当て込みを表示しています（見るだけ）。HTML で入れるときは上で「HTML で入れる（試行）」に切り替えます。');
  renderAtePick();
}
function ateSelCells() {
  const a = S.ateSel, b = S.ateSelEnd || S.ateSel; if (!a) return [];
  const rows = []; S.ateView.people.forEach(pi => { rows.push([pi, 1], [pi, 2], [pi, 3]); });
  const ia = rows.findIndex(x => x[0] === a.p && x[1] === a.s), ib = rows.findIndex(x => x[0] === b.p && x[1] === b.s);
  const out = [];
  for (let i = Math.min(ia, ib); i <= Math.max(ia, ib); i++) for (let d = Math.min(a.d, b.d); d <= Math.max(a.d, b.d); d++) out.push({ p: rows[i][0], s: rows[i][1], d });
  return out;
}
function paintAteSel() {
  document.querySelectorAll('#ateBody td.rg').forEach(x => x.classList.remove('rg'));
  ateSelCells().forEach(c => { const td = document.querySelector(`#ateBody td[data-p="${c.p}"][data-s="${c.s}"][data-d="${c.d}"]`); if (td) td.classList.add('rg'); });
}
function renderAtePick() {
  const box = $('atePick'), ate = ateData(), K = S.K || S.xl;
  if (!ateEditable() || !S.ateSel || !ate) { box.innerHTML = '<div class="sub">マスを選ぶと、ここに入れられる仕事が出ます。</div>'; return; }
  const p = ate.people[S.ateSel.p], q = ($('atQ') && $('atQ').value || '').trim();
  const n = ateSelCells().length;
  /* 班・工程で絞る（候補が多いので） */
  const F = S.atF || (S.atF = { han: '', proc: '' }), byXl = {}; K.rows.forEach(r => { byXl[r.xlRow] = r; });
  const all = G.taskOptions(K, p.han).map(o => Object.assign(o, { proc: (byXl[o.xlRow] || {}).proc || '' }));
  const hans = [...new Set(all.map(o => o.han).filter(Boolean))].sort((a, b) => G.hanRank(a) - G.hanRank(b));
  const procs = [...new Set(all.filter(o => !F.han || o.han === F.han).map(o => o.proc).filter(Boolean))];
  if (F.proc && !procs.includes(F.proc)) F.proc = '';
  const opts = all.filter(o => (!q || o.text.includes(q)) && (!F.han || o.han === F.han) && (!F.proc || o.proc === F.proc));
  let lastOwn = null;
  box.innerHTML = `<div class="pkHead"><b>${esc(p.name)}</b>（${esc(p.han)}）・${n}マス選択中</div>
    <div class="pkF"><select id="atFHan"><option value="">班</option>${hans.map(h => `<option${h === F.han ? ' selected' : ''}>${esc(h)}</option>`).join('')}</select><select id="atFProc"><option value="">工程</option>${procs.map(x => `<option${x === F.proc ? ' selected' : ''}>${esc(x)}</option>`).join('')}</select><input id="atQ2" placeholder="検索" value="${esc(q)}"></div>
    <div class="pkB"><button class="btn ghost" data-ateprev title="選んだマスに、同じ人の前の稼働日の仕事を入れる">⟲ 前日と同じ</button><button class="btn ghost" data-pick="" title="選んだマスを空にする">✕ 空にする</button></div>
    <div class="pkList">${opts.map(o => { let sep = ''; if (lastOwn !== o.own) { sep = `<div class="pkSep">${o.own ? '自分の班の工程' : 'ほかの班の工程（応援）'}</div>`; lastOwn = o.own; } return sep + `<button class="pk" data-pick="${esc(o.text + '#' + o.xlRow)}">${esc(o.text)}<small>${esc(o.han)}</small></button>`; }).join('') || '<div class="sub">候補がありません</div>'}</div>`;
  const q2 = $('atQ2'); q2.oninput = () => { $('atQ').value = q2.value; renderAtePick(); const x = $('atQ2'); x.focus(); x.setSelectionRange(x.value.length, x.value.length); };
  $('atFHan').onchange = e => { F.han = e.target.value; F.proc = ''; renderAtePick(); };
  $('atFProc').onchange = e => { F.proc = e.target.value; renderAtePick(); };
}
function applyAte(text, prev) {
  const ate = S.K.ate, tday = G.day0(S.today).getTime(), aIdx = {}, K = S.K;
  ate.dates.forEach((d, j) => { aIdx[G.isoDay(d)] = j; });
  let bad = 0, n = 0;
  /* 前の稼働日（管理表の休みの印で数える） */
  const prevJ = d => { const kj = K.dates.findIndex(x => G.isoDay(x) === G.isoDay(d)); let pj = kj - 1; while (pj >= 0 && K.off[pj]) pj--; return pj >= 0 ? aIdx[G.isoDay(K.dates[pj])] : null; };
  ateSelCells().forEach(c => {
    const d = S.ateView.days[c.d], j = aIdx[G.isoDay(d)];
    if (j == null || d.getTime() < tday) { bad++; return; }
    const p = ate.people[c.p], arr = slotArr(p, c.s), key = G.ateKey(p.name, G.isoDay(d), c.s);
    const before = G.ateText(arr[j]);
    if (prev) { const pj = prevJ(d); if (pj == null) { bad++; return; } text = G.ateText(arr[pj]); }
    if (G.ateText(text ? G.parseLabel(text) : null) === before) return;   // 同じなら何もしない
    undoTouchAte();   // 元に戻す（Ctrl+Z）。変えるときだけ
    if (!(key in S.ateOrig)) S.ateOrig[key] = before;
    arr[j] = text ? G.parseLabel(text) : null;
    if (G.ateText(arr[j]) === S.ateOrig[key]) delete S.ateEdits[key]; else S.ateEdits[key] = { from: S.ateOrig[key] };
    n++;
  });
  if (bad) flash(`過ぎた日（しま模様）・表の外の ${bad} マスは変えられません。今日から先の日を選んでください`);
  S.staff = G.staffByRow(ateData());
  renderAte(); updTrial();
}
document.addEventListener('mousedown', e => {
  const td = e.target.closest('#ateBody td.ac'); if (!td) return;
  const c = { p: +td.dataset.p, s: +td.dataset.s, d: +td.dataset.d };
  if (e.shiftKey && S.ateSel) S.ateSelEnd = c; else { S.ateSel = c; S.ateSelEnd = null; S.ateDrag = true; }
  paintAteSel(); renderAtePick(); e.preventDefault();
});
document.addEventListener('mouseover', e => {
  if (!S.ateDrag) return; const td = e.target.closest('#ateBody td.ac'); if (!td) return;
  S.ateSelEnd = { p: +td.dataset.p, s: +td.dataset.s, d: +td.dataset.d }; paintAteSel();
});
document.addEventListener('mouseup', () => { if (S.ateDrag) { S.ateDrag = false; renderAtePick(); } });
document.addEventListener('click', e => { const b = e.target.closest('#atePick [data-pick]'); if (b) applyAte(b.dataset.pick); else if (e.target.closest('#atePick [data-ateprev]')) applyAte('', true); });

/* ---------- ④ 管理表印刷（班ごとの掲示用・1 週間） ----------
   月曜に各班へ渡して、その週の計画を達成するための紙。
   左の枠に「受注数」「その月の計画」「先週までの実績（その月の累計）」「今週の計画」を出し、日ごとの実績・累計実績は現場で手書き。
   その月の計画は管理表の「月の着地」と同じ数（今日までは実績、明日からは計画）。遅れて入れ直した計画や挽回を二重に数えないため。
   最後の列は備考（上で達成・未達に〇、下に理由）。
   その月＝週の木曜がある月（月をまたぐ週は、日が多いほうの月）。 */
function kpMonday(d) { d = G.day0(d); return G.addDays(d, -((d.getDay() + 6) % 7)); }
function renderKp() {
  const K = S.K || S.xl, box = $('kpArea');
  if (!K) { box.innerHTML = ''; return; }
  if (!$('kpHan').options.length) $('kpHan').innerHTML = '<option value="">すべての班</option>' + G.HAN_ORDER.map(h => `<option>${esc(h)}</option>`).join('');
  /* 開始日は月曜にそろえる。最初は今週の月曜（土・日に開いたときは次の月曜） */
  if (!$('kpStart').value) { const t = G.day0(S.today), dw = t.getDay(); $('kpStart').value = G.isoDay(dw === 0 || dw === 6 ? kpMonday(G.addDays(t, 7)) : kpMonday(t)); }
  const mon = kpMonday(G.fromIso($('kpStart').value)); if (G.isoDay(mon) !== $('kpStart').value) $('kpStart').value = G.isoDay(mon);
  const han = $('kpHan').value, kIdx = {}; K.dates.forEach((d, j) => { kIdx[G.isoDay(d)] = j; });
  /* 月曜から日曜までの 7 日。休みの日は、計画・実績があるときだけ出す（土曜出勤など） */
  const ds = [];
  for (let i = 0; i < 7; i++) { const ki = kIdx[G.isoDay(G.addDays(mon, i))]; if (ki != null && (!K.off[ki] || K.rows.some(r => r.plan[ki] > 0 || r.act[ki] > 0))) ds.push(ki); }
  const thu = G.addDays(mon, 3), mo = { y: thu.getFullYear(), m: thu.getMonth() + 1 };
  const inMo = d => d.getFullYear() === mo.y && d.getMonth() + 1 === mo.m;
  let idx = K.rows.map((r, i) => i).filter(i => {
    const r = K.rows[i]; if (!r.proc || /終了/.test(r.state)) return false;
    if (han && G.norm(r.han) !== G.norm(han)) return false;
    return ds.some(j => r.plan[j] || r.act[j]);
  });
  idx = G.sortByHan(K.rows, idx);
  const t0 = G.day0(S.today).getTime(), past = j => K.dates[j].getTime() < t0, cls = j => past(j) ? ' pd' : K.dates[j].getTime() === t0 ? ' td' : ' fd';
  const allPast = ds.length && ds.every(past), monT0 = mon.getTime(), mo1 = new Date(mo.y, mo.m - 1, 1).getTime();
  const bi = G.baseIndex(K.dates, S.today), tI = G.isoDay(G.day0(S.today)); let ti = K.dates.findIndex(d => G.isoDay(d) === tI); if (ti < 0) ti = null;
  let h = `<div class="fvHead"><h2>管理表印刷（1週間）　${esc(han || 'すべての班')}</h2><div class="lbl">${ds.length ? mdS(K.dates[ds[0]]) + '〜' + mdS(K.dates[ds[ds.length - 1]]) : ''}　${mo.m}月の計画を達成するために、毎日の実績と累計実績を記入。週の終わりに備考へ理由を書く</div></div>
    <table class="kp kpW"><thead><tr><th>会社名</th><th>機種</th><th>班</th><th>工程</th><th class="kpF">受注数</th><th class="kpF">${mo.m}月の<br>計画</th><th class="kpF">先週までの<br>実績（${mo.m}月）</th><th class="kpF kpWk">今週の<br>計画</th><th>区分</th>${ds.map(j => `<th class="${cls(j)}">${mdS(K.dates[j])}<br>${WD[K.dates[j].getDay()]}${past(j) ? '・済' : K.dates[j].getTime() === t0 ? '・今日' : ''}</th>`).join('')}<th class="kpS">週の計</th><th class="kpR">備考（達成・未達に✓、下に理由）</th></tr></thead>`;
  let prevHan = null;
  idx.forEach(i => {
    const r = K.rows[i], top = prevHan !== r.han ? ' hanTop' : ''; prevHan = r.han;
    const v = x => x ? fmt(x) : '';
    /* その月の計画＝管理表の月の着地（今日までは実績、明日からは計画）。計画のマスをそのまま足すと、
       遅れて後ろに入れ直した分や挽回が二重になり、受注数より多くなることがある */
    const mPlan = G.rowCalc(r, K.dates, bi, mo, ti).mLand;
    let prev = 0, before = 0;
    K.dates.forEach((d, j) => { const t = d.getTime(); if (t < mo1) before += r.act[j] || 0; else if (inMo(d) && t < monT0) prev += r.act[j] || 0; });
    const over = r.order != null && mPlan > r.order - (r.before || 0) - before;
    /* 日ごとの累計実績（その月の分）：先週までの実績から積み上げる */
    let run = prev; const cu = {};
    ds.forEach(j => { if (inMo(K.dates[j])) run += r.act[j] || 0; cu[j] = run; });
    const wPlan = ds.reduce((s, j) => s + (r.plan[j] || 0), 0), wAct = ds.reduce((s, j) => s + (r.act[j] || 0), 0);
    /* 1 工程の 3 行はページの途中で切らない */
    h += `<tbody class="kpG"><tr class="kpP${top}"><td rowspan="3">${esc(r.co)}</td><td rowspan="3">${esc(r.model)}</td><td rowspan="3">${esc(r.han)}</td><td rowspan="3">${esc(r.proc)}</td>`
      + `<td rowspan="3" class="n kpF">${r.order != null ? fmt(r.order) : ''}</td><td rowspan="3" class="n kpF${over ? ' kpOver' : ''}"${over ? ' title="受注数（残り）より多い計画が入っています"' : ''}>${fmt(mPlan)}${over ? '<small>受注より多い</small>' : ''}</td><td rowspan="3" class="n kpF">${fmt(prev)}</td><td rowspan="3" class="n kpF kpWk">${fmt(wPlan)}</td>`
      + `<td>計画</td>${ds.map(j => `<td class="n${cls(j)}">${v(r.plan[j])}</td>`).join('')}<td class="n kpS">${fmt(wPlan)}</td>`
      + `<td rowspan="3" class="kpR"><div class="kpMark"><span>□ 達成</span><span>□ 未達</span></div><div class="kpWhy">理由：</div></td></tr>`;
    h += `<tr class="kpA"><td>実績</td>${ds.map(j => past(j) ? `<td class="n pd${(r.act[j] || 0) < (r.plan[j] || 0) ? ' short' : ''}">${r.plan[j] || r.act[j] ? fmt(r.act[j] || 0) : ''}</td>` : `<td class="${cls(j)}"></td>`).join('')}<td class="n kpS">${allPast ? fmt(wAct) : ''}</td></tr>`;
    h += `<tr class="kpC"><td>累計実績</td>${ds.map(j => past(j) ? `<td class="n pd">${fmt(cu[j])}</td>` : `<td class="${cls(j)}"></td>`).join('')}<td class="n kpS">${allPast ? fmt(cu[ds[ds.length - 1]]) : ''}</td></tr></tbody>`;
  });
  h += '</table>';
  if (!idx.length) h += '<div class="sub" style="padding:10px">この週に計画がある工程はありません。</div>';
  box.innerHTML = h;
}

/* ---------- ⑤ 月次サマリ ---------- */
function renderMs() {
  const K = S.K || S.xl, box = $('msArea'); if (!K) { box.innerHTML = ''; return; }
  if (!$('msMonth').options.length) $('msMonth').innerHTML = $('fMonth').innerHTML;
  const v = ($('msMonth').value || '').split('-'), mo = { y: +v[0], m: +v[1] };
  const bi = G.baseIndex(K.dates, S.today), list = G.monthSummary(K, mo, bi);
  const fy = mo.m >= 4 ? mo.y : mo.y - 1, mons = []; for (let i = 0; i < 12; i++) mons.push(((3 + i) % 12) + 1);
  const sum = k => list.reduce((s, g) => s + (g[k] || 0), 0);
  let h = `<table class="kg ms"><thead><tr><th>会社名</th><th>機種</th><th>仕様</th><th>受注数</th><th>${mo.m}月 計画<small>着地</small></th><th>${mo.m}月 実績</th><th>差</th><th>${mo.m}月 目標</th><th>翌月 計画</th><th>翌月 目標</th><th>完成累計</th><th>受注残</th>${mons.map(m => `<th>${m}月</th>`).join('')}</tr></thead><tbody>`;
  list.forEach(g => { h += `<tr><td>${esc(g.co)}</td><td>${esc(g.model)}</td><td>${esc(g.spec)}</td><td class="n">${fmt(g.order)}</td><td class="n">${fmt(g.plan)}</td><td class="n">${fmt(g.act)}</td><td class="n${g.diff < 0 ? ' neg' : ''}">${fmt(g.diff)}</td><td class="n">${fmt(g.tgt)}</td><td class="n">${fmt(g.nplan)}</td><td class="n">${fmt(g.ntgt)}</td><td class="n">${fmt(g.done)}</td><td class="n">${fmt(g.rest)}</td>${g.months.map(x => `<td class="n">${x ? fmt(x) : ''}</td>`).join('')}</tr>`; });
  h += `<tr class="tot"><td colspan="3">合計</td><td class="n">${fmt(sum('order'))}</td><td class="n">${fmt(sum('plan'))}</td><td class="n">${fmt(sum('act'))}</td><td class="n">${fmt(sum('diff'))}</td><td class="n">${fmt(sum('tgt'))}</td><td class="n">${fmt(sum('nplan'))}</td><td class="n">${fmt(sum('ntgt'))}</td><td class="n">${fmt(sum('done'))}</td><td class="n">${fmt(sum('rest'))}</td>${mons.map((m, i) => `<td class="n">${fmt(list.reduce((s, g) => s + g.months[i], 0))}</td>`).join('')}</tr>`;
  h += '</tbody></table>';
  box.innerHTML = list.length ? h : '<div class="sub" style="padding:14px">完組の行がありません。</div>';
  $('msNote').textContent = `完組＝完成台数（終了した行は除く）。月ごとの列は ${fy}年度の完組の計画。管理表の数字から計算しています（Excel の月次サマリと同じ考え）。`;
}

/* ---------- ⑥ マスタ・営業（Excel の表のまま入れる） ----------
   保存先：SharedMasters の gse_tabs.json（人員・案件マスタ・工程一覧・中長期販売計画・〇〇 2026年度）
   今は Excel の数式で出していた欄（灰色）は Excel の計算結果を表示（入れられない）。本番までに HTML の計算に置き換える */
const TAB_SHEETS = ['人員', '案件マスタ', '工程一覧', '中長期販売計画', '〇〇 2026年度'];
/* 画面での並び（ふだん触るのは 案件マスタ・人員。案件サマリと工程一覧は自動で出る） */
const TAB_VIEW = [['販売計画', '販売計画（案件を月に割り当てる）'], ['案件サマリ', '案件サマリ（見るだけ・自動）'], ['案件マスタ', '案件マスタ（営業が入れる）'], ['人員', '人員マスタ（工場が入れる）'], ['〇〇 2026年度', '〇〇 2026年度（営業の販売計画）'], ['中長期販売計画', '中長期販売計画'], ['工程一覧', '工程一覧（見るだけ・自動）']];
const TFILE = 'gse_tabs.json';
function sheetSnap(ws) {
  if (!ws || !ws['!ref']) return null;
  const R = XLSX.utils.decode_range(ws['!ref']), cells = {}, hc = [], hr = [];
  (ws['!cols'] || []).forEach((c, i) => { if (c && c.hidden) hc.push(i); });
  (ws['!rows'] || []).forEach((r, i) => { if (r && r.hidden) hr.push(i); });
  for (let r = R.s.r; r <= R.e.r; r++) for (let c = R.s.c; c <= R.e.c; c++) {
    const a = XLSX.utils.encode_cell({ r, c }), x = ws[a]; if (!x) continue;
    const t = x.w != null ? String(x.w) : (x.v == null ? '' : String(x.v));
    if (t === '' && !x.f) continue;
    /* t＝見えている文字、v＝値（計算に使う）、f＝式（HTML で計算し直す）、z＝数字の書式 */
    const o = { t };
    if (x.v != null && x.v !== '' && x.v !== t) o.v = x.v;
    if (x.f) o.f = '=' + x.f.replace(/_xlfn\.|_xlws\./g, '');
    if (x.z && x.z !== 'General') o.z = x.z;
    if (x.s && x.s.patternType === 'solid' && x.s.fgColor && x.s.fgColor.rgb && !/^F{6}$/i.test(x.s.fgColor.rgb)) o.bg = x.s.fgColor.rgb.slice(-6);
    cells[a] = o;
  }
  /* Excel のように見せるため：色の付いた空のマス、結合したマス、列の幅も残す */
  for (const a of Object.keys(ws)) { if (a[0] === '!' || cells[a]) continue; const x = ws[a]; if (x && x.s && x.s.patternType === 'solid' && x.s.fgColor && x.s.fgColor.rgb && !/^F{6}$/i.test(x.s.fgColor.rgb)) cells[a] = { t: '', bg: x.s.fgColor.rgb.slice(-6) }; }
  const merges = (ws['!merges'] || []).map(m => XLSX.utils.encode_range(m));
  const widths = (ws['!cols'] || []).map(c => c && (c.wpx || (c.wch ? c.wch * 7 : null)) || null);
  return { ref: ws['!ref'], cells, hc, hr, merges, widths };
}
function tabsFromWb() { const o = {}; if (S.wb) TAB_SHEETS.forEach(n => { const s = sheetSnap(S.wb.Sheets[n]); if (s) o[n] = s; }); return o; }
async function loadTabs() {
  if (S.sample) return;
  const d = await smDrive();
  try {
    await retry(async () => {
      const m = await gget(`/drives/${d}/root:/${TFILE}?$select=eTag,lastModifiedDateTime`);
      S.tj = { etag: m.eTag, at: m.lastModifiedDateTime, js: await gget(`/drives/${d}/root:/${TFILE}:/content`) };
    });
  } catch (e) { if (/404/.test(e.message)) S.tj = null; else { S.tjFail = true; S.errs.push('マスタの保存ファイルを読めませんでした：' + e.message + '（右上の「読み直す」を押してください）'); } }
}
async function putTabs(js, etag) {
  const d = await smDrive();
  const h = { Authorization: 'Bearer ' + await token(WSCOPES), 'Content-Type': 'application/json' };
  if (etag) h['If-Match'] = etag; else h['If-None-Match'] = '*';
  const r = await fetch(`https://graph.microsoft.com/v1.0/drives/${d}/root:/${TFILE}:/content`, { method: 'PUT', headers: h, body: JSON.stringify(js) });
  if (r.status === 412 || r.status === 409) { const er = new Error('ほかの人が先に保存しました。「読み直す」を押してから、もう一度入れてください'); er.conflict = true; throw er; }
  if (!r.ok) throw new Error('HTTP ' + r.status);
}
/* マスタの保存していない入力を覚えて、最新を読み直したあとにつなぎ直す（同じマスをほかの人も直していたら、ほかの人の値のまま） */
function tabsSnap() { return Object.keys(S.tbEdits || {}).map(k => ({ k, from: S.tbEdits[k].from, to: S.tbEdits[k].to })); }
function tabsApply(list) {
  const clash = []; S.tbEdits = {}; S.tbOrig = {}; if (!S.tj) return clash;
  list.forEach(m => {
    const [n, a] = m.k.split('!'), sh = S.tj.js.sheets[n]; if (!sh) return;
    const cur = sh.cells[a] ? sh.cells[a].t : '';
    if (cur === m.to) return;
    if (cur !== m.from) { clash.push(`${n} ${a}：ほかの人 ${cur || '空'}／あなた ${m.to || '空'}`); return; }
    const v = m.to; if (v === '') delete sh.cells[a]; else { const x = Number(String(v).replace(/,/g, '')); sh.cells[a] = String(v).trim() !== '' && isFinite(x) ? { t: v, v: x } : { t: v }; }
    S.tbOrig[m.k] = cur; S.tbEdits[m.k] = { from: cur, to: v };
  });
  S.tcalc = null;
  return clash;
}
/* Excel から同期：Excel の今の表にする。HTML で入れたマスは、Excel 側のそのマスが変わっていなければ残す */
function syncTabs(prevJs) {
  const xl = tabsFromWb(), edited = (prevJs && prevJs.edited) || {}, outE = {}, sheets = {};
  Object.keys(xl).forEach(n => {
    const s = JSON.parse(JSON.stringify(xl[n])), ps = prevJs && prevJs.sheets && prevJs.sheets[n];
    Object.keys(edited).forEach(k => {
      const [sn, a] = k.split('!'); if (sn !== n) return;
      const e = edited[k], cur = s.cells[a] ? s.cells[a].t : '';
      if (cur !== e.xl || !ps) return;
      const pv = ps.cells[a] ? ps.cells[a].t : '';
      if (pv === '') delete s.cells[a]; else s.cells[a] = Object.assign({}, ps.cells[a]);
      outE[k] = e;
    });
    sheets[n] = s;
  });
  return { kind: 'gse_tabs', version: 1, sheets, edited: outE, xlAt: S.xlMeta && S.xlMeta.lastModifiedDateTime || null, log: (prevJs && prevJs.log || []).slice(-3000) };
}
function curTabs() { return S.src === 'html' ? (S.tj && S.tj.js) : { sheets: tabsFromWb() }; }
function renderTabs() { renderTabs0(); if (TG.a) tgPaint(); stickyHeads($('tbBody')); }
/* 表の見出しが 2 段以上でも、全部の段を上に固定する（段ごとに高さを測って重ねる） */
function stickyHeads(root) {
  if (!root) return;
  root.querySelectorAll('table.mf thead, table.as thead, table.alc thead').forEach(th => { let top = 0; [...th.rows].forEach(tr => { [...tr.cells].forEach(c => { c.style.position = 'sticky'; c.style.top = top + 'px'; c.style.zIndex = 6; }); top += tr.getBoundingClientRect().height; }); });
}
function renderTabs0() {
  const box = $('tbBody'), js = curTabs(), name = S.tbName || '案件マスタ';
  $('tbFy').hidden = name !== '案件サマリ' && name !== '販売計画';
  $('tbLegend').hidden = name === '案件サマリ' || name === '工程一覧';
  $('tbTitle').textContent = (TAB_VIEW.find(n => n[0] === name) || [0, name])[1];
  if (name === '案件サマリ') { renderAnkenSum(); return; }
  const edit = S.src === 'html' && !!S.tj && !S.sample;
  $('tbSync').hidden = S.src !== 'html' || !S.wb || S.sample || (!S.tj && S.tjFail);
  $('tbSync').textContent = S.tj ? 'Excel から同期' : 'Excel から作成';
  $('tbSave').hidden = !edit; $('tbSave').disabled = !Object.keys(S.tbEdits).length;
  if (name === '販売計画') { $('tbSync').hidden = true; renderSalesPlan(edit); return; }
  $('tbInfo').textContent = S.src !== 'html' ? '見るだけ' : '';   // 細かい説明は出さない
  /* 工程一覧は管理表から作る（Excel では管理表の行を並べた一覧。HTML では今の管理表から出す） */
  if (name === '工程一覧' && S.src === 'html' && S.K) {
    const rows = G.sortByHan(S.K.rows, S.K.rows.map((r, i) => i)).map(i => S.K.rows[i]).filter(r => r.proc);
    box.innerHTML = '<table class="kg xt tb"><thead><tr><th>会社名</th><th>機種</th><th>仕様</th><th>班</th><th>工程</th><th>状態</th><th>ID（当て込み用）</th></tr></thead><tbody>' +
      rows.map(r => `<tr><td>${esc(r.co)}</td><td>${esc(r.model)}</td><td>${esc(r.spec)}</td><td>${esc(r.han)}</td><td>${esc(r.proc)}</td><td>${esc(r.state)}</td><td class="fm">${esc(G.labelOf(r))}</td></tr>`).join('') + '</tbody></table>';
    return;
  }
  const sh = js && js.sheets && js.sheets[name];
  if (!sh) { box.innerHTML = '<div class="sub" style="padding:14px">表がありません。</div>'; return; }
  if (FORM_VIEW[name]) { box.innerHTML = FORM_VIEW[name](sh, js, edit, name); return; }
  const R = XLSX.utils.decode_range(sh.ref), hc = new Set(sh.hc), hr = new Set(sh.hr);
  let lastR = R.s.r, lastC = R.s.c;
  Object.keys(sh.cells).forEach(a => { const p = XLSX.utils.decode_cell(a); if (sh.cells[a].t !== '') { lastR = Math.max(lastR, p.r); lastC = Math.max(lastC, p.c); } });
  lastR = Math.min(lastR + 5, R.e.r + 50);
  const cols = []; for (let c = R.s.c; c <= Math.min(lastC + 1, 160); c++) if (!hc.has(c)) cols.push(c);
  /* 結合したマス：左上に colspan/rowspan、ほかは出さない */
  const span = {}, covered = new Set();
  (sh.merges || []).forEach(m => { const rg = XLSX.utils.decode_range(m); let cs = 0, rs = 0; for (let c = rg.s.c; c <= rg.e.c; c++) if (!hc.has(c)) cs++; for (let r = rg.s.r; r <= rg.e.r; r++) if (!hr.has(r)) rs++; span[XLSX.utils.encode_cell(rg.s)] = { cs, rs }; for (let r = rg.s.r; r <= rg.e.r; r++) for (let c = rg.s.c; c <= rg.e.c; c++) if (r !== rg.s.r || c !== rg.s.c) covered.add(XLSX.utils.encode_cell({ r, c })); });
  const wd = c => { const w = sh.widths && sh.widths[c]; return w ? Math.max(28, Math.min(260, Math.round(w * 0.55))) : 64; };
  let h = '<table class="kg xt tb xl"><colgroup><col style="width:40px">' + cols.map(c => `<col style="width:${wd(c)}px">`).join('') + '</colgroup><thead><tr><th class="fx" style="left:0">行</th>' + cols.map(c => `<th>${XLSX.utils.encode_col(c)}</th>`).join('') + '</tr></thead><tbody>';
  for (let r = R.s.r; r <= Math.min(lastR, 1500); r++) {
    if (hr.has(r)) continue;
    h += `<tr><td class="fx" style="left:0;text-align:right;color:var(--sub)">${r + 1}</td>`;
    cols.forEach(c => {
      const a = XLSX.utils.encode_cell({ r, c }), x = sh.cells[a], f = x && x.f;
      if (covered.has(a)) return;
      const sp = span[a], spa = sp ? `${sp.cs > 1 ? ` colspan="${sp.cs}"` : ''}${sp.rs > 1 ? ` rowspan="${sp.rs}"` : ''}` : '';
      const bg = x && x.bg ? ` style="background:#${x.bg}"` : '';
      const chg = S.tbEdits[name + '!' + a] ? ' chgd' : '', hin = js.edited && js.edited[name + '!' + a] ? ' hin' : '';
      let txt = x ? x.t : '', st = '';
      if (f && S.src === 'html' && typeof f === 'string') { const r2 = tabCellValue(name, a, x); txt = r2.t; st = r2.stale ? ' stale' : ''; }
      h += `<td class="${f ? 'fm' : (edit ? 'ed' : '')}${chg}${hin}${st}${typeof (x && x.v) === 'number' || (f && /^[\d,.\-%]+$/.test(txt)) ? ' num' : ''}" data-a="${a}"${spa}${bg}${st ? ' title="この式は HTML では計算できないので、Excel の最後の値を出しています"' : ''}>${esc(txt)}</td>`;
    });
    h += '</tr>';
  }
  box.innerHTML = h + '</tbody></table>';
}
/* ---------- 案件マスタ・人員マスタは、入れやすい表にして出す（中身は Excel と同じマス） ----------
   白いマス＝入れる（ダブルクリック → Enter）。灰色＝計算で出る。 */
function fCell(name, sh, js, a, edit, o) {
  o = o || {};
  const x = sh.cells[a], f = x && x.f;
  let txt = x ? x.t : '', st = '';
  if (f && S.src === 'html' && typeof f === 'string') { const r2 = tabCellValue(name, a, x); txt = r2.t; st = r2.stale ? ' stale' : ''; }
  if (o.show) { const s2 = sh.cells[o.show]; txt = s2 && s2.f && S.src === 'html' ? tabCellValue(name, o.show, s2).t : (s2 ? s2.t : ''); }
  const chg = S.tbEdits[name + '!' + a] ? ' chgd' : '', hin = js.edited && js.edited[name + '!' + a] ? ' hin' : '';
  const cls = (f ? 'fm' : (edit ? 'ed' : '')) + chg + hin + st + (o.num ? ' num' : '') + (o.cls ? ' ' + o.cls : '');
  const tip = o.tip || (String(txt).length > 8 ? txt : '');
  return `<td class="${cls}" data-a="${a}"${tip ? ` title="${esc(tip)}"` : ''}>${esc(txt)}</td>`;
}
function fLastRow(sh, col, from) { let n = from - 1; Object.keys(sh.cells).forEach(a => { const p = XLSX.utils.decode_cell(a); if (XLSX.utils.encode_col(p.c) === col && p.r + 1 >= from && sh.cells[a].t !== '') n = Math.max(n, p.r + 1); }); return n; }
/* 案件番号：案件マスタの AW 列（空いている列）。会社名が入った行に自動で 1, 2, 3 … と振る（保存で確定） */
const ANKEN_NO_COL = 'AW', ANKEN_NO_C = 48, ANKEN_ST_COL = 'AX';   // AX：ステータス（受注／未受注）
document.addEventListener('change', e => { const s = e.target.closest && e.target.closest('select[data-stt]'); if (!s) return; tgSet(s.dataset.stt, s.value, '案件マスタ'); renderTabs(); updTrial(); });
function autoAnkenNo() {
  const sh = S.tj && S.tj.js.sheets['案件マスタ']; if (!sh || S.src !== 'html' || S.sample) return 0;
  const tx = a => sh.cells[a] ? String(sh.cells[a].t == null ? '' : sh.cells[a].t).trim() : '';
  let max = 0; for (let r = 5; r <= 104; r++) { const m = /^(\d+)$/.exec(tx(ANKEN_NO_COL + r)); if (m) max = Math.max(max, +m[1]); }
  let n = 0;
  for (let r = 5; r <= 104; r++) if ((tx('A' + r) || tx('B' + r)) && !tx(ANKEN_NO_COL + r)) { tgSet(ANKEN_NO_COL + r, String(++max), '案件マスタ'); n++; }
  /* ステータスが空の案件は「受注」（12/9 時点で入っている案件はすべて受注） */
  for (let r = 5; r <= 104; r++) if ((tx('A' + r) || tx('B' + r)) && !tx(ANKEN_ST_COL + r)) { tgSet(ANKEN_ST_COL + r, '受注', '案件マスタ'); n++; }
  if (!sh.cells[ANKEN_NO_COL + '4']) sh.cells[ANKEN_NO_COL + '4'] = { t: '案件番号' };
  return n;
}
const FORM_VIEW = {
  '案件マスタ'(sh, js, edit, name) {
    const R = XLSX.utils.decode_range(sh.ref), last = Math.min(fLastRow(sh, 'A', 5) + 5, R.e.r + 1);
    if (edit && autoAnkenNo()) setTimeout(() => { updTrial(); flash('案件番号・ステータスを付けました（「マスタを保存」で確定）'); }, 0);
    const NO = [[ANKEN_NO_COL, '案件番号', 70]];
    const IN = [['A', '会社名', 110], ['B', '機種・商品', 110], ['C', '仕様', 70], ['D', '受注数', 60, 1], ['E', '希望納期', 90], ['F', '備考', 140]];
    const CALC = [['H', '完成数', 60, 1], ['I', '受注残', 60, 1], ['J', '判定', 190]];
    const LINK = [['G', '管理表での名前', 120], ['K', '販売計画の客先', 100], ['L', '販売計画の製品', 110]];
    const mon = []; for (let c = XLSX.utils.decode_col('Y'); c <= XLSX.utils.decode_col('AJ'); c++) {
      const man = XLSX.utils.encode_col(c), show = XLSX.utils.encode_col(c + 12), hd = sh.cells[man + '4'];
      const d = hd && hd.v ? new Date(Math.round((hd.v - 25569) * 864e5)) : null;
      mon.push([man, d ? (d.getMonth() + 1) + '月' : man, show]);
    }
    /* 並べ替え（見出しを押す）と絞り込み（会社名・機種・仕様・希望納期）。表示の順を変えるだけで、マスタの行は動かさない */
    const SORTABLE = { A: 1, B: 1, C: 1, D: 1, E: 1 }, so = S.amS || { k: '', d: 1 };
    const arrow = k => so.k === k ? (so.d > 0 ? ' ▲' : ' ▼') : '';
    const hd = l => l.map(c => SORTABLE[c[0]] ? `<th style="min-width:${c[2]}px;cursor:pointer" data-amsort="${c[0]}" title="押すと並べ替え（もう一度で逆順）">${c[1]}${arrow(c[0])}</th>` : `<th style="min-width:${c[2]}px">${c[1]}</th>`).join('');
    /* ひも付け・月目標はふだん隠す（Excel の計算に使う欄。売上の月目標は「2026年度計画」と同じ数）。チェックで出す */
    const more = !!S.amMore; if (!more) { LINK.length = 0; mon.length = 0; }
    const cg = '<colgroup>' + [...IN, ...CALC, ...LINK].map(c => `<col style="width:${c[2]}px">`).join('') + mon.map(() => '<col style="width:46px">').join('') + '</colgroup>';
    const tw = [...IN, ...CALC, ...LINK].reduce((s, c) => s + c[2], 0) + mon.length * 46;
    const tx = a => { const x = sh.cells[a]; return x ? String(x.t == null ? '' : x.t).trim() : ''; };
    const filled = [], blank = []; for (let r = 5; r <= last; r++) (tx('A' + r) || tx('B' + r) ? filled : blank).push(r);
    const F = S.amF || (S.amF = { A: '', B: '', C: '', E: '' });
    const uniq = col => [...new Set(filled.filter(r => Object.keys(F).every(k => k === col || !F[k] || tx(k + r) === F[k])).map(r => tx(col + r)).filter(Boolean))].sort((x, y) => col === 'E' ? ((parseHope(x) || 0) - (parseHope(y) || 0)) : x.localeCompare(y, 'ja'));
    const sel = (col, lb) => `<select data-amf="${col}"><option value="">${lb}：すべて</option>${uniq(col).map(v => `<option${v === F[col] ? ' selected' : ''}>${esc(v)}</option>`).join('')}</select>`;
    let rows = filled.filter(r => Object.keys(F).every(k => !F[k] || tx(k + r) === F[k]));
    if (so.k) {
      const key = r => so.k === 'E' ? ((x => x ? x.getTime() : Infinity)(parseHope(sh.cells['E' + r] ? (sh.cells['E' + r].v != null ? sh.cells['E' + r].v : sh.cells['E' + r].t) : ''))) : so.k === 'D' || so.k === ANKEN_NO_COL ? (+tx(so.k + r) || 9e9) : tx(so.k + r);
      const no = r => +tx(ANKEN_NO_COL + r) || 9e9;
      rows.sort((x, y) => { const a = key(x), b = key(y); const c = typeof a === 'number' && typeof b === 'number' ? a - b : String(a).localeCompare(String(b), 'ja'); return (c * so.d) || (no(x) - no(y)); });
    }
    const filt = Object.keys(F).some(k => F[k]);
    rows = rows.concat(filt ? [] : blank);
    const bar = `<div class="mfBar amF">${sel('A', '会社名')}${sel('B', '機種')}${sel('C', '仕様')}${sel('E', '希望納期')}${filt || so.k ? '<button class="btn ghost" data-amclr>絞り込み・並べ替えをやめる</button>' : ''}${filt ? `<span class="sub">${rows.length} 件</span>` : ''}</div>`;
    let h = `<table class="kg xt tb mf" style="width:${tw + 110}px"><colgroup><col style="width:40px"><col style="width:70px"></colgroup>${cg}<thead><tr><th class="g" rowspan="2" title="案件番号（自動で付く）。押すと No 順" style="cursor:pointer" data-amsort="${ANKEN_NO_COL}">No${arrow(ANKEN_NO_COL)}</th><th class="g" rowspan="2" title="受注／未受注 を選ぶ">ステータス</th><th class="g" colspan="${IN.length}">基本（営業が入れる）</th><th class="g mfC" colspan="${CALC.length}">計算</th>${more ? '<th class="g" colspan="3">管理表・販売計画とのひも付け</th><th class="g mfM" colspan="12">月目標（空なら販売計画の台数。違うときだけ入れる）</th>' : ''}</tr>
      <tr>${hd(IN)}${hd(CALC)}${hd(LINK)}${mon.map(m => `<th style="min-width:44px">${m[1]}</th>`).join('')}</tr></thead><tbody>`;
    rows.forEach(r => {
      const stv = sh.cells[ANKEN_ST_COL + r] ? String(sh.cells[ANKEN_ST_COL + r].t) : '', stChg = S.tbEdits[name + '!' + ANKEN_ST_COL + r] ? ' chgd' : '';
      h += '<tr>' + fCell(name, sh, js, ANKEN_NO_COL + r, false, { cls: 'ankNo' }) + (edit && (sh.cells['A' + r] || sh.cells['B' + r]) ? `<td class="stc sts${stChg}"><select data-stt="${ANKEN_ST_COL + r}" class="${stv === '未受注' ? 'mi' : 'ju'}"><option${stv !== '未受注' ? ' selected' : ''}>受注</option><option${stv === '未受注' ? ' selected' : ''}>未受注</option></select></td>` : `<td class="stc ${stv === '未受注' ? 'mi' : 'ju'}">${esc(stv)}</td>`) + IN.map(c => fCell(name, sh, js, c[0] + r, edit, { num: c[3] })).join('') + CALC.map(c => fCell(name, sh, js, c[0] + r, edit, { num: c[3] })).join('') + LINK.map(c => fCell(name, sh, js, c[0] + r, edit)).join('');
      h += mon.map(m => { const man = sh.cells[m[0] + r]; return fCell(name, sh, js, m[0] + r, edit, { num: 1, show: m[2] + r, cls: man && man.t !== '' ? 'man' : 'auto', tip: man && man.t !== '' ? '手で入れた月目標（空にすると販売計画の台数）' : '販売計画の台数（選んで打つと手入力）' }); }).join('') + '</tr>';
    });
    return bar + `<div class="mfBar"><label><input type="checkbox" id="amMore"${more ? ' checked' : ''}> 管理表・販売計画とのひも付けと月目標も出す</label></div>` + h + '</tbody></table>';
  },
  /* 〇〇 2026年度（営業の販売計画）：上に予算のまとめ、下に客先・製品ごとの月の台数。金額の列は「金額も出す」で */
  '〇〇 2026年度'(sh, js, edit, name) {
    const C = XLSX.utils.decode_col, E = XLSX.utils.encode_col, tx = a => { const x = sh.cells[a]; return x ? String(x.t).trim() : ''; };
    const R = XLSX.utils.decode_range(sh.ref);
    let last = 20; for (let r = 20; r <= R.e.r + 1; r++) if (tx('A' + r) || tx('B' + r) || tx('C' + r)) last = r;
    const BASE = [['A', '区分', 80], ['B', '客先', 110], ['C', '製品', 120], ['D', '仕向地', 70], ['E', '単価', 85, 1], ['F', 'ロット', 50, 1], ['G', '納期他', 110]];
    /* 18 行目の見出し（4月・上期計 など）と 19 行目（台数・合計・金額）から列の組を作る */
    const grp = []; for (let c = C('H'); c <= C('AN'); c++) {
      const top = tx(E(c) + '18'), sub = tx(E(c) + '19'); if (!top) continue;
      if (sub === '台数') grp.push({ lb: top, q: E(c), m: E(c + 1), sum: /計/.test(top) }); else grp.push({ lb: top, m: E(c), avg: true });
    }
    const money = !!S.mfMoney, shown = grp.filter(g => money || !g.avg);
    const colsOf = g => g.q ? (money || g.sum ? [['q', g.q], ['m', g.m]] : [['q', g.q]]) : [['m', g.m]];
    const cg = BASE.map(c => `<col style="width:${c[2]}px">`).join('') + shown.map(g => colsOf(g).map(x => `<col style="width:${x[0] === 'q' ? 46 : 96}px">`).join('')).join('');
    const tw = BASE.reduce((s, c) => s + c[2], 0) + shown.reduce((s, g) => s + colsOf(g).reduce((s2, x) => s2 + (x[0] === 'q' ? 46 : 96), 0), 0);
    /* 予算のまとめ（A4:B15） */
    let top = '<table class="kg xt tb mf" style="width:420px;margin-bottom:12px"><colgroup><col style="width:220px"><col style="width:200px"></colgroup><tbody>';
    for (let r = 4; r <= 15; r++) if (tx('A' + r) || tx('B' + r)) top += `<tr><td class="${r === 4 ? 'mfH' : ''}">${esc(tx('A' + r).replace(/\s+/g, ' '))}</td>${fCell(name, sh, js, 'B' + r, edit, { num: 1 })}</tr>`;
    top += '</tbody></table>';
    let h = `<div class="mfBar"><label><input type="checkbox" id="mfMoney"${money ? ' checked' : ''}> 月ごとの金額も出す</label></div>${top}
      <table class="kg xt tb mf" style="width:${tw}px"><colgroup>${cg}</colgroup><thead><tr><th class="g" colspan="${BASE.length}">客先・製品</th>${shown.map(g => `<th class="g ${g.sum ? 'mfC' : 'mfM'}" colspan="${colsOf(g).length}">${esc(g.lb)}</th>`).join('')}</tr>
      <tr>${BASE.map(c => `<th>${c[1]}</th>`).join('')}${shown.map(g => colsOf(g).map(x => `<th>${x[0] === 'q' ? '台数' : '金額'}</th>`).join('')).join('')}</tr></thead><tbody>`;
    for (let r = 20; r <= Math.min(last + 3, R.e.r + 1); r++) {
      const sec = tx('A' + r) && !tx('B' + r) && !tx('C' + r);
      h += `<tr${sec ? ' class="mfSec"' : ''}>` + BASE.map(c => fCell(name, sh, js, c[0] + r, edit, { num: c[3] })).join('') + shown.map(g => colsOf(g).map(x => fCell(name, sh, js, x[1] + r, edit, { num: 1, cls: g.sum ? 'mfSum' : '' })).join('')).join('') + '</tr>';
    }
    return h + '</tbody></table>';
  },
  '人員'(sh, js, edit, name) {
    const R = XLSX.utils.decode_range(sh.ref), last = Math.min(fLastRow(sh, 'A', 2) + 5, R.e.r + 1), lastH = fLastRow(sh, 'H', 2);
    const P = [['A', '氏名', 90], ['B', '所属班', 90], ['C', '在籍開始', 85], ['D', '在籍終了', 85], ['E', '区分', 60], ['F', '備考', 140]];
    const H = [['H', '班', 90], ['I', '必要人員', 60, 1], ['J', '今の人数', 60, 1], ['K', '過不足', 55, 1], ['L', '募集状況', 130], ['M', 'うち派遣', 60, 1]];
    const tb = (cols, from, to) => `<table class="kg xt tb mf" style="width:${cols.reduce((s, c) => s + c[2], 0)}px"><colgroup>${cols.map(c => `<col style="width:${c[2]}px">`).join('')}</colgroup><thead><tr>${cols.map(c => `<th style="min-width:${c[2]}px">${c[1]}</th>`).join('')}</tr></thead><tbody>` +
      Array.from({ length: to - from + 1 }, (_, i) => '<tr>' + cols.map(c => fCell(name, sh, js, c[0] + (from + i), edit, { num: c[3] })).join('') + '</tr>').join('') + '</tbody></table>';
    return `<div style="display:flex;gap:18px;align-items:flex-start;flex-wrap:wrap"><div><b class="mfT">人</b>${tb(P, 2, last)}</div><div><b class="mfT">班ごとの人数</b>${tb(H, 2, Math.max(lastH, 2))}</div></div>`;
  }
};
/* 売上（SMILE）を読む：SharedMasters の 売上明細出力.csv（Shift_JIS）。この画面を開いている間は覚えておく */
async function loadSales() {
  const b = $('salesBtn'); if (b) { b.disabled = true; b.textContent = '売上を読んでいます…'; }
  try {
    const d = await smDrive();
    const buf = await gget(`/drives/${d}/root:/${encodeURIComponent('売上明細出力.csv')}:/content`, 'buf');
    let txt = new TextDecoder('shift_jis').decode(buf);
    if (!/年月度/.test(txt.slice(0, 2000))) txt = new TextDecoder('utf-8').decode(buf);
    S.sales = G.salesAggregate(txt);
    renderTabs();
  } catch (e) { flash('売上を読めませんでした：' + e.message); if (b) { b.disabled = false; b.textContent = '💴 売上（SMILE）も出す'; } }
}
document.addEventListener('click', e => {
  if (e.target.id === 'salesBtn') { loadSales(); return; }
  const f = e.target.closest('[data-salesfix]'); if (!f) return;
  if (S.src !== 'html' || !S.kj) { flash('ひも付けを直すときは「HTML で入れる」に切り替えます'); return; }
  const K = S.K, key = f.dataset.salesfix, cur = G.salesRule(f.dataset.co, f.dataset.model, (K.salesMap || {})[key]);
  const v = prompt(`「${f.dataset.co} ${f.dataset.model}」の売上のひも付け\n得意先（社名の一部）と品目コードを「 / 」で区切って入れてください（空にすると最初の決め方に戻す）`, `${cur.cust} / ${cur.code}`);
  if (v == null) return;
  K.salesMap = Object.assign({}, K.salesMap || {});
  if (!v.trim()) delete K.salesMap[key]; else { const p = v.split('/'); K.salesMap[key] = { cust: (p[0] || '').trim(), code: (p[1] || '').trim() }; }
  S.rowEdits['sales:' + key] = '売上のひも付け'; updTrial(); renderTabs();
});
/* ---------- マスタの表を Excel のように（管理表と同じ使い勝手）：押して選ぶ・なぞって範囲・Ctrl で離れたマスも・
   矢印で動く・そのまま打てば入力・Enter で下へ・Tab で右へ・Delete で消す・Ctrl+C／Ctrl+V・選んだマスの合計は下の真ん中 ---------- */
const TG = { a: null, b: null, ranges: [], drag: false };
function tgTables() { return [...document.querySelectorAll('#tbBody table')]; }
function tgCell(p) { const tb = tgTables()[p.t], tr = tb && tb.tBodies[0] && tb.tBodies[0].rows[p.r]; return tr ? tr.cells[p.c] : null; }
function tgPos(td) { const tr = td.parentElement, tb = td.closest('table'); if (!tr || !tb || !tb.tBodies[0] || tr.parentElement !== tb.tBodies[0]) return null; return { t: tgTables().indexOf(tb), r: tr.sectionRowIndex, c: td.cellIndex }; }
function tgCells() {
  const out = [], seen = new Set();
  const add = (a, b) => { if (!a || !b || a.t !== b.t) return; for (let r = Math.min(a.r, b.r); r <= Math.max(a.r, b.r); r++) for (let c = Math.min(a.c, b.c); c <= Math.max(a.c, b.c); c++) { const k = a.t + ':' + r + ':' + c; if (seen.has(k)) continue; seen.add(k); const td = tgCell({ t: a.t, r, c }); if (td && td.dataset.a) out.push(td); } };
  TG.ranges.forEach(x => add(x.a, x.b)); add(TG.a, TG.b || TG.a);
  return out;
}
function tgPaint() {
  document.querySelectorAll('#tbBody td.tsel,#tbBody td.trg').forEach(x => x.classList.remove('tsel', 'trg'));
  const cs = tgCells(); cs.forEach(td => td.classList.add('trg'));
  const a = TG.a && tgCell(TG.a); if (a) a.classList.add('tsel');
  const el = $('sumPill'); if (!el || S.tab !== 'tabs') return;
  if (cs.length < 2) { el.hidden = true; return; }
  let sum = 0, n = 0; cs.forEach(td => { const v = Number(String(td.textContent).replace(/[,円万]/g, '')); if (td.textContent.trim() !== '' && isFinite(v)) { sum += v; n++; } });
  el.innerHTML = `<span>${cs.length}マス</span><span>合計 <b>${fmt(Math.round(sum * 100) / 100)}</b></span><span class="pc">数のマス ${n}</span><button data-tgx title="選ぶのをやめる">×</button>`;
  el.hidden = false;
}
function tgSelect(p, keep) { TG.a = p; TG.b = null; if (!keep) TG.ranges = []; tgPaint(); const td = tgCell(p); if (td) td.scrollIntoView({ block: 'nearest', inline: 'nearest' }); }
function tgSheet() { return S.tbName || '案件マスタ'; }
function tgCanEdit(td) { return td && td.classList.contains('ed') && S.src === 'html' && S.tj && !S.sample; }
/* マスに値を入れる（Excel の表のマスと同じところに書く。保存は「マスタを保存」） */
S.tgUndo = []; let tgUndoCur = null;
function tgSet(a, v, name0) {
  const name = name0 || tgSheet(), sh = S.tj.js.sheets[name], cur = sh.cells[a] ? sh.cells[a].t : '', key = name + '!' + a;
  if (v === cur) return;
  /* Ctrl+Z 用：同じ操作で変えたマスはまとめて戻す */
  if (!tgUndoCur) { tgUndoCur = { cells: [], edits: JSON.stringify(S.tbEdits), orig: JSON.stringify(S.tbOrig) }; S.tgUndo.push(tgUndoCur); if (S.tgUndo.length > 50) S.tgUndo.shift(); setTimeout(() => { tgUndoCur = null; }, 0); }
  tgUndoCur.cells.push({ name, a, cell: sh.cells[a] ? Object.assign({}, sh.cells[a]) : null });
  if (!(key in S.tbOrig)) S.tbOrig[key] = cur;
  if (v === '') delete sh.cells[a]; else { const n = Number(String(v).replace(/,/g, '')); sh.cells[a] = String(v).trim() !== '' && isFinite(n) ? { t: v, v: n } : { t: v }; }
  S.tcalc = null;
  if (v === S.tbOrig[key]) delete S.tbEdits[key]; else S.tbEdits[key] = { from: S.tbOrig[key], to: v };
}
function tgEdit(td, init) {
  if (!tgCanEdit(td) || td.querySelector('input')) { if (!tgCanEdit(td) && td) flash(S.src !== 'html' ? '入れるときは「HTML で入れる」に切り替えます' : '灰色のマスは計算で出る欄なので入れられません'); return; }
  const a = td.dataset.a, sh = S.tj.js.sheets[tgSheet()], cur = sh.cells[a] ? sh.cells[a].t : '';
  const inp = document.createElement('input'); inp.value = init != null ? init : cur; td.textContent = ''; td.appendChild(inp); inp.focus();
  if (init == null) inp.select(); else inp.setSelectionRange(inp.value.length, inp.value.length);
  const done = (ok, move) => {
    if (!inp.isConnected) return; inp.onblur = null;
    if (ok) tgSet(a, inp.value);
    const p = TG.a; renderTabs(); updTrial && updTrial();
    if (p) tgSelect(move ? { t: p.t, r: Math.max(0, p.r + move[0]), c: Math.max(0, p.c + move[1]) } : p);
  };
  inp.onkeydown = ev => {
    if (ev.isComposing || ev.keyCode === 229) return;
    if (ev.key === 'Enter') { ev.preventDefault(); done(true, [ev.shiftKey ? -1 : 1, 0]); }
    else if (ev.key === 'Tab') { ev.preventDefault(); done(true, [0, ev.shiftKey ? -1 : 1]); }
    else if (ev.key === 'Escape') { ev.preventDefault(); done(false); }
    ev.stopPropagation();
  };
  inp.onblur = () => done(true);
}
document.addEventListener('mousedown', e => {
  const td = e.target.closest && e.target.closest('#tbBody td[data-a]'); if (!td || td.querySelector('input')) return;
  const p = tgPos(td); if (!p) return;
  if (e.shiftKey && TG.a) { TG.b = p; tgPaint(); }
  else if ((e.ctrlKey || e.metaKey) && TG.a) { TG.ranges.push({ a: TG.a, b: TG.b || TG.a }); TG.a = p; TG.b = null; tgPaint(); TG.drag = true; }
  else { tgSelect(p); TG.drag = true; }
  e.preventDefault();
});
document.addEventListener('mouseover', e => {
  if (!TG.drag) return; const td = e.target.closest && e.target.closest('#tbBody td[data-a]'); if (!td) return;
  const p = tgPos(td); if (p && TG.a && p.t === TG.a.t) { TG.b = p; tgPaint(); }
});
document.addEventListener('mouseup', () => { TG.drag = false; });
document.addEventListener('dblclick', e => { const td = e.target.closest && e.target.closest('#tbBody td[data-a]'); if (td) tgEdit(td, null); });
document.addEventListener('click', e => { if (e.target.closest('[data-tgx]')) { TG.a = null; TG.b = null; TG.ranges = []; tgPaint(); } });
document.addEventListener('keydown', e => {
  if (S.tab !== 'tabs' || !TG.a || e.isComposing) return;
  if (e.target.closest && e.target.closest('input,select,textarea')) return;
  const mv = { ArrowUp: [-1, 0], ArrowDown: [1, 0], ArrowLeft: [0, -1], ArrowRight: [0, 1], Enter: [1, 0], Tab: [0, 1] }[e.key];
  if (mv) {
    e.preventDefault(); const d = (e.key === 'Enter' || e.key === 'Tab') && e.shiftKey ? [-mv[0], -mv[1]] : mv;
    if (e.shiftKey && e.key.startsWith('Arrow')) { const b = TG.b || TG.a; const nb = { t: b.t, r: Math.max(0, b.r + d[0]), c: Math.max(0, b.c + d[1]) }; if (tgCell(nb)) { TG.b = nb; tgPaint(); } return; }
    const n = { t: TG.a.t, r: Math.max(0, TG.a.r + d[0]), c: Math.max(0, TG.a.c + d[1]) }; if (tgCell(n)) tgSelect(n); return;
  }
  if (e.key === 'F2') { e.preventDefault(); tgEdit(tgCell(TG.a), null); return; }
  if (e.key === 'Delete' || e.key === 'Backspace') {
    e.preventDefault(); const cs = tgCells().filter(tgCanEdit); if (!cs.length) return;
    cs.forEach(td => tgSet(td.dataset.a, '')); const p = TG.a; renderTabs(); tgSelect(p, true); return;
  }
  if ((e.ctrlKey || e.metaKey) && !e.shiftKey && (e.key === 'z' || e.key === 'Z')) {
    e.preventDefault(); const g = S.tgUndo.pop(); if (!g) { flash('戻せる操作がありません'); return; }
    g.cells.slice().reverse().forEach(x => { const sh = S.tj.js.sheets[x.name]; if (x.cell) sh.cells[x.a] = x.cell; else delete sh.cells[x.a]; });
    S.tbEdits = JSON.parse(g.edits); S.tbOrig = JSON.parse(g.orig); S.tcalc = null; renderTabs(); updTrial(); flash('ひとつ前に戻しました（Ctrl+Z）'); return;
  }
  if ((e.ctrlKey || e.metaKey) && e.key === 'c') {
    const cs = tgCells(); if (!cs.length) return; e.preventDefault();
    const rows = {}; cs.forEach(td => { const p = tgPos(td); (rows[p.r] = rows[p.r] || []).push([p.c, td.textContent.trim()]); });
    const txt = Object.keys(rows).sort((x, y) => x - y).map(r => rows[r].sort((x, y) => x[0] - y[0]).map(x => x[1]).join('\t')).join('\n');
    navigator.clipboard && navigator.clipboard.writeText(txt); flash('コピーしました'); return;
  }
  if (!e.ctrlKey && !e.metaKey && !e.altKey && e.key.length === 1) { e.preventDefault(); tgEdit(tgCell(TG.a), e.key); }
});
document.addEventListener('paste', e => {
  if (S.tab !== 'tabs' || !TG.a || (e.target.closest && e.target.closest('input,textarea'))) return;
  const txt = (e.clipboardData || window.clipboardData).getData('text'); if (!txt) return; e.preventDefault();
  const lines = txt.replace(/\r/g, '').replace(/\n$/, '').split('\n'); let n = 0;
  lines.forEach((l, i) => l.split('\t').forEach((v, k) => { const td = tgCell({ t: TG.a.t, r: TG.a.r + i, c: TG.a.c + k }); if (tgCanEdit(td)) { tgSet(td.dataset.a, v); n++; } }));
  const p = TG.a; renderTabs(); tgSelect(p, true); flash(`${n}マスに貼り付けました（灰色のマスは飛ばします）`);
});
async function saveTabs(again) {
  const keys = Object.keys(S.tbEdits); if (!keys.length || !S.tj) return;
  const js = S.tj.js, at = new Date().toISOString(), by = who();
  js.edited = js.edited || {}; js.log = (js.log || []).slice(-3000);
  const xl = tabsFromWb();
  keys.forEach(k => {
    const [n, a] = k.split('!'), e = S.tbEdits[k];
    js.log.push({ at, by, kind: 'マスタ', sheet: n, cell: a, from: e.from, to: e.to });
    const xv = xl[n] && xl[n].cells[a] ? xl[n].cells[a].t : '';
    if (e.to === xv) delete js.edited[k]; else js.edited[k] = { at, by, xl: xv };
  });
  js.savedAt = at; js.savedBy = by;
  try { await putTabs(js, S.tj.etag); S.tbEdits = {}; S.tbOrig = {}; await loadTabs(); S.tcalc = null; if (S.K) applyHonban(S.K); renderTabs(); flash('マスタを保存しました'); }
  catch (e) {
    /* ほかの人が先に保存した：最新を読み直して、自分の入力をつなぎ直してから、もう一度保存する */
    if (e.conflict && !again) {
      try {
        const mine = tabsSnap().map(m => ({ k: m.k, from: m.from, to: m.to }));
        await loadTabs(); const clash = tabsApply(mine); if (S.K) applyHonban(S.K); renderTabs();
        if (clash.length) alert(clashMsg(clash));
        return saveTabs(true);
      } catch (e2) { alert('保存できませんでした：' + e2.message); }
    } else alert('保存できませんでした：' + e.message);
  }
}
async function syncTabsBtn(auto) {
  if (!S.wb || S.sample || Object.keys(S.tbEdits).length) return;
  if (!auto && !confirm(S.tj ? 'Excel の今の表を取り込みます（HTML で入れたマスは、Excel 側が変わっていなければ残します）。よろしいですか？' : 'Excel の表（人員・案件マスタ・工程一覧・中長期販売計画・〇〇 2026年度）を HTML の保存ファイルにコピーします。よろしいですか？')) return;
  const js = syncTabs(S.tj && S.tj.js);
  js.log.push({ at: new Date().toISOString(), by: who(), kind: S.tj ? (auto ? 'Excelから同期（自動）' : 'Excelから同期') : 'Excelから作成' });
  try { await putTabs(js, S.tj ? S.tj.etag : null); await loadTabs(); renderTabs(); if (!auto) flash('マスタを Excel から取り込みました'); }
  catch (e) { if (!auto) alert('できませんでした：' + e.message); }
}

/* ---------- 印刷（選んだ部分だけ） ---------- */
function printPart(id, landscape) {
  document.querySelectorAll('.printing').forEach(x => x.classList.remove('printing'));
  $(id).classList.add('printing');
  document.body.dataset.orient = landscape ? 'land' : 'port';
  window.print();
}

/* ---------- ⑦ 使い方 ---------- */
function renderHelp() {
  $('helpArea').innerHTML = `
<h2 style="margin:0;color:var(--navy)">使い方（GSE 生産管理）</h2>
<div class="warn"><b>入れたら必ず「💾 保存する」（右下）。実績はその日の夜まで。</b><span class="todo">→ 保存しないで閉じようとすると警告が出ます</span></div>
<h3>■ 毎日のルール</h3>
<ol>
<li>過去の計画は直さない。<b>原則、計画は変えない。</b>過ぎた日の計画マスはしま模様で変えられません（今日の計画までは入れられる。直すと誰がいつ直したか記録に残る）。</li>
<li>実績は毎日入れる（黄色の行。休みの日に出勤したときも、その日のマスに入れる）。</li>
<li>遅れた分・増えた分は、<b>明日以降の計画</b>に入れ直す。</li>
</ol>
<h3>■ 遅延の見方</h3>
<ul>
<li>遅延＝昨日までの「計画 − 実績」の合計。今日の実績が入っていれば今日まで数えます。「遅れ○」「先行○」で出ます。</li>
<li>遅れているときに明日以降の計画を増やすと、その分は<b>挽回</b>として自動で数えます（マスは足したあとの数を太字にして青い下線。マウスを乗せると「もとの計画 6 ＋ 挽回 2」と出る。先行で減らしたときは緑の下線）。数えるのは、まだ挽回が入っていない遅れの分まで（先行の調整は、まだ調整が入っていない先行の分まで）。反対向きに直したら（調整があるのに増やした・挽回があるのに減らした）その分を取り消す。挽回はそのマスの計画より多くならない。計画を先に入れて実績を後に入れても（別々に保存しても）、実績を入れたときにその日までの遅れで数え直す（フレームの製造計画と同じ）。</li>
<li>先行しているときに明日以降の計画を減らす（消す）と、その分は<b>調整</b>として数えます。</li>
<li>遅延の下の言葉：<b>緑の「挽回✓」</b>＝遅れた分を明日以降の計画に入れてある。<b>赤の「挽回なし」「挽回2 あと1」</b>＝まだ足りない。先行のときは「調整✓」「調整なし」。</li>
</ul>
<h3>■ 表の操作（Excel と同じ）</h3>
<ul>
<li>マスを選んで数字を打つ → Enter（下へ）／Tab（右へ）。矢印で移動。F2 かダブルクリックで直す。Excel からコピーして貼り付けもできる。</li>
<li>なぞって（または Shift＋矢印で）範囲を選ぶと、下に計画・実績の合計が出る。範囲を選んで Delete で一括で消せる。</li>
<li>「◀ 1週」「今日へ」「1週 ▶」で横に動く。表の右下をドラッグすると縦に大きくできる（大きさは覚えます）。</li>
<li>休みの日は灰色。土曜出勤のときもマスに入れられます。本番では、土日・祝日・会社の予定表の「休日」が休み、予定表の「土曜出社日」は稼働日。工場だけの休み・出勤は日付の見出しをダブルクリックで切り替え。</li>
<li>Excel にない機種・工程は、各工程の「累計」の行の左にある「＋ 下に足す」で、その場所に足す。会社名〜工程をダブルクリックで直す。状態は押すと選べる（「終了」にすると表・印刷・候補から外れる）。計画マスの 👤 は担当がまだ入っていない日（押すと担当パネル）。</li>
</ul>
<h3>■ 当て込み</h3>
<ul>
<li>「当て込み」で、人 × 日のマスをなぞって選び、右の候補から仕事を押す。自分の班の工程が先、ほかの班（応援）はあと。</li>
<li>1 人 1 日に 3 つまで。2 つ目・3 つ目の仕事は「└ 2つ目」「└ 3つ目」の行に入れる。右の候補は班・工程で絞れる。「⟲ 前日と同じ作業を入れる」で、選んだマスに同じ人の前の稼働日の仕事を入れる。外作の工程は出ません。</li>
<li>管理表のマスにマウスを乗せると、その日の担当が出ます。</li>
<li><b>当て込みは管理表で</b>：計画か実績のマスを右クリック → 右の担当パネルで ☑。パネルを開いたままなら、マスを押すだけでその日・その工程に切り替わる。「›」で小さくできる。「保存」でパネルは閉じる。名前の横の札は、その日ほかに入っている仕事。「⟲ 前日と同じ人」で前の日と同じ人を入れる。「☐ 全員の ✓ を外す」でその日その工程の人を全員外す。1 人 1 日 3 つまで（2 つ目・3 つ目は確かめが出る）。計画のマスを消す（空か 0）と、そのマスに当て込んだ人も外れる（確かめが出る。数を減らすだけなら当て込みはそのまま）。<b>右下の「↻ 最新にする」</b>で、ほかの人が保存した分を読み直す（保存していない入力は残る）。保存のときほかの人が先に保存していたら、自動で最新を読み直してつなぎ直し、もう一度保存する（同じマスをほかの人も直していたら、そのマスはほかの人の値のまま。知らせが出る）。パネルは × で閉じるまで出たまま、ほかの計画のマスを押すと切り替わる。</li><li><b>工程の並べ替え</b>：並びが「会社・機種」のとき、行の左端の ⠿ をつかんで上下にドラッグすると、同じ機種の中で好きな位置へ動く。「＋ 工程を足す」は「入れる場所」で好きな位置に入れられる。並びは保存すると残る（Excel がなくなっても）。</li><li><b>当て込み確認</b>：人ごとに並べて見る・直す。現場シートの印刷もここから。管理表の印刷は管理表の「🖨 現場用印刷」。</li>
<li>「担当・工程で探す」に名前を入れると、その人が入っている計画のマスがオレンジになり、近い日の一覧が出ます。</li>
</ul>
<h3>■ 印刷</h3>
<ul>
<li>現場シート印刷：班を選ぶと、人ごとの 1 週間（月〜土）の仕事と台数。個人の週間計画として配る。</li>
<li>管理表印刷：班ごとの 1 週間（月曜から日曜）。左の枠に受注数・その月の計画（管理表の月の着地と同じ数）・先週までの実績（その月の累計）・今週の計画。日ごとの実績・累計実績は現場で手書き。最後の備考は、上で達成・未達に✓、下に理由（達成でも書く）。月曜に各班へ渡す用。</li>
</ul>
<h3>■ マスタ・営業</h3>
<ul>
<li>人員・案件マスタ・工程一覧・中長期販売計画・〇〇 2026年度 は、Excel と同じ形の表で、管理表と同じ操作で入れられます（選んで打つ・Enter・Tab・矢印・コピー貼り付け）。灰色の欄は計算で出る欄（今は Excel の計算結果を表示）。</li>
<li>新しい機種は、先に案件マスタに入れてから管理表へ。</li>
</ul>
<h3>■ 試行中（Excel と両方使う間）</h3>
<ul>
<li>「Excel を見る（今の正）」は Excel の中身を見るだけ。「HTML で入れる（試行）」で入れて保存します（保存先 SharedMasters）。</li>
<li>開いたとき Excel のほうが新しければ、自動で Excel から同期します。HTML で入れたマスは、Excel 側でそのマスが直されていなければ残ります。</li>
<li>本番では Excel をやめて、HTML に直接入れます。</li>
</ul>
<h3>■ 本番への切り替え（管理者）</h3>
<div id="honbanBox"></div>`;
  renderHonbanBox();
}


/* ---------- マスタ・営業の数式を HTML で計算する ---------- */
const XL_EPOCH = new Date(1899, 11, 30).getTime();
const toSerial = d => Math.round((G.day0(d).getTime() - XL_EPOCH) / 864e5);
/* 計算に使う「管理表」：HTML のデータ（計画・実績）から、Excel の管理表と同じ列の値を出す */
function virtualKanri(K) {
  const bi = G.baseIndex(K.dates, S.today), byR = {};
  K.rows.forEach(r => { byR[r.xlRow - 1] = { r, plan: true }; byR[r.xlRow] = { r, plan: false }; });
  const calc = {}, mo = K.month || { y: S.today.getFullYear(), m: S.today.getMonth() + 1 };
  return (ri, c) => {
    if (ri === 1 && c === 1) return toSerial(G.addDays(G.day0(S.today), -1));          // B2 基準日
    if (ri === 2 && c === 1) return toSerial(new Date(mo.y, mo.m - 1, 1));               // B3 表示月
    const x = byR[ri]; if (!x) return null;
    const r = x.r, cc = calc[r.xlRow] || (calc[r.xlRow] = G.rowCalc(r, K.dates, bi, mo));
    switch (c) {
      case 0: return r.co; case 1: return r.model; case 2: return r.han;
      case 3: return x.plan ? r.proc : r.staff; case 4: return x.plan ? '計画' : '実績'; case 5: return r.state;
      case 7: return x.plan ? r.order : null;
      case 8: return x.plan ? cc.cumPlan : cc.cumAct;
      case 13: return x.plan ? r.before : null; case 14: return r.spec; case 15: return r.inout;
    }
    return null;
  };
}
function tabsBook(js, K) {
  const book = { sheets: {}, virtual: {} };
  Object.keys(js.sheets || {}).forEach(n => {
    const cells = {};
    Object.entries(js.sheets[n].cells).forEach(([a, x]) => { cells[a] = x.f && typeof x.f === 'string' ? { f: x.f } : { v: x.v != null ? x.v : x.t }; });
    book.sheets[n] = { cells };
  });
  if (K) book.virtual['管理表'] = virtualKanri(K);
  return book;
}
function getTcalc() {
  const js = S.tj && S.tj.js, K = S.K || S.xl;
  if (!js || !window.GseCalc) return null;
  if (!S.tcalc) S.tcalc = GseCalc.makeCalc(tabsBook(js, K));
  return S.tcalc;
}
function fmtCell(v, z) {
  if (v == null || v === '') return '';
  if (typeof v === 'boolean') return v ? 'TRUE' : 'FALSE';
  if (typeof v === 'number') { if (z) { try { return XLSX.SSF.format(z, v); } catch (e) {} } return (Math.round(v * 100) / 100).toLocaleString('ja-JP'); }
  return String(v);
}
function tabCellValue(name, a, x) {
  const tc = getTcalc(); if (!tc) return { t: x.t, stale: true };
  const p = GseCalc.cellRC(a), v = tc.value(name, p.r, p.c);
  if (GseCalc.isErr(v)) return v.keep ? { t: x.t, stale: true } : { t: v.err };
  return { t: fmtCell(v, x.z) };
}
/* 本番：案件マスタから、受注数・月目標・案件の並びを出す（Excel の管理表の H 列・K 列と同じ） */
function ankenFromTabs() {
  const tc = getTcalc(); if (!tc) return null;
  const v = (r, c) => { const x = tc.value('案件マスタ', r, c); return GseCalc.isErr(x) ? null : x; };
  /* 販売計画（月ごとの台数）＝案件マスタの手入力の月の欄（Y〜AJ）。2026年度計画の表からは取らない（12/9 決定）。案件サマリの「販売計画の割り当て」で入れる */
  const months = []; for (let c = 24; c <= 35; c++) { const d = v(3, c); if (typeof d === 'number') { const dt = new Date(XL_EPOCH + d * 864e5); months.push({ c, ym: dt.getFullYear() + '-' + String(dt.getMonth() + 1).padStart(2, '0') }); } }
  const list = [];
  for (let r = 4; r <= 103; r++) {
    const co = String(v(r, 0) ?? '').trim(), model = String(v(r, 1) ?? '').trim(); if (!co && !model) continue;
    /* 販売計画の台数：過ぎた月は 2026年度計画の台数（手入力があればそれ）、今月から先は手入力（販売計画の画面で入れた台数）だけ。2027 年度からは AY 列以降 */
    const target = {}, sh0 = S.tj.js.sheets['案件マスタ'], nowYm = spNowYm();
    months.forEach(m => { const x = m.ym.replace('-', '') < nowYm ? v(r, m.c + 12) : v(r, m.c); if (typeof x === 'number' && x) target[m.ym] = (target[m.ym] || 0) + x; });
    for (let fy = 2027; fy <= SP_FY_MAX; fy++) for (let i = 0; i < 12; i++) { const c = sh0.cells[spCol(fy, i) + (r + 1)], x = c ? +c.t : 0; if (x) { const ym = spYm(fy, i); target[ym.slice(0, 4) + '-' + ym.slice(4)] = x; } }
    const hv = v(r, 4), hope = parseHope(hv), hcell = S.tj.js.sheets['案件マスタ'].cells['E' + (r + 1)], hopeTxt = hcell ? String(hcell.t == null ? '' : hcell.t) : '';
    /* 仕様に「標準/終了」のように「/終了」と書いた案件は生産終了（仕様は「/」の前だけで管理表とつなぐ） */
    const sp0 = String(v(r, 2) ?? '').trim(), spm = /^(.*?)\s*[\/／]?\s*終了(.*)$/.exec(sp0);
    list.push({ co, model, spec: spm ? spm[1].trim() : sp0, ended: !!spm, endNote: spm ? spm[2].trim() : '', order: typeof v(r, 3) === 'number' ? v(r, 3) : null, target, no: (x => x ? String(x.t == null ? '' : x.t).trim() : '')(S.tj.js.sheets['案件マスタ'].cells[ANKEN_NO_COL + (r + 1)]), hope, hopeTxt, mrow: r + 1, status: (x => x && String(x.t).trim() === '未受注' ? '未受注' : '受注')(S.tj.js.sheets['案件マスタ'].cells[ANKEN_ST_COL + (r + 1)]), kCo: (x => x ? String(x.t == null ? '' : x.t).trim() : '')(S.tj.js.sheets['案件マスタ'].cells['K' + (r + 1)]), kModel: (x => x ? String(x.t == null ? '' : x.t).trim() : '')(S.tj.js.sheets['案件マスタ'].cells['L' + (r + 1)]) });
  }
  /* 過ぎた月で台数が空の案件は、2026年度計画の表（GSE 決定分・マテハンG 決定分）の台数で埋める。
     ① 案件マスタの K・L（販売計画の客先・製品。L の * は前方一致）が入っている案件は、その行から
     ② ほかは会社名・機種で合わせる（（メッキ）などのかっこは外す）。同じ会社・機種の案件が複数なら No の若い案件だけ
     希望納期が来年度以降の案件（次の受注）には付けない：今年度の過ぎた月に作ったのは前の受注の分なので */
  const rowsAll = fyRows(), nowYm = spNowYm(), used = new Set(), touched = new Set(), fyEnd = new Date(2027, 2, 31);
  const isPast = ym => ym.replace('-', '') < nowYm, left = {}; rowsAll.forEach(row => { left[row.r] = Object.assign({}, row.ym); });
  /* その案件に当たる行から、過ぎた月の台数を取る。受注数 −（今月から先の台数）までにとどめ、超えた分は前の受注の分とみなす（新しい月から順に取る） */
  const fill = (a, rows) => {
    rows.forEach(row => touched.add(row.r));
    const yms = [...new Set([].concat(...rows.map(row => Object.keys(row.ym))))].filter(isPast).sort().reverse();
    /* 今月から先の台数：残っている分から、受注数まで取る（同じ行を次の案件も使えるように） */
    let fut = 0, room = a.order != null ? a.order : Infinity;
    rows.forEach(row => Object.keys(left[row.r]).sort().forEach(ym => { if (isPast(ym)) return; const x = Math.min(room, left[row.r][ym] || 0); if (x > 0) { left[row.r][ym] -= x; room -= x; fut += x; } }));
    let have = 0; Object.keys(a.fy).forEach(ym => { if (isPast(ym)) have += a.fy[ym] || 0; });
    let allow = a.order != null ? Math.max(0, a.order - fut - have) : Infinity;
    yms.forEach(ym => { let need = a.fy[ym] || 0; rows.forEach(row => { const x = Math.min(need, left[row.r][ym] || 0); if (x > 0) { left[row.r][ym] -= x; need -= x; } }); });   // Excel で入っている分
    yms.forEach(ym => { if (a.fy[ym]) return; let take = 0; rows.forEach(row => { const x = Math.min(allow, left[row.r][ym] || 0); if (x > 0) { left[row.r][ym] -= x; allow -= x; take += x; } }); if (take) a.fyAdd[ym] = take; });
  };
  const byNo = list.slice().sort((a, b) => (+a.no || 9e9) - (+b.no || 9e9));
  const future = a => !a.ended && a.hope instanceof Date && a.hope.getTime() > fyEnd.getTime();
  byNo.forEach(a => { a.fy = Object.assign({}, a.target); a.fyAdd = {}; });
  const hasLeft = row => Object.keys(left[row.r]).some(ym => left[row.r][ym] > 0);
  byNo.forEach(a => { if (!a.kCo || future(a)) return; fill(a, rowsAll.filter(row => hasLeft(row) && klMatch(a, row))); });
  byNo.forEach(a => {
    if (a.kCo) return; const k = fyKey(a.co, a.model); if (used.has(k) || future(a)) return;
    const rows = rowsAll.filter(row => !touched.has(row.r) && row.names.some(n => fyKey(n, row.model) === k)); if (!rows.length) return;
    used.add(k); fill(a, rows);
  });
  byNo.forEach(a => { Object.keys(a.fyAdd).forEach(ym => { a.target[ym] = a.fyAdd[ym]; }); delete a.fy; delete a.fyAdd; });
  /* 残った過ぎた月の台数は「前の受注」として出す：GSE 決定分の行と、案件に当たったマテハンG の行の残り（販売計画・案件サマリの過ぎた月の合計が 2026年度計画と合うように）。
     同じ機種の案件があれば、その会社名・機種・仕様でまとめる（管理表の完組・中長期の実績は、まずこの前の受注に入る） */
  const nm = x => String(x || '').normalize('NFKC'), orph = {};
  rowsAll.forEach(row => {
    if (row.sec !== 'GSE' && !touched.has(row.r)) return;
    const past = {}; let tot = 0; Object.keys(left[row.r]).forEach(ym => { const q = left[row.r][ym]; if (q > 0 && isPast(ym)) { past[ym] = q; tot += q; } }); if (!tot) return;
    const own = list.find(a => !a.prev && a.kCo && klMatch(a, row)), k = own ? 'kl|' + own.mrow : fyKey(row.names[0], row.model);
    const o = orph[k] || (orph[k] = { co: row.names[0], model: row.model, names: row.names, own, past: {}, tot: 0 });
    Object.keys(past).forEach(ym => { o.past[ym] = (o.past[ym] || 0) + past[ym]; }); o.tot += tot;
  });
  Object.keys(orph).forEach(k => {
    const o = orph[k], c = o.own ? [o.own] : list.filter(a => !a.prev && o.names.some(n => fyKey(a.co, a.model) === fyKey(n, o.model))).sort((a, b) => (+a.no || 9e9) - (+b.no || 9e9)), base = c.find(a => !/メッキ|FM/i.test(nm(a.model + a.spec))) || c[0];
    list.push({ co: base ? base.co : o.co, model: base ? base.model : o.model, spec: base ? base.spec : '', ended: true, prev: true, endNote: '', order: o.tot, target: o.past, no: '', hope: null, hopeTxt: '', mrow: null, status: '受注' });
  });
  return list;
}
function fyKey(co, model) {
  const c = String(co || '').normalize('NFKC').replace(/[(（]旧.*?[)）]/g, '').trim();
  const m = String(model || '').normalize('NFKC').replace(/[(（].*?[)）]/g, '').trim();
  return G.longKey(c, m);
}
/* 2026年度計画の表（〇〇 2026年度）の「GSE 決定分」と「マテハンG 決定分」の行：[{ r, sec: 'GSE'|'MH', names（会社名。（旧○○）の名前も）, model, ym: { 'YYYY-MM': 台数 } }] */
function fyRows() {
  const sh = S.tj && S.tj.js.sheets['〇〇 2026年度']; if (!sh) return [];
  const tx = a => { const x = sh.cells[a]; return x ? String(x.t == null ? '' : x.t).trim() : ''; }, num = a => { const x = sh.cells[a]; const v = x ? (x.v != null ? +x.v : +String(x.t).replace(/,/g, '')) : 0; return isFinite(v) ? v : 0; };
  const cols = []; for (let c = 7; c <= 40; c++) { const a = encCol(c), m = /^(\d{1,2})月$/.exec(tx(a + '18').normalize('NFKC')); if (m && tx(a + '19') === '台数') cols.push({ a, ym: (+m[1] >= 4 ? '2026' : '2027') + '-' + m[1].padStart(2, '0') }); }
  const out = []; let sec = '';
  for (let r = 20; r <= 300; r++) {
    const A = tx('A' + r).normalize('NFKC'), co = tx('B' + r), model = tx('C' + r), coN = co.normalize('NFKC');
    if (A) sec = /^GSE/.test(A) ? 'GSE' : /マテハン/.test(A) ? 'MH' : '';
    if (sec === 'GSE' && /合計/.test(coN)) sec = '';
    if (sec === 'MH' && /^MHG$|運賃|決定分|見込み|合計/.test(coN)) sec = '';
    if (!sec || !co || !model || /合計|決定分|計画分|販売計画|ランク|ﾗﾝｸ/.test(coN)) continue;
    const names = [co.replace(/[(（]旧.*?[)）]/g, '').trim()], old = /[(（]旧(.*?)[)）]/.exec(coN); if (old) names.push(old[1].trim());
    const ym = {}; cols.forEach(c => { const q = num(c.a + r); if (q) ym[c.ym] = (ym[c.ym] || 0) + q; });
    out.push({ r, sec, co, names, model, ym });
  }
  return out;
}
/* 案件マスタの K（販売計画の客先）・L（販売計画の製品。最後が * なら前方一致）が 2026年度計画の行に当たるか */
function klMatch(a, row) {
  const nm = x => String(x || '').normalize('NFKC').replace(/\s+/g, '');
  if (!a.kCo || !(row.names.some(n => nm(n) === nm(a.kCo)) || nm(row.co) === nm(a.kCo))) return false;
  const L = nm(a.kModel), m = nm(row.model);
  return !L || (L.endsWith('*') ? m.startsWith(L.slice(0, -1)) : m === L);
}
/* 会社名・機種ごと・月ごと（前と同じ形） */
function fyPlanPast() {
  const out = {}; fyRows().forEach(row => row.names.forEach(n => { const k = fyKey(n, row.model), o = out[k] || (out[k] = {}); Object.keys(row.ym).forEach(ym => { o[ym] = (o[ym] || 0) + row.ym[ym]; }); }));
  return out;
}
/* 本番：人員タブから、当て込みの人（在籍中だけ） */
function peopleFromTabs() {
  const sh = S.tj && S.tj.js.sheets['人員']; if (!sh) return null;
  const today = toSerial(S.today), out = [];
  for (let r = 2; r <= 51; r++) {
    const g = c => { const x = sh.cells[GseCalc.addr(r - 1, c)]; return x ? (x.v != null ? x.v : x.t) : ''; };
    const name = String(g(0) || '').trim(); if (!name) continue;
    const end = g(3); if (typeof end === 'number' && end < today) continue;
    out.push({ name, han: String(g(1) || '').trim() });
  }
  return out;
}
function applyHonban(K) {
  if (!K) return;
  const list = ankenFromTabs();
  if (list) {
    const key = (a, b, c) => [G.norm(a), G.norm(b), G.norm(c)].join('|'), m = {};
    list.forEach(a => { if (!a.prev) m[key(a.co, a.model, a.spec)] = a; });
    K.rows.forEach(r => { const a = m[key(r.co, r.model, r.spec)]; if (a) { r.order = a.order; r.target = a.target; } });
    /* 仕様が「終了」だけの案件は、管理表の同じ会社・機種の行の仕様でつなぐ */
    list.forEach(a => { if (a.ended && !a.spec) { const x = K.rows.find(y => y.co === a.co && y.model === a.model); if (x) a.spec = x.spec || ''; } });
    K.anken = list.map(a => ({ co: a.co, model: a.model, spec: a.spec, order: a.order, target: a.target, no: a.no, hope: a.hope, hopeTxt: a.hopeTxt, ended: a.ended || undefined, prev: a.prev || undefined, mrow: a.mrow, status: a.status, kCo: a.kCo || '', kModel: a.kModel || '' }));
  }
  const ppl = peopleFromTabs();
  if (ppl && K.ate) {
    const old = {}; K.ate.people.forEach(p => { old[p.name] = p; });
    const n = K.ate.dates.length;
    K.ate.people = ppl.map(p => old[p.name] ? Object.assign(old[p.name], { han: p.han }) : { name: p.name, han: p.han, t1: Array(n).fill(null), t2: Array(n).fill(null), t3: Array(n).fill(null) });
    K.ate.people.forEach(p => { if (!p.t3) p.t3 = Array(n).fill(null); });
  }
}

/* ---------- 休日：会社の予定表（会社予定表と同じ）から ----------
   土日・祝日（計算）・予定表の「休日」を休みにする（灰色）。予定表の「土曜出社日」は稼働日。休みの日でも計画・実績は入れられる */
const COMPANY_CALENDAR_MAIL = 'company-calendar@hanaoka-corp.co.jp';
const CAL_SCOPES = ['Calendars.Read', 'Calendars.Read.Shared'];
async function loadHolidays(from, to) {
  let tk;
  try { tk = (await pca.acquireTokenSilent({ scopes: CAL_SCOPES, account })).accessToken; }
  catch (e) { tk = (await pca.acquireTokenPopup({ scopes: CAL_SCOPES })).accessToken; }
  const iso = d => G.isoDay(d) + 'T00:00:00';
  let url = `https://graph.microsoft.com/v1.0/users/${encodeURIComponent(COMPANY_CALENDAR_MAIL)}/calendarView?startDateTime=${iso(from)}&endDateTime=${iso(G.addDays(to, 1))}&$select=subject,start,end,isAllDay&$top=200`;
  const off = new Set(), work = new Set();
  while (url) {
    const r = await fetch(url, { headers: { Authorization: 'Bearer ' + tk, Prefer: 'outlook.timezone="Tokyo Standard Time"' } });
    if (!r.ok) throw new Error('会社の予定表を読めませんでした（HTTP ' + r.status + '）');
    const j = await r.json();
    (j.value || []).forEach(ev => {
      const sj = ev.subject || '', to = /出社日|出勤日|稼働日/.test(sj) ? work : /休日|祝|休業|休暇/.test(sj) ? off : null;
      if (!to) return;
      let d = G.fromIso(ev.start.dateTime.slice(0, 10)); const e = G.fromIso(ev.end.dateTime.slice(0, 10));
      do { to.add(G.isoDay(d)); d = G.addDays(d, 1); } while (d.getTime() < e.getTime());
    });
    url = j['@odata.nextLink'] || null;
  }
  return { off, work };
}
/* 休み＝土日・祝日（計算）・予定表の「休日」。予定表の「土曜出社日」などは稼働日 */
/* 過ぎた日は保存してある休みの印のまま（Excel から引き継いだもの）。今日から先を予定表・祝日で出す。
   工場だけの休み・出勤は、管理表の日付の見出しをダブルクリックで切り替え（offOv に残る） */
/* 会社の年間休日：SharedMasters の「calendar202604-202703.PDF」のような PDF（SMILE のカレンダーマスターリスト）か、
   「calendar202704-202803.csv」（日付,休み(1/0),曜日）。年度ごとに 1 つ。あるものを全部読む。休みの日の下に「休」があれば休み、なければ（土日でも）出勤日 */
async function loadCalPdf() {
  const d = await smDrive();
  const list = await gget(`/drives/${d}/root/children?$select=name,size&$top=999`);
  const files = (list.value || []).filter(f => /^calendar\d{6}-\d{6}\.(pdf|csv)$/i.test(f.name));
  const out = { off: {}, months: new Set(), files: [] };
  for (const f of files) {
    const buf = await gget(`/drives/${d}/root:/${encodeURIComponent(f.name)}:/content`, 'buf');
    const r = /\.csv$/i.test(f.name) ? G.parseCalendarCsv(new TextDecoder('utf-8').decode(buf)) : await G.parseCalendarPdf(new Uint8Array(buf));
    Object.assign(out.off, r.off); r.months.forEach(m => out.months.add(m));
    out.files.push(f.name + (r.months.length ? '' : '（読めませんでした）'));
  }
  S.calPdf = out.months.size ? out : null;
  if (files.length && !out.months.size) throw new Error('中身を読み取れませんでした');
}
/* 今日から先で、PDF にある月の日は PDF のとおり。過ぎた日はそのまま（実際の稼働の記録）。日付の見出しで切り替えた日（offOv）がいちばん強い */
function applyPdfHolidays(K, cal) {
  const t0 = G.day0(S.today).getTime(), ov = K.offOv || {};
  K.off = K.dates.map((d, j) => {
    const iso = G.isoDay(d);
    if (iso in ov) return !!ov[iso];
    if (d.getTime() < t0 || !cal.months.has(iso.slice(0, 7))) return !!K.off[j];
    return !!cal.off[iso];
  });
}
function applyHolidays(K, cal) {
  if (!K) return;
  const o = {}, w = {}; if (cal) { cal.off.forEach(x => { o[x] = 1; }); cal.work.forEach(x => { w[x] = 1; }); }
  const calc = G.offDays(K.dates, o, w), t0 = G.day0(S.today).getTime(), ov = K.offOv || {};
  K.off = K.dates.map((d, j) => { const iso = G.isoDay(d); if (iso in ov) return !!ov[iso]; return d.getTime() < t0 ? !!K.off[j] : calc[j]; });
}
function toggleOff(j) {
  const K = S.K; if (!K || S.src !== 'html' || !S.kj) return;
  const d = K.dates[j], iso = G.isoDay(d), now = !!K.off[j];
  if (!confirm(`${mdS(d)}（${WD[d.getDay()]}）を${now ? '稼働日' : '休み'}にしますか？（工場だけの休み・出勤のとき）`)) return;
  K.offOv = K.offOv || {}; K.offOv[iso] = !now; K.off[j] = !now;
  S.rowEdits['off:' + iso] = now ? '稼働日に' : '休みに';
  renderKanri(); updTrial();
}
document.addEventListener('dblclick', e => {
  const th = e.target.closest('#kgBody thead th[data-j]'); if (th) toggleOff(+th.dataset.j);
});

/* ---------- 管理表の中で当て込み（計画のマスから担当を選ぶ） ----------
   計画・実績のマスを右クリック → その日のその工程に入る人に ☑。
   1 人 1 日 3 つまで。2 つ目・3 つ目を入れるときは確かめる */
function slotArr(p, s) { if (!p.t3) p.t3 = p.t1.map(() => null); return s === 1 ? p.t1 : s === 2 ? p.t2 : p.t3; }
const SLOTS = [1, 2, 3];
function ateIdxOfK(K, j) { const ate = S.K && S.K.ate; if (!ate) return null; const iso = G.isoDay(K.dates[j]); const x = ate.dates.findIndex(d => G.isoDay(d) === iso); return x < 0 ? null : x; }
function recAte(p, aj, slot, before) {
  const key = G.ateKey(p.name, G.isoDay(S.K.ate.dates[aj]), slot);
  if (!(key in S.ateOrig)) S.ateOrig[key] = before;
  const now = G.ateText(slotArr(p, slot)[aj]);
  if (now === S.ateOrig[key]) delete S.ateEdits[key]; else S.ateEdits[key] = { from: S.ateOrig[key] };
}
/* 仕事の短い名前（工程）。マウスを乗せると全部出る */
function jobChip(lb) {
  const r = lb.xlRow && S.K.rows.find(x => x.xlRow === lb.xlRow);
  /* 会社名・機種・工程（例：国際興業 HSEC 刻み） */
  const s = r ? `${r.co} ${r.model} ${r.proc}` : String(lb.text || '');
  return `<span class="jc" title="${esc(lb.text)}">${esc(s)}</span>`;
}
function openAsg(ri, j, anchor) {
  const K = S.K, r = K.rows[ri], ate = K && K.ate, box = $('asgPop');
  if (!ate || S.src !== 'html' || !S.kj) { flash('担当を入れるときは「HTML で入れる」に切り替えます'); return; }
  const aj = ateIdxOfK(K, j); if (aj == null) { flash('この日は当て込みの表の外です'); return; }
  S.asg = { ri, j, aj };
  const past = K.dates[j].getTime() < G.day0(S.today).getTime();
  const isMe = l => l && l.xlRow === r.xlRow;
  /* 並び：この班 → ほかの班。その中は 担当中（☑）→ 空いている人 → ほかの仕事が入っている人 */
  let ppl = ate.people.map((p, pi) => ({ p, pi, own: G.norm(p.han) === G.norm(r.han), on: SLOTS.some(s => isMe(slotArr(p, s)[aj])), free: SLOTS.every(s => !slotArr(p, s)[aj]) }))
    .sort((a, b) => (b.own - a.own) || (b.on - a.on) || (b.free - a.free) || (G.hanRank(a.p.han) - G.hanRank(b.p.han)));
  const nowP = ppl.filter(x => x.on).map(x => x.p.name);
  if (S.asgOnly) ppl = ppl.filter(x => x.on);
  let last = null;
  box.innerHTML = `<button class="asgFold" data-asgfold title="${S.asgMini ? '広げる' : '小さくする'}">${S.asgMini ? '‹' : '›'}</button><div class="pkHead"><button class="x" data-asgclose title="閉じる（Esc）">×</button>
    <b style="color:var(--navy)">${mdS(K.dates[j])}（${WD[K.dates[j].getDay()]}）</b> ${esc(r.model)} <b>${esc(r.proc)}</b><br><small class="sub">${esc(r.co)}　計画 ${r.plan[j] == null ? '—' : fmt(r.plan[j])}台</small></div>
    <div class="asgTools">${past ? '<span class="sub">過ぎた日（見るだけ）</span>' : '<button class="btn ghost" data-asgprev title="前の稼働日にこの工程に入っていた人を、この日も入れる">⟲ 前日と同じ人</button>'}
      <button class="btn ghost${S.asgOnly ? ' on' : ''}" data-asgonly title="☑ の人だけ出す／全員出す">${S.asgOnly ? '👥 全員を出す' : '👤 入れた人だけ'}</button>${!past && nowP.length ? '<button class="btn ghost" data-asgnone title="この日この工程に入れた人を全員外す">☐ 全員の ✓ を外す</button>' : ''}</div>
    <div class="asgNow">担当：<b>${nowP.length ? esc(nowP.join('、')) : 'なし'}</b></div>
    ${S.asgMsg ? `<div class="asgMsg">${esc(S.asgMsg)}</div>` : ''}
    <div class="pkList">${ppl.map(x => {
      const p = x.p, other = SLOTS.map(s => slotArr(p, s)[aj]).filter(l => l && !isMe(l));
      let sep = ''; if (last !== x.own) { const nf = ppl.filter(y => y.own === x.own && y.free).length; sep = `<div class="pkSep">${x.own ? 'この班' : 'ほかの班（応援）'}　<span style="color:#1f7a45">空き ${nf}人</span></div>`; last = x.own; }
      return sep + `<label class="asgP${x.on ? ' on' : ''}"><input type="checkbox" data-asgp="${x.pi}"${x.on ? ' checked' : ''}${past ? ' disabled' : ''}><b>${esc(p.name)}</b>${x.own ? '' : `<span class="jh">${esc(String(p.han).replace(/班$/, ''))}</span>`}${x.free ? '<span class="free">空き</span>' : other.map(jobChip).join('')}</label>`;
    }).join('') || '<div class="sub">入れた人はいません</div>'}</div>`;
  box.hidden = false; document.body.classList.add('asgOpen'); S.asgMsg = '';
  document.querySelectorAll('#kgBody td.asgCur').forEach(x => x.classList.remove('asgCur'));
  const cur = document.getElementById(`c-${ri}-p-${j}`); if (cur) cur.classList.add('asgCur');
}
function closeAsg() { $('asgPop').hidden = true; document.body.classList.remove('asgOpen', 'asgMini'); S.asgMini = false; document.querySelectorAll('#kgBody td.asgCur').forEach(x => x.classList.remove('asgCur')); }
function asgToggle(pi, on) {
  undoTouchAte();
  const K = S.K, a = S.asg, r = K.rows[a.ri], p = K.ate.people[pi], lb = G.parseLabel(G.labelOf(r));
  const has = s => { const l = slotArr(p, s)[a.aj]; return l && l.xlRow === r.xlRow; };
  const reopen = () => openAsg(a.ri, a.j, document.getElementById(`c-${a.ri}-p-${a.j}`));
  if (on) {
    if (SLOTS.some(has)) return;
    const busy = SLOTS.filter(s => slotArr(p, s)[a.aj]).map(s => slotArr(p, s)[a.aj].text);
    let slot = SLOTS.find(s => !slotArr(p, s)[a.aj]);
    if (slot > 1) { if (!confirm(`${p.name} さんは この日もう「${busy.join('」「')}」が入っています。\n${slot} つ目の仕事として入れますか？`)) { reopen(); return; } }
    else if (!slot) {
      if (!confirm(`${p.name} さんは この日もう 3 つ仕事が入っています（「${busy.join('」「')}」）。\n1 日 3 つまでです。3 つ目をこの仕事と入れ替えますか？`)) { reopen(); return; }
      slot = 3;
    }
    const arr = slotArr(p, slot), before = G.ateText(arr[a.aj]); arr[a.aj] = lb; recAte(p, a.aj, slot, before);
    S.asgMsgNext = `${p.name} さんを入れました`;
  } else {
    S.asgMsgNext = `${p.name} さんを外しました`;
    SLOTS.forEach(s => { if (has(s)) { const arr = slotArr(p, s), before = G.ateText(arr[a.aj]); arr[a.aj] = null; recAte(p, a.aj, s, before); } });
  }
  afterAsg();
}
function afterAsg() {
  S.staff = G.staffByRow(ateData());
  const a = S.asg, msg = S.asgMsgNext; S.asgMsgNext = '';
  if (a) { redrawRow(a.ri); openAsg(a.ri, a.j, document.getElementById(`c-${a.ri}-p-${a.j}`) || document.body); if (msg) { S.asgMsg = msg; const b = $('asgPop').querySelector('.asgNow'); if (b) b.insertAdjacentHTML('afterend', `<div class="asgMsg">${esc(msg)}（保存で確定）</div>`); } }
  updTrial(); paintSel(); markHits();
}
document.addEventListener('change', e => { const f = e.target.closest && e.target.closest('select[data-amf]'); if (f) { (S.amF || (S.amF = {}))[f.dataset.amf] = f.value; TG.a = null; renderTabs(); } });
document.addEventListener('click', e => {
  const t = e.target.closest && e.target.closest('th[data-amsort]');
  if (t) { const k = t.dataset.amsort, so = S.amS || { k: '', d: 1 }; S.amS = so.k === k ? { k, d: -so.d } : { k, d: 1 }; TG.a = null; renderTabs(); return; }
  if (e.target.closest && e.target.closest('[data-amclr]')) { S.amF = { A: '', B: '', C: '', E: '' }; S.amS = null; TG.a = null; renderTabs(); }
});
document.addEventListener('change', e => { if (e.target.id === 'mfMoney') { S.mfMoney = e.target.checked; renderTabs(); } if (e.target.id === 'amMore') { S.amMore = e.target.checked; TG.a = null; renderTabs(); } });
document.addEventListener('change', e => { const c = e.target.closest('#asgPop [data-asgp]'); if (c) asgToggle(+c.dataset.asgp, c.checked); });
/* 前日と同じ人：前の稼働日にこの工程に入っていた人を、この日にも入れる */
function asgPrev() {
  const K = S.K, a = S.asg, r = K.rows[a.ri], ate = K.ate;
  let pj = a.j - 1; while (pj >= 0 && K.off[pj]) pj--;
  const paj = pj >= 0 ? ateIdxOfK(K, pj) : null; if (paj == null) { flash('前の稼働日が表の外です'); return; }
  let n = 0; undoTouchAte();
  ate.people.forEach((p, pi) => { if (SLOTS.some(s => { const l = slotArr(p, s)[paj]; return l && l.xlRow === r.xlRow; }) && !SLOTS.some(s => { const l = slotArr(p, s)[a.aj]; return l && l.xlRow === r.xlRow; })) { if (asgSet(p, a.aj, r)) n++; } });
  S.asgMsgNext = n ? `前日（${mdS(K.dates[pj])}）と同じ ${n} 人を入れました` : '前日にこの工程に入っていた人はいません（または、もう入っています）';
  afterAsg();
}
/* この日この工程に入れた人を全員外す */
function asgNone() {
  const K = S.K, a = S.asg, r = K.rows[a.ri]; let n = 0; undoTouchAte();
  K.ate.people.forEach(p => SLOTS.forEach(s => { const arr = slotArr(p, s), l = arr[a.aj]; if (l && l.xlRow === r.xlRow) { const before = G.ateText(l); arr[a.aj] = null; recAte(p, a.aj, s, before); n++; } }));
  S.asgMsgNext = `${n} 人を外しました`; afterAsg();
}
/* 計画を消したマス（0 か空にした）の当て込みの人を外す。外した人数を返す */
function asgClearCell(ri, j) {
  const K = S.K, r = K.rows[ri], aj = ateIdxOfK(K, j); if (aj == null || !K.ate) return 0;
  let n = 0;
  K.ate.people.forEach(p => SLOTS.forEach(s => { const arr = slotArr(p, s), l = arr[aj]; if (l && l.xlRow === r.xlRow) { const before = G.ateText(l); arr[aj] = null; recAte(p, aj, s, before); n++; } }));
  if (n) S.staff = G.staffByRow(ateData());
  return n;
}
function asgCountCell(ri, j) {
  const K = S.K, r = K.rows[ri], aj = ateIdxOfK(K, j); if (aj == null || !K.ate) return [];
  return K.ate.people.filter(p => SLOTS.some(s => { const l = slotArr(p, s)[aj]; return l && l.xlRow === r.xlRow; })).map(p => p.name);
}
/* 人の 1 日に、この工程を入れる（空いていれば 1 つ目、だめなら 2 つ目）。noAsk のときはふさがっていたら入れない */
function asgSet(p, aj, r, noAsk) {
  const lb = G.parseLabel(G.labelOf(r));
  const slot = SLOTS.find(s => !slotArr(p, s)[aj]) || 0;
  if (!slot) return false;
  const arr = slotArr(p, slot), before = G.ateText(arr[aj]); arr[aj] = lb; recAte(p, aj, slot, before);
  return true;
}
document.addEventListener('click', e => {
  if (e.target.closest('#asgPop [data-asgprev]')) asgPrev();
  else if (e.target.closest('#asgPop [data-asgnone]')) asgNone();
  else if (e.target.closest('#asgPop [data-asgonly]')) { S.asgOnly = !S.asgOnly; const a = S.asg; if (a) openAsg(a.ri, a.j, null); }
  else if (e.target.closest('#asgPop [data-asgclose]')) closeAsg();
  else if (e.target.closest('#asgPop [data-asgfold]') || (S.asgMini && e.target.closest('#asgPop'))) {
    S.asgMini = !S.asgMini; document.body.classList.toggle('asgMini', S.asgMini);
    const b = $('asgPop').querySelector('.asgFold'); if (b) { b.textContent = S.asgMini ? '‹' : '›'; b.title = S.asgMini ? '広げる' : '小さくする'; }
  }
});
/* 右クリック：計画・実績のどちらの行のマスでも、その日のその工程の担当を開く */
document.addEventListener('contextmenu', e => {
  const td = e.target.closest('#kgBody td.d'); if (!td) return;
  const m = td.id.match(/^c-(\d+)-[pa]-(\d+)$/); if (!m) return;
  e.preventDefault(); S.asgMini = false; document.body.classList.remove('asgMini'); openAsg(+m[1], +m[2], td);
});
/* 担当・工程で探す：名前（または工程・機種）を入れると、その人が入っている計画のマスに印 */
function markHits() {
  document.querySelectorAll('#kgBody td.hit').forEach(x => x.classList.remove('hit'));
  const q = ($('asgQ') && $('asgQ').value || '').trim(), out = $('asgHits'); if (!out) return;
  if (!q || !S.K) { out.textContent = ''; return; }
  const K = S.K, byX = {}; K.rows.forEach((r, ri) => { byX[r.xlRow] = ri; });
  const kIdx = {}; K.dates.forEach((d, j) => { kIdx[G.isoDay(d)] = j; });
  let n = 0; const list = [];
  Object.keys(S.staff).forEach(xr => {
    const ri = byX[xr]; if (ri == null) return; const r = K.rows[ri];
    Object.keys(S.staff[xr]).forEach(iso => {
      const names = S.staff[xr][iso].join('、');
      if (!names.includes(q) && !(r.proc + r.model + r.co).includes(q)) return;
      const j = kIdx[iso]; if (j == null) return;
      const td = document.getElementById(`c-${ri}-p-${j}`); if (td) td.classList.add('hit');
      n++; if (list.length < 6 && K.dates[j].getTime() >= G.day0(S.today).getTime()) list.push(`${mdS(K.dates[j])} ${r.model} ${r.proc}：${names}`);
    });
  });
  out.textContent = n ? `${n} マス　${list.join('　')}` : '見つかりません';
}

/* ---------- 管理表の行を足す・直す（Excel をやめたあとも、機種・工程を足して「終了」にできる） ---------- */
/* 案件の見出し：No.5 JAL ／ DLE2 ／ 標準（54 台・27/09） */
function ankLabel(a) { return `${a.no ? 'No.' + esc(a.no) + '　' : ''}${esc(a.co)} ／ ${esc(a.model)} ／ ${esc(a.spec || '')}${a.order != null ? `（${fmt(a.order)} 台${a.hopeTxt ? '・' + esc(a.hopeTxt) : ''}）` : ''}`; }
function openRowEdit(ri) {
  const K = S.K, r = ri == null ? null : K.rows[ri], box = $('rowDlg');
  if (S.src !== 'html' || !S.kj) { flash('行を直すときは「HTML で入れる」に切り替えます'); return; }
  const ank = [];
  (K.anken || []).forEach(a => ank.push(a));
  K.rows.forEach(x => { if (!ank.some(a => a.co === x.co && a.model === x.model && a.spec === x.spec)) ank.push({ co: x.co, model: x.model, spec: x.spec, order: x.order }); });
  const v = r || {}, opt = (arr, cur) => arr.map(x => `<option${x === cur ? ' selected' : ''}>${esc(x)}</option>`).join('');
  box.innerHTML = `<div class="dlg"><h3>${r ? '行を直す' : '工程を足す'}</h3>
    ${r ? '' : `<label>案件（案件マスタ）<select id="rdAnken">${ank.map((a, i) => `<option value="${i}">${ankLabel(a)}</option>`).join('')}</select></label>`}
    ${r ? `<label>会社名<input id="rdCo" value="${esc(v.co)}"></label><label>機種<input id="rdModel" value="${esc(v.model)}"></label><label>仕様<input id="rdSpec" value="${esc(v.spec)}"></label>
      <label>案件 No（どの受注の計画か）<select id="rdNo"><option value="">（番号なし：No の若い案件から自動で割り当て）</option>${ank.filter(a => a.no && a.co === v.co && a.model === v.model && (a.spec || '') === (v.spec || '')).map(a => `<option value="${esc(a.no)}"${a.no === v.ankenNo ? ' selected' : ''}>${ankLabel(a)}</option>`).join('')}</select></label>` : ''}
    ${r ? '' : `<label${S.insAt != null ? ' hidden' : ''}>入れる場所<select id="rdPos"></select></label>`}
    <label>班<select id="rdHan">${opt(G.HAN_ORDER, v.han || G.HAN_ORDER[0])}</select></label>
    <label>工程<input id="rdProc" value="${esc(v.proc || '')}" placeholder="例：刻み、総組"></label>
    <label>状態<select id="rdState">${opt(['進行中', '終了'], v.state || '進行中')}</select></label>
    <label>内外<select id="rdInout">${opt(['内作', '外作'], v.inout || '内作')}</select></label>
    <div class="sub">「終了」にすると、管理表・印刷・当て込みの候補から外れます（行は消えません）。</div>
    <div style="display:flex;gap:8px;justify-content:flex-end;margin-top:10px"><button class="btn ghost" data-rd="cancel">やめる</button><button class="btn" data-rd="ok">${r ? '直す' : '足す'}</button></div></div>`;
  box.hidden = false; S.rdRi = ri; S.rdAnk = ank;
  if (!r) {
    const fill = () => fillPos(ank[+$('rdAnken').value]); $('rdAnken').onchange = fill;
    /* 行の左の ＋ から開いたとき：その行の案件・その行の上を選んでおく */
    const at = S.insAt, below = S.insBelow; S.insAt = null; S.insBelow = false;
    if (at != null) {
      const x = K.rows[at], ai0 = x.ankenNo ? ank.findIndex(a => a.no === x.ankenNo) : -1, ai = ai0 >= 0 ? ai0 : ank.findIndex(a => a.co === x.co && a.model === x.model && (a.spec || '') === (x.spec || ''));
      const ai2 = ai >= 0 ? ai : ank.findIndex(a => a.co === x.co && a.model === x.model);
      if (ai2 >= 0) $('rdAnken').value = String(ai2);
      fill();
      const grp = rdGroup(ank[+$('rdAnken').value]), k = grp.indexOf(at);
      if (below && k >= 0) $('rdPos').value = String(at); else if (k === 0) $('rdPos').value = 'first'; else if (k > 0) $('rdPos').value = String(grp[k - 1]);
      $('rdHan').value = x.han || $('rdHan').value;
      { const nt = document.createElement('div'); nt.className = 'sub'; nt.textContent = `「${x.proc}」の${below ? '下' : '上'}に足します`; $('rdPos').parentElement.after(nt); }
    } else fill();
  }
}
/* 足す工程を入れる場所：その機種の今の工程の並びから選ぶ */
function rdGroup(a) {
  const K = S.K, mk = G.modelKey(a);
  return G.sortByModel(K.rows, K.rows.map((x, i) => i).filter(i => G.modelKey(K.rows[i]) === mk), K.rowOrd);
}
function fillPos(a) {
  const K = S.K, grp = rdGroup(a);
  $('rdPos').innerHTML = (grp.length ? `<option value="first">いちばん上</option>` : '') + grp.map((i, n) => `<option value="${i}"${n === grp.length - 1 ? ' selected' : ''}>「${esc(K.rows[i].proc)}」${K.rows[i].han ? '（' + esc(K.rows[i].han) + '）' : ''} の下</option>`).join('') || '<option value="last">（まだ工程がない）</option>';
}
document.addEventListener('click', e => {
  const b = e.target.closest('#rowDlg [data-rd]'); if (!b) return;
  if (b.dataset.rd === 'ok') {
    const K = S.K, g = id => ($(id) ? $(id).value.trim() : '');
    if (!g('rdProc')) { alert('工程名を入れてください'); return; }
    let r;
    if (S.rdRi == null) {
      const a = S.rdAnk[+g('rdAnken')], n = K.dates.length;
      const maxX = Math.max(5, ...K.rows.map(x => x.xlRow));
      r = { xlRow: maxX + 2, co: a.co, model: a.model, spec: a.spec, order: a.order, before: null, staff: '', memo: '', cls: '', target: (K.rows.find(x => x.co === a.co && x.model === a.model) || {}).target || null,
            plan: Array(n).fill(null), rec: Array(n).fill(null), act: Array(n).fill(null), added: true, ankenNo: a.no || '' };
      var grp = rdGroup(a), pos = g('rdPos');
      K.rows.push(r);
    } else { r = K.rows[S.rdRi]; var oldKey = G.rowKey(r), oldMk = G.modelKey(r); r.co = g('rdCo'); r.model = g('rdModel'); r.spec = g('rdSpec'); r.ankenNo = g('rdNo'); }
    r.han = g('rdHan'); r.cls = r.han.replace(/班$/, ''); r.proc = g('rdProc'); r.state = g('rdState') === '終了' ? '終了' : '進行中'; r.inout = g('rdInout');
    if (S.rdRi == null && grp.length) {
      /* 選んだ場所に入れる（その機種の並びを HTML で覚える） */
      const ri = K.rows.length - 1, at = pos === 'first' ? 0 : grp.indexOf(+pos) + 1;
      grp.splice(at < 0 ? grp.length : at, 0, ri);
      K.rowOrd = Object.assign({}, K.rowOrd || {}); K.rowOrd[G.modelKey(r)] = grp.map(i => G.rowKey(K.rows[i]));
    } else if (S.rdRi != null && K.rowOrd && K.rowOrd[oldMk]) {
      /* 行を直して印が変わったら、並びの中の印も直す（機種を変えたらその機種の最後へ） */
      K.rowOrd = Object.assign({}, K.rowOrd); const l = K.rowOrd[oldMk].slice(), n = l.indexOf(oldKey);
      if (G.modelKey(r) === oldMk) { if (n >= 0) l[n] = G.rowKey(r); } else if (n >= 0) l.splice(n, 1);
      K.rowOrd[oldMk] = l;
    }
    S.rowEdits[r.xlRow] = S.rdRi == null ? '追加' : '変更';
    renderKanri(); updTrial();
  }
  $('rowDlg').hidden = true;
});
document.addEventListener('dblclick', e => {
  const td = e.target.closest('#kgBody tr.pl td.fx'); if (!td) return;
  const tr = td.closest('tr'); openRowEdit(+tr.dataset.ri);
});


/* ---------- 本番に切り替える（Excel をやめる） ----------
   最後に Excel から同期（計画・実績・当て込み・マスタ）してから、保存ファイルに「本番」の印を付ける。
   本番では Excel を読まない。受注数・月目標・人は HTML のマスタから。休日は会社の予定表と祝日から */
function renderHonbanBox() {
  const box = $('honbanBox'); if (!box) return;
  if (S.sample) { box.innerHTML = '<div class="sub">見本データでは切り替えません。</div>'; return; }
  if (S.honban) {
    box.innerHTML = `<div class="sub">今は<b>本番</b>です（Excel は使っていません）。</div>` + (UNLOCK ? '<button class="btn ghost" id="toTrial">試行に戻す（Excel をまた読む）</button>' : '');
    if ($('toTrial')) $('toTrial').onclick = () => setHonban(false);
    return;
  }
  const ready = S.kj && S.tj && S.wb;
  box.innerHTML = `<div class="warn"><b>切り替えると Excel は使わなくなります（Excel の入力は HTML に入りません）。</b><span class="todo">→ 工場・営業に「今日から HTML に入れる」と伝えてから押してください</span></div>
    <button class="btn" id="toHonban"${ready ? '' : ' disabled'}>本番に切り替える（最後に Excel から取り込んでから）</button>
    ${ready ? '' : '<div class="sub">「HTML で入れる（試行）」で、管理表とマスタ・営業の保存ファイルを作ってから押せます。</div>'}`;
  if ($('toHonban')) $('toHonban').onclick = () => setHonban(true);
}
async function setHonban(on) {
  if (on) {
    if (!confirm('本番に切り替えます。\n最後に Excel の中身（計画・実績・当て込み・マスタ）を取り込み、そのあとは Excel を使いません。よろしいですか？')) return;
    if (!confirm('もう一度確認します。工場・営業に「今日から HTML に入れる」と伝えましたか？')) return;
    if (S.src !== 'html') setSrc('html');
    await syncExcel(true); await syncTabsBtn(true); await loadKj();
  } else if (!confirm('試行に戻します（Excel をまた読みます）。よろしいですか？')) return;
  const js = S.kj.js; js.honban = on; js.log = (js.log || []).concat([{ at: new Date().toISOString(), by: who(), kind: on ? '本番に切り替え' : '試行に戻す' }]);
  try { await putKj(js, S.kj.etag); alert(on ? '本番に切り替えました。読み直します。' : '試行に戻しました。読み直します。'); location.reload(); }
  catch (e) { alert('できませんでした：' + e.message); }
}


/* ---------- 案件サマリ（見るだけ・自動）：何を何月に何台作るか。受注数と合っているか。年度の合計。希望納期に間に合うか ---------- */
/* 希望納期の文字から日付：2027/3/10、27/09（年 2 けた・月まで）、2027年9月 など。いくつも書いてあれば最初の日付 */
function parseHope(x) {
  if (x == null || x === '') return null;
  if (typeof x === 'number') return new Date(XL_EPOCH + x * 864e5);
  const s = String(x).normalize('NFKC');
  let m = s.match(/(\d{4})[\/\-.年](\d{1,2})(?:[\/\-.月](\d{1,2}))?/); if (m) return new Date(+m[1], +m[2] - 1, +(m[3] || 1));
  m = s.match(/(?:^|[^\d])(\d{2})[\/\-.](\d{1,2})(?:[\/\-.](\d{1,2}))?/); if (m && +m[2] >= 1 && +m[2] <= 12) return new Date(2000 + +m[1], +m[2] - 1, +(m[3] || 1));
  return null;
}
function hopeOf(g) {
  /* 希望納期＝案件マスタの「納期」（E 列）。日付で入れる */
  const sh = S.tj && S.tj.js.sheets['案件マスタ']; if (!sh) return null;
  for (let r = 5; r <= 104; r++) {
    const c = a => { const x = sh.cells[a + r]; return x ? String(x.v != null ? x.v : x.t).trim() : ''; };
    if (c('A') === g.co && c('B') === String(g.model) && c('C') === (g.spec || '')) {
      const x = sh.cells['E' + r]; if (!x) return null;
      return parseHope(typeof x.v === 'number' ? x.v : x.t);
    }
  }
  return null;
}
/* 中長期販売計画（いちばん右の「更新 工場回答」の表）を 案件の印 → { 'YYYYMM': 台数 } にまとめる */
function longPlanOf(fy) {
  const sh = S.tj && S.tj.js.sheets['中長期販売計画']; if (!sh) return null;
  const lp = G.parseLongPlan(sh.cells, fy), by = {};
  lp.items.forEach(x => { const k = G.longKey(x.co, x.model); const o = by[k] || (by[k] = { co: x.co, model: x.model, ym: {}, tot: 0 }); o.ym[x.ym] = (o.ym[x.ym] || 0) + x.q; o.tot += x.q; });
  return { title: lp.title, by };
}
/* 案件マスタ（5〜104 行、A 会社名・B 機種）に入っている案件の印 */
function masterKeys() {
  const sh = S.tj && S.tj.js.sheets['案件マスタ'], ks = new Set(); if (!sh) return ks;
  for (let r = 5; r <= 104; r++) { const a = sh.cells['A' + r], b = sh.cells['B' + r]; if (a && b && String(a.t).trim()) ks.add(G.longKey(a.t, b.t)); }
  return ks;
}
function addToMaster(co, model) {
  const sh = S.tj && S.tj.js.sheets['案件マスタ']; if (!sh) return flash('案件マスタがまだありません');
  if (S.src !== 'html' || S.sample) return flash('入れるときは「HTML で入れる」に切り替えます');
  const tx = k => sh.cells[k] ? String(sh.cells[k].t == null ? '' : sh.cells[k].t).trim() : '';
  for (let r = 5; r <= 104; r++) { if (!tx('A' + r) && !tx('B' + r)) { tgSet('A' + r, co, '案件マスタ'); tgSet('B' + r, model, '案件マスタ'); renderTabs(); updTrial && updTrial(); flash(`案件マスタの ${r} 行目に「${co} ${model}」を足しました（まだ保存していません）`); return; } }
  flash('案件マスタに空いている行がありません');
}
document.addEventListener('click', e => { const b = e.target.closest && e.target.closest('[data-lpadd]'); if (!b) return; const [co, model] = JSON.parse(b.dataset.lpadd); addToMaster(co, model); });
document.addEventListener('change', e => { const f = e.target.closest && e.target.closest('[data-asf]'); if (!f || !S.as) return; const k = f.dataset.asf; S.as[k] = k === 'ended' || k === 'allocAll' ? f.checked : f.value; renderAnkenSum(); });
document.addEventListener('click', e => { const m = e.target.closest && e.target.closest('[data-asm]'); if (!m || !S.as) return; const i = +m.dataset.asm; S.as.month = S.as.month === i ? null : i; renderAnkenSum(); });
document.addEventListener('click', e => { const h = e.target.closest && e.target.closest('th[data-ass]'); if (!h || !S.as) return; const k = h.dataset.ass; if (S.as.sort === k) S.as.dir = -S.as.dir; else { S.as.sort = k; S.as.dir = 1; } renderAnkenSum(); });
/* ---------- 販売計画：案件マスタの案件を、月に何台つくるか割り当てる ----------
   左＝月（4月〜3月）、右＝まだ割り当てが残っている案件。右の案件を左の月へドラッグ → 何台入れるか選ぶ。
   入れた台数は案件マスタの月の手入力欄（Y〜AJ）。過ぎた月は実績（割り当て済みとみなす）。残り＝受注数 − 実績 − 今月からの割り当て */
/* 販売計画の台数を入れる列：2026 年度＝案件マスタの Y〜AJ（もとの月目標の手入力欄）、2027 年度から＝AY 列から 12 列ずつ */
const SP_FY_MAX = 2029;
function encCol(n) { let s = ''; n++; while (n > 0) { const k = (n - 1) % 26; s = String.fromCharCode(65 + k) + s; n = Math.floor((n - 1) / 26); } return s; }
function spCol(fy, i) { return fy <= 2026 ? encCol(24 + i) : encCol(50 + (fy - 2027) * 12 + i); }
function spYm(fy, i) { return String(fy + (i >= 9 ? 1 : 0)) + String(((3 + i) % 12) + 1).padStart(2, '0'); }
function spNowYm() { const t = S.today || new Date(); return String(t.getFullYear()) + String(t.getMonth() + 1).padStart(2, '0'); }
/* ---------- 販売計画：案件マスタの案件を、月に何台つくるか割り当てる ----------
   左＝月（上から 4 月〜3 月）。右＝まだ割り当てが残っている案件（No の順。絞り込みあり。下に動かしても付いてくる）。
   右の案件を左の月の枠へドラッグ → 何台入れるか選ぶ。過ぎた月は 2026年度計画の台数（割り当て済み）。
   残り＝受注数 −（過ぎた月の台数と実績の多いほう）− 今月から先の割り当て（ほかの年度も含む） */
function renderSalesPlan(edit) {
  const K = S.K, box = $('tbBody'); if (!K || !S.tj) { box.innerHTML = '<div class="sub">案件マスタがまだありません</div>'; return; }
  const t = S.today, fy0 = t.getMonth() >= 3 ? t.getFullYear() : t.getFullYear() - 1, nowYm = spNowYm();
  const want = [fy0 - 1, fy0, fy0 + 1, fy0 + 2];
  if ([...$('tbFy').options].map(o => +o.value).join() !== want.join()) $('tbFy').innerHTML = want.map(y => `<option value="${y}"${y === fy0 ? ' selected' : ''}>${y}年度（${y}/4〜${y + 1}/3）</option>`).join('');
  const fy = +$('tbFy').value, mons = []; for (let i = 0; i < 12; i++) mons.push(((3 + i) % 12) + 1);
  const past = i => spYm(fy, i) < nowYm, canEd = edit && fy >= 2026 && fy <= SP_FY_MAX;
  const all = G.ankenSummary(K, fy, S.today, hopeOf).filter(g => (g.mrow || g.prev) && g.order != null);
  all.forEach(g => {
    const tg = g.target || {}; let pastSum = 0, futSum = 0;
    Object.keys(tg).forEach(k => { if (k.replace('-', '') < nowYm) pastSum += tg[k]; else futSum += tg[k]; });
    g.pastDone = Math.max(pastSum, g.actTotal); g.fut = futSum; g.remain = g.order - g.pastDone - futSum;
    g.m = mons.map((_, i) => { const k = spYm(fy, i); return tg[k.slice(0, 4) + '-' + k.slice(4)] || 0; });
  });
  S.spList = all; S.spFy = fy;
  const lab = g => `${g.prev ? '前の受注 ' : g.no ? 'No.' + esc(g.no) + ' ' : ''}${esc(g.co)} ${esc(g.model)}${g.spec && g.spec !== '標準' ? ' ' + esc(g.spec) : ''}`;
  /* 左：月の枠（上から下へ） */
  const left = mons.map((m, i) => {
    const items = all.filter(g => g.m[i] > 0).sort((a, b) => (+a.no || 9e9) - (+b.no || 9e9));
    const tot = items.reduce((s, g) => s + g.m[i], 0), p = past(i);
    return `<div class="spMon${p ? ' spPast' : ''}" data-spm="${i}"><div class="spMonH"><b>${spYm(fy, i).slice(0, 4)}年 ${m}月</b>${p ? '<span class="sub">過ぎた月</span>' : ''}<span class="spTot">${tot ? fmt(tot) + ' 台' : ''}</span></div>
      <div class="spChips">${items.map(g => `<span class="spChip${p ? ' past' : ''}"${!p && canEd ? ` data-spg="${all.indexOf(g)}" data-spm="${i}" title="押すと台数を直す（0 で取り消し）"` : ''}>${lab(g)} <b>${fmt(g.m[i])}</b>台</span>`).join('') || (p ? '' : `<span class="sub">${canEd ? '右の案件をここへドラッグ' : ''}</span>`)}</div></div>`;
  }).join('');
  /* 右：まだ割り当てが残っている案件（No の順・絞り込み） */
  const F = S.spF || (S.spF = { q: '', st: '' });
  const rest = all.filter(g => !g.ended && g.remain > 0 && (!F.st || g.status === F.st) && (!F.q || `${g.no} ${g.co} ${g.model} ${g.spec}`.toLowerCase().includes(F.q.toLowerCase())))
    .sort((a, b) => (+a.no || 9e9) - (+b.no || 9e9) || a.mIdx - b.mIdx);
  const right = `<div class="spSide"><div class="spSideH">まだ割り当てがある案件 <b>${rest.length}</b> 件</div>
    <div class="spF"><input id="spQ" placeholder="No・会社名・機種で絞り込み" value="${esc(F.q)}"><select id="spSt"><option value="">すべて</option><option${F.st === '受注' ? ' selected' : ''}>受注</option><option${F.st === '未受注' ? ' selected' : ''}>未受注</option></select></div>
    ${rest.map(g => `<div class="spCard${g.status === '未受注' ? ' mi' : ''}"${canEd ? ` draggable="true" data-spd="${all.indexOf(g)}"` : ''}><div><b>${lab(g)}</b>${g.status === '未受注' ? ' <span class="stc mi">未受注</span>' : ''}</div><div class="sub">受注 ${fmt(g.order)}・済み ${fmt(g.pastDone)}・<b class="ng">残り ${fmt(g.remain)}</b>${g.hopeTxt ? '・希望 ' + esc(g.hopeTxt) : ''}</div></div>`).join('') || '<div class="sub" style="padding:12px">割り当てが残っている案件はありません</div>'}</div>`;
  const imp = canEd && fy === 2026 ? `<div class="mfBar"><button class="btn ghost" id="spImp">📥 2026年度計画の台数を入れる（今月〜3月）</button></div>` : '';
  box.innerHTML = `${imp}<div class="spWrap"><div class="spLeft">${left}</div>${right}</div>`;
  $('tbInfo').innerHTML = fy < 2026 ? '<b class="ng">この年度は見るだけです。</b>' : '';
}
document.addEventListener('input', e => { if (e.target.id !== 'spQ') return; S.spF.q = e.target.value; const pos = e.target.selectionStart; renderTabs(); const q = $('spQ'); if (q) { q.focus(); q.setSelectionRange(pos, pos); } });
document.addEventListener('change', e => { if (e.target.id !== 'spSt') return; S.spF.st = e.target.value; renderTabs(); });
/* 2026年度計画の今月〜3月の台数を（中長期は 2026年度計画と機種名・月の分け方が違い二重になるので使わない）、販売計画（案件マスタ Y〜AJ）の空いている月に入れる */
function spSources() {
  const nowYm = spNowYm(), nm = x => String(x || '').normalize('NFKC').replace(/\s+/g, '');
  return fyRows().map(row => { const ym = {}; Object.keys(row.ym).forEach(y => { if (row.ym[y] && y.replace('-', '') >= nowYm) ym[y] = row.ym[y]; }); return { row, sec: row.sec, names: row.names, model: nm(row.model), ym }; }).filter(s => Object.keys(s.ym).length);
}
function spImport() {
  const K = S.K; if (!K || !K.anken) return;
  const nm = x => String(x || '').normalize('NFKC').replace(/\s+/g, ''), ank = K.anken.filter(a => a.mrow && !a.ended);
  const groups = {}, miss = [], log = [];
  spSources().forEach(s => {
    /* 会社名は（旧○○）の名前も含めて探す。メッキ（フルメッキ・FM）かどうかが同じ案件を優先 */
    /* 案件マスタの K・L が当たる案件と、K・L のない案件で会社名・機種が合うもの */
    let c = ank.filter(a => a.kCo ? klMatch(a, s.row) : s.names.some(n => fyKey(a.co, a.model) === fyKey(n, s.model)));
    if (!c.length) { if (s.sec === 'GSE') miss.push(`${s.names[0]} ${s.model}`); return; }
    const pl = x => /メッキ|FM/i.test(nm(x)), ex = c.filter(a => pl(a.model + a.spec) === pl(s.model)); if (ex.length) c = ex;
    c.sort((a, b) => (+a.no || 9e9) - (+b.no || 9e9) || a.mrow - b.mrow);
    const gk = c.map(a => a.mrow).join(','), g = groups[gk] || (groups[gk] = { c, ym: {} });
    Object.keys(s.ym).forEach(y => { g.ym[y] = (g.ym[y] || 0) + s.ym[y]; });
  });
  Object.keys(groups).forEach(gk => {
    const { c, ym } = groups[gk], rem = c.map(a => (a.order || 0) - Object.values(a.target || {}).reduce((x, y) => x + y, 0));
    Object.keys(ym).sort().forEach(y => {
      if (c.some(a => a.target && a.target[y])) return;   // もう台数が入っている月はそのまま
      const i = (+y.slice(5) + 8) % 12; let q = ym[y];
      c.forEach((a, n) => { if (q <= 0) return; const x = n === c.length - 1 ? q : Math.min(Math.max(0, rem[n]), q); if (x <= 0) return; rem[n] -= x; q -= x; tgSet(spCol(2026, i) + a.mrow, String(x), '案件マスタ'); log.push(`${+y.slice(5)}月　${a.no ? 'No.' + a.no + ' ' : ''}${a.co} ${a.model}　${x} 台`); });
    });
  });
  S.tcalc = null; applyHonban(S.K); renderTabs(); updTrial();
  const d = $('spDlg') || (() => { const x = document.createElement('div'); x.id = 'spDlg'; x.className = 'dlgBg'; document.body.appendChild(x); return x; })();
  d.innerHTML = `<div class="dlg"><h3>${log.length ? log.length + ' か所に入れました（まだ保存していません）' : '入れるところはありませんでした'}</h3>${log.length ? `<div class="sub" style="max-height:300px;overflow:auto;white-space:pre-line">${esc(log.join('\n'))}</div>` : '<div class="sub">台数の入っていない月がないか、案件マスタにない機種です。</div>'}${miss.length ? `<div class="sub" style="margin-top:8px"><b>案件マスタにないので入れていない：</b>${esc(miss.join('、'))}</div>` : ''}<div class="sub" style="margin-top:8px">よければ「💾 マスタを保存」。やめるなら Ctrl+Z。</div><div style="display:flex;justify-content:flex-end;margin-top:10px"><button class="btn" data-spok="cancel">閉じる</button></div></div>`;
  d.hidden = false; S.spAsk = null;
}
document.addEventListener('click', e => { if (e.target.id !== 'spImp') return; if (!(S.src === 'html' && !S.sample)) return flash('入れるときは「HTML で入れる」に切り替えます'); if (confirm('2026年度計画の今月〜3月の台数を、台数が入っていない月に入れます。よろしいですか？（保存するまで確定しません）')) spImport(); });
/* 台数を聞く小さな窓 */
function spAsk(g, i, cur) {
  const d = $('spDlg') || (() => { const x = document.createElement('div'); x.id = 'spDlg'; x.className = 'dlgBg'; document.body.appendChild(x); return x; })();
  const m = ((3 + i) % 12) + 1, room = g.remain + (cur || 0);
  d.innerHTML = `<div class="dlg"><h3>${m}月に入れる台数</h3><div><b>${g.no ? 'No.' + esc(g.no) + ' ' : ''}${esc(g.co)} ${esc(g.model)} ${esc(g.spec || '')}</b></div>
    <div class="sub">受注 ${fmt(g.order)} 台・済み ${fmt(g.pastDone)} 台・ほかの月に ${fmt(g.fut - (cur || 0))} 台 → 入れられるのは <b>${fmt(Math.max(0, room))}</b> 台</div>
    <label style="margin-top:8px">${m}月の台数<input id="spQty" type="number" min="0" step="1" value="${cur || Math.max(0, room)}"></label>
    <div style="display:flex;gap:8px;justify-content:flex-end;margin-top:10px">${cur ? '<button class="btn ghost" data-spok="0">取り消す</button>' : ''}<button class="btn ghost" data-spok="cancel">やめる</button><button class="btn" data-spok="ok">入れる</button></div></div>`;
  d.hidden = false; S.spAsk = { g, i }; const q = $('spQty'); q.focus(); q.select();
  q.onkeydown = e => { if (e.key === 'Enter') d.querySelector('[data-spok="ok"]').click(); if (e.key === 'Escape') d.hidden = true; };
}
document.addEventListener('click', e => {
  const b = e.target.closest && e.target.closest('#spDlg [data-spok]'); if (!b) return;
  const d = $('spDlg'), a = S.spAsk; d.hidden = true; if (!a || b.dataset.spok === 'cancel') return;
  const v = b.dataset.spok === '0' ? 0 : Math.round(+$('spQty').value); if (!(v >= 0)) { flash('0 以上の数を入れてください'); return; }
  const room = a.g.remain + (a.g.m[a.i] || 0); if (v > room && !confirm(`受注数を ${fmt(v - room)} 台こえます。入れますか？`)) return;
  tgSet(spCol(S.spFy, a.i) + a.g.mrow, v ? String(v) : '', '案件マスタ'); S.tcalc = null; applyHonban(S.K); renderTabs(); updTrial();
});
document.addEventListener('click', e => {
  const c = e.target.closest && e.target.closest('#tbBody .spChip[data-spg]'); if (!c || S.tbName !== '販売計画' || !(S.src === 'html' && !S.sample)) return;
  const g = S.spList[+c.dataset.spg], i = +c.dataset.spm; spAsk(g, i, g.m[i] || 0);
});
document.addEventListener('dragstart', e => { const c = e.target.closest && e.target.closest('[data-spd]'); if (!c) return; S.spDrag = +c.dataset.spd; e.dataTransfer.setData('text/plain', 'sp'); e.dataTransfer.effectAllowed = 'copy'; c.classList.add('dragging'); });
document.addEventListener('dragend', e => { const c = e.target.closest && e.target.closest('[data-spd]'); if (c) c.classList.remove('dragging'); document.querySelectorAll('.spHover').forEach(x => x.classList.remove('spHover')); });
document.addEventListener('dragover', e => {
  if (S.spDrag == null) return; const c = e.target.closest && e.target.closest('#tbBody .spMon[data-spm]'); if (!c) return;
  if (c.classList.contains('spPast')) return; e.preventDefault(); e.dataTransfer.dropEffect = 'copy';
  const i = c.dataset.spm; document.querySelectorAll('.spHover').forEach(x => { if (x.dataset.spm !== i) x.classList.remove('spHover'); }); c.classList.add('spHover');
});
document.addEventListener('drop', e => {
  if (S.spDrag == null) return; const c = e.target.closest && e.target.closest('#tbBody .spMon[data-spm]'); const gi = S.spDrag; S.spDrag = null;
  document.querySelectorAll('.spHover').forEach(x => x.classList.remove('spHover'));
  if (!c || c.classList.contains('spPast')) return; e.preventDefault();
  const g = S.spList[gi], i = +c.dataset.spm; spAsk(g, i, g.m[i] || 0);
});
function renderAnkenSum() {
  const K = S.K || S.xl, box = $('tbBody'); if (!K) { box.innerHTML = ''; return; }
  const t = S.today, fy0 = t.getMonth() >= 3 ? t.getFullYear() : t.getFullYear() - 1;
  if (!$('tbFy').options.length) $('tbFy').innerHTML = [fy0 - 1, fy0, fy0 + 1].map(y => `<option value="${y}"${y === fy0 ? ' selected' : ''}>${y}年度（${y}/4〜${y + 1}/3）</option>`).join('');
  const fy = +$('tbFy').value, list = G.ankenSummary(K, fy, S.today, hopeOf), LP = longPlanOf(fy), lpUsed = new Set(), nowYm = String(t.getFullYear()) + String(t.getMonth() + 1).padStart(2, '0'), mons = []; for (let i = 0; i < 12; i++) mons.push(((3 + i) % 12) + 1);
  const ds = d => d ? `${d.getFullYear()}/${d.getMonth() + 1}/${d.getDate()}` : '';
  const n0 = x => x ? fmt(x) : '';
  const sum = a => a.reduce((x, y) => x + y, 0);
  /* 1 案件 2 行（計画・実績）。合計は年度に関係ない累計。受注との差＝見込み（今日までの実績＋明日からの計画）− 受注 */
  const T = { order: 0, diff: 0, v: { prev: 0, m: Array(12).fill(0), next: 0, tot: 0 }, p: { prev: 0, m: Array(12).fill(0), next: 0, tot: 0 }, a: { prev: 0, m: Array(12).fill(0), next: 0, tot: 0 }, s: { prev: 0, m: Array(12).fill(0), next: 0, tot: 0, amt: 0, ma: Array(12).fill(0) } };
  /* 売上（SMILE）：読んであれば 1 案件 3 行目に「売上」の台数（金額は小さく） */
  const SL = S.sales, RS = SL ? 4 : 3, man = x => x ? (Math.round(x / 1e4)).toLocaleString() + '万' : '';
  const ymOf = i => String(fy + (i >= 9 ? 1 : 0)) + String(((3 + i) % 12) + 1).padStart(2, '0');
  const salesRow = g => {
    const so = g.so || G.salesOf(SL, g.co, g.model, (K.salesMap || {})[G.targetKey(g.co, g.model, g.spec)]);
    const m = mons.map((_, i) => so.ym[ymOf(i)] || { q: 0, a: 0 });
    let prev = 0, next = 0, tot = 0, amt = 0, pa = 0;
    Object.keys(so.ym).forEach(ym => { const v = so.ym[ym]; tot += v.q; amt += v.a; if (ym < ymOf(0)) { prev += v.q; pa += v.a; } else if (ym > ymOf(11)) next += v.q; });
    const fq = sum(m.map(x => x.q)), fa = sum(m.map(x => x.a));
    T.s.prev += prev; T.s.next += next; T.s.tot += tot; T.s.amt += amt; m.forEach((x, i) => { T.s.m[i] += x.q; T.s.ma[i] += x.a; });
    const tip = `売上明細（SMILE）の「台」の行。得意先：${so.cust}（${so.hits.join('、') || '見つからない'}）／品目コード：${so.code}。押すとひも付けを直せる`;
    return `<tr class="asS"><td><span class="kb kbS" data-salesfix="${esc(G.targetKey(g.co, g.model, g.spec))}" data-co="${esc(g.co)}" data-model="${esc(g.model)}" title="${esc(tip)}">売上${so.hits.length ? '' : '？'}</span></td><td class="n">${n0(prev)}${pa ? `<small>${man(pa)}</small>` : ''}</td>${m.map(x => `<td class="n">${n0(x.q)}${x.a ? `<small>${man(x.a)}</small>` : ''}</td>`).join('')}<td class="n"><b>${n0(tot)}</b>${amt ? `<small>${man(amt)}</small>` : ''}</td><td class="n"><b>${n0(fq)}</b>${fa ? `<small>${man(fa)}</small>` : ''}</td><td class="n">${n0(next)}</td></tr>`;
  };
  /* 売上（SMILE）が受注数まで立っている案件は生産終了とみなす（同じ機種の案件が複数なら納期の早い順に） */
  if (SL) {
    /* 同じ会社・機種の売上は 1 つなので、古い月から順に、納期の早い案件の受注数まで割り当てる（2 つの案件に同じ売上を出さない） */
    /* 得意先と品目コードが同じ案件（例：JAL EEP と JAL EEP フルメッキ）は、同じ売上の行を見ているので 1 つにまとめて割り当てる */
    const byKey = {}, soOf = {};
    list.forEach(g => { const k = G.targetKey(g.co, g.model, g.spec), so = G.salesOf(SL, g.co, g.model, (K.salesMap || {})[k]), sk = so.cust + '|' + so.code; soOf[sk] = so; (byKey[sk] = byKey[sk] || []).push(g); });
    Object.keys(byKey).forEach(k => {
      const gs = byKey[k], so = soOf[k];
      gs.forEach(g => { g.so = { cust: so.cust, hits: so.hits, code: so.code, ym: {} }; });
      let i = 0, room = gs[0].order != null ? gs[0].order : Infinity;
      /* 前の年度までの売上は前の受注の分なので、今年度の案件には割り当てない */
      Object.keys(so.ym).sort().filter(ym => ym >= ymOf(0)).forEach(ym => {
        let q = so.ym[ym].q, a = so.ym[ym].a; const unit = q ? a / q : 0;
        while (q > 1e-9) {
          if (i < gs.length - 1 && room <= 1e-9) { i++; room = gs[i].order != null ? gs[i].order : Infinity; continue; }
          const take = i === gs.length - 1 ? q : Math.min(q, room);
          const o = gs[i].so.ym[ym] || (gs[i].so.ym[ym] = { q: 0, a: 0 }); o.q += take; o.a += unit ? take * unit : a; q -= take; room -= take;
        }
      });
      gs.forEach(g => { const tot = Object.values(g.so.ym).reduce((s, v) => s + v.q, 0); g.sold = !!g.order && tot >= g.order; });
    });
  }
  /* 管理表に完組の実績がない過ぎた月は、中長期（工場回答）の台数で埋める（斜体）。同じ機種の案件が複数なら最初の案件だけ。受注数を超えない */
  list.forEach(g => {
    g.lpm = Array(12).fill(0);
    const lk = G.longKey(g.co, g.model), lo = LP && !lpUsed.has(lk) && LP.by[lk]; if (!lo) return;
    lpUsed.add(lk);
    let room = g.order != null ? Math.max(0, g.order - g.actTotal) : Infinity;
    mons.forEach((_, i) => { const ym = ymOf(i); if (room > 0 && ym < nowYm && !g.mAct[i] && lo.ym[ym]) { const x = Math.min(room, lo.ym[ym]); g.lpm[i] = x; room -= x; } });
    const add = sum(g.lpm); if (add) { g.mAct = g.mAct.map((x, i) => x + g.lpm[i]); g.actTotal += add; g.months = g.months.map((x, i) => x + g.lpm[i]); g.total += add; }   // 工場計画（着地）も過ぎた月は実績
  });
  /* 絞り込み・並べ替え */
  const AS = S.as || (S.as = { co: '', model: '', spec: '', st: '', ended: true, sort: 'no', dir: 1, month: null });
  const uniq = f => [...new Set(list.map(f).filter(Boolean))].sort((a, b) => String(a).localeCompare(String(b), 'ja'));
  const isEnd = g => g.ended || g.sold;
  const shown = list.filter(g => (!AS.co || g.co === AS.co) && (!AS.model || g.model === AS.model) && (!AS.spec || (g.spec || '') === AS.spec) && (!AS.st || g.status === AS.st) && (AS.ended || !isEnd(g)) && (AS.month == null || g.mAct[AS.month] > 0 || g.months[AS.month] > 0 || g.sPlan[AS.month] > 0));
  const SK = { st: g => g.status, no: g => g.no ? +g.no || 9e9 : 1e10 + (g.mIdx || 0), co: g => g.co, model: g => g.model, spec: g => g.spec || '', order: g => g.order || 0, hope: g => g.hope ? g.hope.getTime() : 9e15, finish: g => g.finish ? g.finish.getTime() : 9e15, diff: g => g.diff == null ? -9e9 : g.diff };
  const sk = SK[AS.sort] || SK.no;
  shown.sort((a, b) => { const x = sk(a), y = sk(b); return (typeof x === 'number' && typeof y === 'number' ? x - y : String(x).localeCompare(String(y), 'ja')) * AS.dir; });
  const nEnd = list.filter(isEnd).length;
  const sel = (id, lb, arr, cur) => `<label>${lb} <select data-asf="${id}"><option value="">すべて</option>${arr.map(x => `<option${x === cur ? ' selected' : ''}>${esc(x)}</option>`).join('')}</select></label>`;
  const bar = `<div class="asBar">${sel('co', '会社名', uniq(g => g.co), AS.co)}${sel('model', '機種', uniq(g => g.model), AS.model)}${sel('spec', '仕様', uniq(g => g.spec), AS.spec)}${sel('st', 'ステータス', ['受注', '未受注'], AS.st)}<label><input type="checkbox" data-asf="ended"${AS.ended ? ' checked' : ''}> 生産終了も出す（${nEnd}件）</label>${AS.month != null ? `<button class="btn ghost" data-asm="${AS.month}">${mons[AS.month]}月に計画・実績がある案件だけ ✕</button>` : ''}</div>`;
  let body = '';
  shown.forEach(g => {
    const lpm = g.lpm;
    const pTot = g.total, cross = g.prevFy > 0 || g.nextFy > 0;
    const remain = g.order != null ? g.order - g.actTotal : 0;
    const judge = g.order == null ? '' : g.sold ? '<span class="ok">売上済み（生産終了）</span>' : g.ended && remain > 0 ? `<span class="ng">生産終了なのに<br>残 ${fmt(remain)} 台</span>` : g.ended ? '<span class="ok">生産終了</span>' : g.nRows && g.nEnded === g.nRows ? '<span class="ng">管理表に工程がない（工程を足す）</span>' : g.diff < 0 ? `<span class="ng">計画が ${fmt(-g.diff)} 台足りない</span>` : g.diff > 0 ? `<span class="ng">受注より ${fmt(g.diff)} 台多い</span>` : g.late > 0 ? `<span class="ng">希望納期より ${g.late} 日遅れ</span>` : g.hope && g.finish ? '<span class="ok">間に合う</span>' : '<span class="ok">受注どおり</span>';
    const L = `<td rowspan="${RS}" class="ankNo">${g.prev ? '<small title="案件マスタにない、もう終わった受注。2026年度計画の過ぎた月の台数">前の受注</small>' : esc(g.no || '')}${g.split ? '<sup class="sub" title="同じ会社・機種の案件が複数あるので、管理表の完組を案件 No の若い順に受注数まで割り当て（管理表の行に No を付ければその案件に入る）">分</sup>' : ''}</td><td rowspan="${RS}" class="stc ${g.status === '未受注' ? 'mi' : 'ju'}">${esc(g.status)}</td><td rowspan="${RS}">${esc(g.co)}</td><td rowspan="${RS}">${esc(g.model)}</td><td rowspan="${RS}">${esc(g.spec || '')}</td><td class="n" rowspan="${RS}">${fmt(g.order)}</td><td rowspan="${RS}">${esc(g.hopeTxt) || ds(g.hope)}</td><td rowspan="${RS}">${ds(g.finish)}</td><td rowspan="${RS}">${judge}</td>`;
    const dif = `<td class="n ${g.diff === 0 ? 'ok' : 'ng'}" rowspan="${RS}" title="見込み（今日までの実績＋明日からの計画）− 受注">${g.diff == null ? '' : (g.diff > 0 ? '+' : '') + fmt(g.diff)}</td>`;
    const vTot = sum(g.sPlan);
    body += `<tr class="asV">${L}<td><span class="kb kbV" title="営業がこの月に何台ほしいか（「販売計画」で入れた台数）">販売計画</span></td><td class="n"></td>${g.sPlan.map(x => `<td class="n">${n0(x)}</td>`).join('')}<td class="n"><b>${n0(vTot)}</b></td>${dif}<td class="n"><b>${n0(vTot)}</b></td><td class="n"></td></tr>`;
    body += `<tr class="asP"><td><span class="kb kbP" title="管理表の完組。今日までは実績、明日からは計画（管理表の「着地」と同じ。遅れて入れ直した計画を二重に数えない）">工場計画</span></td><td class="n">${n0(g.prevFy)}</td>${g.months.map((x, i) => { const sv = g.sPlan[i], lack = sv > 0 && x < sv && ymOf(i) >= nowYm; return `<td class="n${lack ? ' lack' : ''}"${lack ? ` title="販売計画 ${fmt(sv)} 台に ${fmt(sv - x)} 台足りない"` : ''}>${n0(x)}</td>`; }).join('')}<td class="n"><b>${fmt(pTot)}</b></td><td class="n"><b>${n0(sum(g.months))}</b>${cross ? '<br><small class="sub">年度またぎ</small>' : ''}</td><td class="n">${n0(g.nextFy)}</td></tr>`;
    body += `<tr class="asA"><td><span class="kb kbA">実績</span></td><td class="n">${n0(g.prevAct)}</td>${g.mAct.map((x, i) => lpm[i] ? `<td class="n lpv" title="管理表に実績がないので、中長期販売計画（${esc(LP.title)}）の台数">${n0(x)}</td>` : `<td class="n">${n0(x)}</td>`).join('')}<td class="n"><b>${fmt(g.actTotal)}</b></td><td class="n"><b>${n0(sum(g.mAct))}</b></td><td class="n">${n0(g.nextAct)}</td></tr>` + (SL ? salesRow(g) : '');
    T.order += g.order || 0; T.diff += g.diff || 0;
    T.v.tot += vTot; g.sPlan.forEach((x, i) => { T.v.m[i] += x; });
    T.p.prev += g.prevFy; T.p.next += g.nextFy; T.p.tot += pTot; g.months.forEach((x, i) => { T.p.m[i] += x; });
    T.a.prev += g.prevAct; T.a.next += g.nextAct; T.a.tot += g.actTotal; g.mAct.forEach((x, i) => { T.a.m[i] += x; });
  });
  const tr = (k, o, first) => `<tr class="tot">${first ? `<td colspan="5" rowspan="${RS}">合計</td><td class="n" rowspan="${RS}">${fmt(T.order)}</td><td rowspan="${RS}"></td><td rowspan="${RS}"></td><td rowspan="${RS}"></td>` : ''}<td><span class="kb ${k === '販売計画' ? 'kbV' : k === '工場計画' ? 'kbP' : 'kbA'}">${k}</span></td><td class="n">${n0(o.prev)}</td>${o.m.map(x => `<td class="n">${fmt(x)}</td>`).join('')}<td class="n"><b>${fmt(o.tot)}</b></td>${first ? `<td class="n" rowspan="${RS}">${(T.diff > 0 ? '+' : '') + fmt(T.diff)}</td>` : ''}<td class="n"><b>${fmt(sum(o.m))}</b></td><td class="n">${n0(o.next)}</td></tr>`;
  const sh2 = (k, lb, tip) => `<th class="srt" data-ass="${k}"${tip ? ` title="${tip}"` : ''}>${lb}${AS.sort === k ? (AS.dir > 0 ? ' ▲' : ' ▼') : ''}</th>`;
  let h = bar + `<table class="kg ms as"><thead><tr>${sh2('no', 'No', '案件番号')}${sh2('st', 'ステータス')}${sh2('co', '会社名')}${sh2('model', '機種')}${sh2('spec', '仕様')}${sh2('order', '受注数')}${sh2('hope', '希望納期')}${sh2('finish', '完成見込み')}<th>判定</th><th>区分</th><th>${fy - 1}年度まで</th>${mons.map((m, i) => `<th class="mth${AS.month === i ? ' on' : ''}" data-asm="${i}" title="押すと、この月に計画・実績がある案件だけ（もう一度で全部）">${m}月</th>`).join('')}<th title="年度に関係ない累計">合計</th>${sh2('diff', '受注との差', '見込み（今日までの実績＋明日からの計画）− 受注')}<th>${fy}年度</th><th>${fy + 1}年度以降</th></tr></thead><tbody>`;
  const sTot = SL ? `<tr class="tot"><td><span class="kb kbS">売上</span></td><td class="n">${n0(T.s.prev)}</td>${T.s.m.map((x, i) => `<td class="n">${fmt(x)}${T.s.ma[i] ? `<small>${man(T.s.ma[i])}</small>` : ''}</td>`).join('')}<td class="n"><b>${fmt(T.s.tot)}</b><small>${man(T.s.amt)}</small></td><td class="n"><b>${fmt(sum(T.s.m))}</b><small>${man(sum(T.s.ma))}</small></td><td class="n">${n0(T.s.next)}</td></tr>` : '';
  /* 合計の行は見出しと一緒に上に固定（下に動かしても見える） */
  h = h.replace(/<\/tr><\/thead><tbody>$/, '</tr>' + tr('販売計画', T.v, true) + tr('工場計画', T.p, false) + tr('実績', T.a, false) + sTot + '</thead><tbody>') + body + '</tbody></table>';
  /* 中長期にあって案件マスタにない案件 */
  if (LP) {
    const mk = masterKeys(), miss = Object.keys(LP.by).filter(k => !mk.has(k)).map(k => LP.by[k]);
    if (miss.length) h += `<div class="lpMiss"><b>中長期販売計画にあって、案件マスタにない案件</b>（${esc(LP.title)}）<table class="kg ms"><thead><tr><th>会社名</th><th>機種</th><th>中長期の台数</th><th>月</th><th></th></tr></thead><tbody>${miss.map(o => `<tr><td>${esc(o.co)}</td><td>${esc(o.model)}</td><td class="n">${fmt(o.tot)}</td><td>${Object.keys(o.ym).sort().map(ym => `${+ym.slice(4)}月 ${o.ym[ym]}`).join('、')}</td><td><button class="btn ghost" data-lpadd="${esc(JSON.stringify([o.co, o.model]))}">＋ 案件マスタに足す</button></td></tr>`).join('')}</tbody></table></div>`;
  }
  box.innerHTML = h;
  /* 見出しと合計の行を上に固定（行ごとに高さを測って重ねる） */
  stickyHeads(box);
  $('tbInfo').innerHTML = S.sales ? '' : '<button class="btn ghost" id="salesBtn">💴 売上（SMILE）も出す</button>';
}
