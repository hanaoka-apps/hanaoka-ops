/* ============================================================
   GSE 生産管理（試作）の追加の画面（gse_kanri_tabs.js）
   gse_kanri.html の中の変数・関数（S, G, $, esc, fmt, mdS, WD, flash, updTrial など）を使う。
     ② 当て込み（人 × 日。計画を見ながら仕事を入れる）
     ④ 管理表印刷（班ごとの掲示用。受注数つき、実績・累計実績は手書き欄）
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
    [1, 2].forEach(slot => {
      h += `<tr class="${slot === 1 ? 'p1' : 'p2'}"><td class="fx" style="left:0">${slot === 1 ? esc(p.name) : '<span class="sub">└ 2つ目</span>'}</td><td class="fx" style="left:120px">${slot === 1 ? esc(p.han) : ''}</td>`;
      days.forEach((d, di) => {
        const j = aIdx[G.isoDay(d)], lb = j == null ? null : (slot === 1 ? p.t1 : p.t2)[j];
        const r = lb && lb.xlRow ? byXl[lb.xlRow] : null, ki = kIdx[G.isoDay(d)], q = r && ki != null ? r.plan[ki] : null;
        const off = ki != null ? K.off[ki] : (d.getDay() === 0 || d.getDay() === 6);
        const lk = edit && d.getTime() < tday ? ' lk' : '', chg = S.ateEdits[G.ateKey(p.name, G.isoDay(d), slot)] ? ' chgd' : '';
        h += `<td class="ac${off ? ' off' : ''}${lk}${chg}" data-p="${pi}" data-s="${slot}" data-d="${di}" title="${lb ? esc(lb.text) : ''}">${lb ? `<span class="tx">${esc(lb.text)}</span>${q ? `<b>${fmt(q)}台</b>` : ''}` : ''}</td>`;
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
  const rows = []; S.ateView.people.forEach(pi => { rows.push([pi, 1], [pi, 2]); });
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
  const opts = G.taskOptions(K, p.han).filter(o => !q || o.text.includes(q));
  let lastOwn = null;
  box.innerHTML = `<div class="pkHead"><b>${esc(p.name)}</b>（${esc(p.han)}）・${n}マス選択中</div>
    <input id="atQ2" placeholder="機種・工程・会社で絞る" value="${esc(q)}">
    <button class="btn ghost" data-pick="" style="width:100%;margin:6px 0">選んだマスを空にする</button>
    <div class="pkList">${opts.map(o => { let sep = ''; if (lastOwn !== o.own) { sep = `<div class="pkSep">${o.own ? '自分の班の工程' : 'ほかの班の工程（応援）'}</div>`; lastOwn = o.own; } return sep + `<button class="pk" data-pick="${esc(o.text + '#' + o.xlRow)}">${esc(o.text)}<small>${esc(o.han)}</small></button>`; }).join('') || '<div class="sub">候補がありません</div>'}</div>`;
  const q2 = $('atQ2'); q2.oninput = () => { $('atQ').value = q2.value; renderAtePick(); const x = $('atQ2'); x.focus(); x.setSelectionRange(x.value.length, x.value.length); };
}
function applyAte(text) {
  const ate = S.K.ate, tday = G.day0(S.today).getTime(), aIdx = {};
  ate.dates.forEach((d, j) => { aIdx[G.isoDay(d)] = j; });
  let bad = 0, n = 0;
  ateSelCells().forEach(c => {
    const d = S.ateView.days[c.d], j = aIdx[G.isoDay(d)];
    if (j == null || d.getTime() < tday) { bad++; return; }
    const p = ate.people[c.p], arr = c.s === 1 ? p.t1 : p.t2, key = G.ateKey(p.name, G.isoDay(d), c.s);
    const before = G.ateText(arr[j]);
    if (!(key in S.ateOrig)) S.ateOrig[key] = before;
    arr[j] = text ? G.parseLabel(text) : null;
    if (G.ateText(arr[j]) === S.ateOrig[key]) delete S.ateEdits[key]; else S.ateEdits[key] = { from: S.ateOrig[key] };
    n++;
  });
  if (bad) flash(`過ぎた日・表の外の ${bad} マスは変えていません`);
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
document.addEventListener('click', e => { const b = e.target.closest('#atePick [data-pick]'); if (b) applyAte(b.dataset.pick); });

/* ---------- ④ 管理表印刷（班ごとの掲示用） ---------- */
function renderKp() {
  const K = S.K || S.xl, box = $('kpArea');
  if (!K) { box.innerHTML = ''; return; }
  if (!$('kpHan').options.length) $('kpHan').innerHTML = '<option value="">すべての班</option>' + G.HAN_ORDER.map(h => `<option>${esc(h)}</option>`).join('');
  if (!$('kpStart').value) $('kpStart').value = G.isoDay(G.day0(S.today));
  const han = $('kpHan').value, kIdx = {}; K.dates.forEach((d, j) => { kIdx[G.isoDay(d)] = j; });
  /* 開始日から稼働日 10 日（2 週間） */
  const ds = []; let d = G.fromIso($('kpStart').value), guard = 0;
  while (ds.length < 10 && guard++ < 40) { const ki = kIdx[G.isoDay(d)]; if (ki != null && !K.off[ki]) ds.push(ki); d = G.addDays(d, 1); }
  let idx = K.rows.map((r, i) => i).filter(i => {
    const r = K.rows[i]; if (!r.proc || /終了/.test(r.state)) return false;
    if (han && G.norm(r.han) !== G.norm(han)) return false;
    return ds.some(j => r.plan[j] || r.act[j]);
  });
  idx = G.sortByHan(K.rows, idx);
  let h = `<div class="fvHead"><h2>管理表印刷（2週間）　${esc(han || 'すべての班')}</h2><div class="lbl">${ds.length ? mdS(K.dates[ds[0]]) + '〜' + mdS(K.dates[ds[ds.length - 1]]) : ''}　実績・累計実績は現場で記入</div></div>
    <table class="kp"><thead><tr><th>会社名</th><th>機種（受注数）</th><th>班</th><th>工程</th><th>区分</th>${ds.map(j => `<th>${mdS(K.dates[j])}<br>${WD[K.dates[j].getDay()]}</th>`).join('')}</tr></thead><tbody>`;
  let prevHan = null;
  idx.forEach(i => {
    const r = K.rows[i], top = prevHan !== r.han ? ' hanTop' : ''; prevHan = r.han;
    h += `<tr class="kpP${top}"><td>${esc(r.co)}</td><td>${esc(r.model)}${r.order ? `（${fmt(r.order)}台）` : ''}</td><td>${esc(r.han)}</td><td>${esc(r.proc)}</td><td>計画</td>${ds.map(j => `<td class="n">${r.plan[j] ? fmt(r.plan[j]) : ''}</td>`).join('')}</tr>`;
    h += `<tr class="kpA"><td></td><td></td><td></td><td class="sub">${esc(r.staff || '')}</td><td>実績</td>${ds.map(() => '<td></td>').join('')}</tr>`;
    h += `<tr class="kpC"><td></td><td></td><td></td><td></td><td>累計実績</td>${ds.map(() => '<td></td>').join('')}</tr>`;
  });
  h += '</tbody></table>';
  if (!idx.length) h += '<div class="sub" style="padding:10px">この 2 週間に計画がある工程はありません。</div>';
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
    cells[a] = x.f ? { t, f: 1 } : { t };
  }
  return { ref: ws['!ref'], cells, hc, hr };
}
function tabsFromWb() { const o = {}; if (S.wb) TAB_SHEETS.forEach(n => { const s = sheetSnap(S.wb.Sheets[n]); if (s) o[n] = s; }); return o; }
async function loadTabs() {
  if (S.sample) return;
  const d = await smDrive();
  try {
    const m = await gget(`/drives/${d}/root:/${TFILE}?$select=eTag,lastModifiedDateTime`);
    S.tj = { etag: m.eTag, at: m.lastModifiedDateTime, js: await gget(`/drives/${d}/root:/${TFILE}:/content`) };
  } catch (e) { if (/404/.test(e.message)) S.tj = null; else S.errs.push('マスタの保存ファイルを読めませんでした：' + e.message); }
}
async function putTabs(js, etag) {
  const d = await smDrive();
  const h = { Authorization: 'Bearer ' + await token(WSCOPES), 'Content-Type': 'application/json' };
  if (etag) h['If-Match'] = etag; else h['If-None-Match'] = '*';
  const r = await fetch(`https://graph.microsoft.com/v1.0/drives/${d}/root:/${TFILE}:/content`, { method: 'PUT', headers: h, body: JSON.stringify(js) });
  if (r.status === 412 || r.status === 409) throw new Error('ほかの人が先に保存しました。「読み直す」を押してから、もう一度入れてください');
  if (!r.ok) throw new Error('HTTP ' + r.status);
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
      if (pv === '') delete s.cells[a]; else s.cells[a] = { t: pv };
      outE[k] = e;
    });
    sheets[n] = s;
  });
  return { kind: 'gse_tabs', version: 1, sheets, edited: outE, xlAt: S.xlMeta && S.xlMeta.lastModifiedDateTime || null, log: (prevJs && prevJs.log || []).slice(-3000) };
}
function curTabs() { return S.src === 'html' ? (S.tj && S.tj.js) : { sheets: tabsFromWb() }; }
function renderTabs() {
  const box = $('tbBody'), js = curTabs(), name = $('tbSel').value || TAB_SHEETS[0];
  if (!$('tbSel').options.length) $('tbSel').innerHTML = TAB_SHEETS.map(n => `<option>${esc(n)}</option>`).join('');
  const edit = S.src === 'html' && !!S.tj && !S.sample;
  $('tbSync').hidden = S.src !== 'html' || !S.wb || S.sample;
  $('tbSync').textContent = S.tj ? 'Excel から同期' : 'Excel から作成';
  $('tbSave').hidden = !edit; $('tbSave').disabled = !Object.keys(S.tbEdits).length;
  $('tbInfo').textContent = S.src !== 'html' ? 'Excel の中身を表示しています（見るだけ）。' : !S.tj ? '「Excel から作成」で始めます（保存先 SharedMasters の gse_tabs.json）。' : `保存先 SharedMasters の ${TFILE}${S.tj.at ? '（最後の保存 ' + new Date(S.tj.at).toLocaleString('ja-JP') + '）' : ''}。灰色の欄は Excel の計算結果（ここでは変えられない）。`;
  const sh = js && js.sheets && js.sheets[name];
  if (!sh) { box.innerHTML = '<div class="sub" style="padding:14px">表がありません。</div>'; return; }
  const R = XLSX.utils.decode_range(sh.ref), hc = new Set(sh.hc), hr = new Set(sh.hr);
  let lastR = R.s.r, lastC = R.s.c;
  Object.keys(sh.cells).forEach(a => { const p = XLSX.utils.decode_cell(a); if (sh.cells[a].t !== '') { lastR = Math.max(lastR, p.r); lastC = Math.max(lastC, p.c); } });
  lastR = Math.min(lastR + 5, R.e.r + 50);
  const cols = []; for (let c = R.s.c; c <= Math.min(lastC + 1, 160); c++) if (!hc.has(c)) cols.push(c);
  let h = '<table class="kg xt tb"><thead><tr><th class="fx" style="left:0">行</th>' + cols.map(c => `<th>${XLSX.utils.encode_col(c)}</th>`).join('') + '</tr></thead><tbody>';
  for (let r = R.s.r; r <= Math.min(lastR, 1500); r++) {
    if (hr.has(r)) continue;
    h += `<tr><td class="fx" style="left:0;text-align:right;color:var(--sub)">${r + 1}</td>`;
    cols.forEach(c => {
      const a = XLSX.utils.encode_cell({ r, c }), x = sh.cells[a], f = x && x.f;
      const chg = S.tbEdits[name + '!' + a] ? ' chgd' : '', hin = js.edited && js.edited[name + '!' + a] ? ' hin' : '';
      h += `<td class="${f ? 'fm' : (edit ? 'ed' : '')}${chg}${hin}" data-a="${a}">${x ? esc(x.t) : ''}</td>`;
    });
    h += '</tr>';
  }
  box.innerHTML = h + '</tbody></table>';
}
document.addEventListener('dblclick', e => {
  const td = e.target.closest('#tbBody td.ed'); if (!td || td.querySelector('input')) return;
  const name = $('tbSel').value, a = td.dataset.a, sh = S.tj.js.sheets[name], cur = sh.cells[a] ? sh.cells[a].t : '';
  const inp = document.createElement('input'); inp.value = cur; td.textContent = ''; td.appendChild(inp); inp.focus(); inp.select();
  const done = ok => {
    if (!inp.isConnected) return;
    const v = inp.value;
    if (ok && v !== cur) {
      const key = name + '!' + a;
      if (!(key in S.tbOrig)) S.tbOrig[key] = cur;
      if (v === '') delete sh.cells[a]; else sh.cells[a] = { t: v };
      if (v === S.tbOrig[key]) delete S.tbEdits[key]; else S.tbEdits[key] = { from: S.tbOrig[key], to: v };
    }
    renderTabs();
  };
  inp.onkeydown = ev => { if (ev.key === 'Enter') done(true); else if (ev.key === 'Escape') done(false); };
  inp.onblur = () => done(true);
});
async function saveTabs() {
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
  try { await putTabs(js, S.tj.etag); S.tbEdits = {}; S.tbOrig = {}; await loadTabs(); renderTabs(); flash('マスタを保存しました'); }
  catch (e) { alert('保存できませんでした：' + e.message); }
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
<li>過去の計画は直さない。<b>今日と過ぎた日の計画マスはしま模様で変えられません。</b></li>
<li>実績は毎日入れる（黄色の行。休みの日に出勤したときも、その日のマスに入れる）。</li>
<li>遅れた分・増えた分は、<b>明日以降の計画</b>に入れ直す。</li>
</ol>
<h3>■ 遅延の見方</h3>
<ul>
<li>遅延＝昨日までの「計画 − 実績」の合計。今日の実績が入っていれば今日まで数えます。「遅れ○」「先行○」で出ます。</li>
<li>遅れているときに明日以降の計画を増やすと、その分は<b>挽回</b>として自動で数えます（マスに「6+2」と出る。+2 が挽回分）。</li>
<li>先行しているときに明日以降の計画を減らす（消す）と、その分は<b>調整</b>として数えます。</li>
<li>遅延の下の言葉：「挽回 ○ ✓」＝遅れを取り戻す計画が入っている。「挽回なし あと○」＝まだ入っていない。「挽回○」＝受注数まで計画がある。「調整 ○ ✓」「調整なし あと○」は先行のとき。</li>
</ul>
<h3>■ 表の操作（Excel と同じ）</h3>
<ul>
<li>マスを選んで数字を打つ → Enter（下へ）／Tab（右へ）。矢印で移動。F2 かダブルクリックで直す。Excel からコピーして貼り付けもできる。</li>
<li>なぞって（または Shift＋矢印で）範囲を選ぶと、下に計画・実績の合計が出る。範囲を選んで Delete で一括で消せる。</li>
<li>「◀ 1週」「今日へ」「1週 ▶」で横に動く。表の右下をドラッグすると縦に大きくできる（大きさは覚えます）。</li>
<li>休みの日は灰色。土曜出勤のときもマスに入れられます。</li>
</ul>
<h3>■ 当て込み</h3>
<ul>
<li>「当て込み」で、人 × 日のマスをなぞって選び、右の候補から仕事を押す。自分の班の工程が先、ほかの班（応援）はあと。</li>
<li>1 人 1 日に 2 つの仕事は「└ 2つ目」の行に入れる。外作の工程は出ません。</li>
<li>管理表のマスにマウスを乗せると、その日の担当が出ます。</li>
</ul>
<h3>■ 印刷</h3>
<ul>
<li>現場シート印刷：班を選ぶと、人ごとの 1 週間（月〜土）の仕事と台数。個人の週間計画として配る。</li>
<li>管理表印刷：班ごとの 2 週間の流れ（受注数つき）。実績・累計実績は現場で手書き。掲示用。</li>
</ul>
<h3>■ マスタ・営業</h3>
<ul>
<li>人員・案件マスタ・工程一覧・中長期販売計画・〇〇 2026年度 は、Excel と同じ形の表で入れられます（ダブルクリック）。灰色の欄は計算で出る欄（今は Excel の計算結果を表示）。</li>
<li>新しい機種は、先に案件マスタに入れてから管理表へ。</li>
</ul>
<h3>■ 試行中（Excel と両方使う間）</h3>
<ul>
<li>「Excel を見る（今の正）」は Excel の中身を見るだけ。「HTML で入れる（試行）」で入れて保存します（保存先 SharedMasters）。</li>
<li>開いたとき Excel のほうが新しければ、自動で Excel から同期します。HTML で入れたマスは、Excel 側でそのマスが直されていなければ残ります。</li>
<li>本番では Excel をやめて、HTML に直接入れます。</li>
</ul>`;
}
