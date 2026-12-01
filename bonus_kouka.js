/* 賞与の画面（payroll_bonus.html）で、人事考課アプリ（appraisal.html）の評価を使うための決まりごと。
   ・考課_評価 リストの行（1行＝対象期×社員×段）を、賞与の画面の「考課」の形に組み直す
   ・提出済みの段だけを使う（下書きは評価者本人のもの。社長にも見せない）
   ・受け渡しは「考課アプリで締める → 賞与の画面で取り込む」。取り込んだ時点の写し（考課.json）を社長が見て決める
     （社長が判断した元のデータが、あとから動かないように。2026-12-01 福田決定）
   ・考課表（エクセル）から読んだ考課と、評価者のコメントを同じ形（段ごと）に並べる
   ★ここに実データ（氏名・評価・給与）は入れない。リポジトリは公開されている。 */
(function (root, factory) {
  const api = factory(typeof module === 'object' && module.exports ? require('./appraisal_core.js') : root.AppraisalCore);
  if (typeof module === 'object' && module.exports) module.exports = api;
  else root.BonusKouka = api;
})(typeof globalThis !== 'undefined' ? globalThis : this, function (C) {
  'use strict';
  const STAGES = ['一次', '二次', '三次'];
  const txt = v => String(v == null ? '' : v).trim();

  /* 賞与の回の名前（「2026夏」「2026冬」）→ 考課の対象期（2026-summer） */
  function periodOf(season) {
    const m = /^(\d{4})\s*(夏|冬)/.exec(String(season || ''));
    return m ? m[1] + '-' + (m[2] === '夏' ? 'summer' : 'winter') : null;
  }
  /* 賞与の名簿の人 → 考課の人のキー（拠点-社員番号。頭の0は取る） */
  const keyOf = p => C.personKey({ site: p.拠点, code: p.社員番号 });

  /* 1人分の行（段ごと）→ 賞与の画面の考課
     rows: [{ stage, status, meta, entry }] */
  function fromRows(rows) {
    const live = rows.filter(r => r && r.meta && !r.meta.removed && r.stage >= 1 && r.stage <= 3).sort((a, b) => a.stage - b.stage);
    if (!live.length) return null;
    const total = Math.max(...live.map(r => (r.meta.route || []).length || r.stage));
    const t = (live.find(r => r.status === 'submitted') || live[0]).meta.template || { items: [] };
    const items = (t.items || []).map(i => ({ id: i.id, 項目: i.label, 満点: Number(i.max) || null, 点: [null, null, null], コメント: ['', '', ''] }));
    const person = live[0].meta.person || {};
    const k = { 氏名: person.name || '', 一次: null, 二次: null, 三次: null, 総点: [null, null, null], 評定者: ['', '', ''], 項目: items, 段階: [], 社長コメント: '', 元: '考課アプリ' };
    let last = null, done = 0;
    for (let s = 1; s <= Math.max(total, live[live.length - 1].stage); s++) {
      const r = live.find(x => x.stage === s);
      const who = r && r.meta.reviewer ? r.meta.reviewer.name : (((live[0].meta.route || [])[s - 1]) || {}).name || '';
      k.評定者[s - 1] = who || '';
      const sub = !!r && r.status === 'submitted';
      const st = { 段階: STAGES[s - 1], 評定者: who || '', 状態: sub ? '提出済み' : r && r.status === 'draft' ? '入力中' : '未入力', 総点: null, ランク: null,
        良かった点: '', 改善点: '', 特記事項: '', 項目コメント: [], 日時: '' };
      if (sub) {
        const e = r.entry || {}, ch = e.choices || {};
        const sc = C.entryScore(r.meta.template, e);
        if (txt(e.rater)) { st.評定者 = txt(e.rater); k.評定者[s - 1] = st.評定者; }   // エクセルから取り込んだ段は、実際に付けた人
        st.総点 = sc; st.ランク = C.rankFor(sc);
        st.良かった点 = txt(e.goodPoints); st.改善点 = txt(e.improvementPoints); st.特記事項 = txt(e.note);
        st.日時 = e.submittedAt || e.updatedAt || '';
        items.forEach(it => {
          const src = (r.meta.template.items || []).find(x => x.id === it.id);
          if (!src) return;
          it.点[s - 1] = C.entryPoint(src, e);
          it.コメント[s - 1] = txt((e.itemComments || {})[it.id]);
          if (it.コメント[s - 1]) st.項目コメント.push({ 項目: it.項目, 評価: Number.isInteger(ch[it.id]) ? C.CHOICES[ch[it.id]] : '', コメント: it.コメント[s - 1] });
        });
        k.総点[s - 1] = sc; k[STAGES[s - 1]] = st.ランク;
        if (st.ランク) last = st.ランク;
        done++;
      }
      k.段階.push(st);
    }
    k.部門評価 = last;
    k.進み = { 提出: done, 段数: k.段階.length };
    return k;
  }

  /* リストの全行（その対象期の分）→ { 人のキー: 考課 } */
  function byPerson(rows, periodId) {
    const g = {};
    (rows || []).forEach(r => { if (r.periodId === periodId) (g[r.personKey] = g[r.personKey] || []).push(r); });
    const out = {};
    Object.keys(g).forEach(pk => { const k = fromRows(g[pk]); if (k) out[pk] = k; });
    return out;
  }

  /* 進み具合（取り込む前に出す。評価の中身は出さない）
     戻り値：{ 人: {人のキー: {提出, 段数}}, 締め: 全部の行が締め済みか, 行数 } */
  function progress(rows, periodId) {
    const live = (rows || []).filter(r => r.periodId === periodId && r.meta && !r.meta.removed && r.stage >= 1 && r.stage <= 3);
    const out = {};
    live.forEach(r => {
      const g = out[r.personKey] = out[r.personKey] || { 提出: 0, 段数: 0 };
      g.段数 = Math.max(g.段数, (r.meta.route || []).length || r.stage);
      if (r.status === 'submitted') g.提出++;
    });
    return { 人: out, 締め: live.length > 0 && live.every(r => r.meta.period && r.meta.period.locked), 行数: live.length };
  }

  /* 取り込む写し。締めていないときは作らない（呼ぶ側で止める） */
  function snapshot(rows, periodId, who, at) {
    const pg = progress(rows, periodId);
    return { 対象期: periodId, 取り込み日時: at || new Date().toISOString(), 取り込んだ人: who || '', 締め: pg.締め, 人: byPerson(rows, periodId) };
  }

  /* 前の写しと比べて、変わった人。部門評価が変わったか、点・コメントが変わったか */
  function diff(prev, next) {
    const a = (prev && prev.人) || {}, b = (next && next.人) || {}, out = [];
    const same = (x, y) => JSON.stringify(x) === JSON.stringify(y);
    new Set(Object.keys(a).concat(Object.keys(b))).forEach(pk => {
      const x = a[pk], y = b[pk];
      const name = (y || x).氏名 || pk;
      if (!x) out.push({ 人のキー: pk, 氏名: name, 内容: '新しく入った（考課の結果 ' + (y.部門評価 || '—') + '）' });
      else if (!y) out.push({ 人のキー: pk, 氏名: name, 内容: '考課アプリからなくなった' });
      else if (x.部門評価 !== y.部門評価) out.push({ 人のキー: pk, 氏名: name, 内容: '考課の結果 ' + (x.部門評価 || '—') + ' → ' + (y.部門評価 || '—') });
      else if (!same(x, y)) out.push({ 人のキー: pk, 氏名: name, 内容: '点数かコメントが変わった（考課の結果は同じ）' });
    });
    return out;
  }

  /* 賞与の名簿に当てはめる。
     ・写し（取り込んだもの）で1段でも提出されていれば、そちらを使う（部門評価＝提出済みの一番後ろの段のランク）
     ・写しがない・1段も提出されていなければ、考課表（エクセル）の考課をそのまま使う
     ・進み具合は、取り込む前は今のリスト（live）から、取り込んだあとは写しから付ける
     戻り値：{ 使った人数, 途中の人数, 名簿にない人（人のキー） } */
  function apply(people, snapPeople, live) {
    const snap = snapPeople || {}, prog = live || {};
    const used = new Set();
    let n = 0, part = 0;
    people.forEach(p => {
      const pk = keyOf(p), k = snap[pk];
      if (p.考課のエクセル) { p.考課 = p.考課のエクセル.考課; p.部門評価 = p.考課のエクセル.部門評価; }
      delete p.考課の進み;
      if (k || prog[pk]) used.add(pk);
      const g = k ? k.進み : prog[pk];
      if (g) p.考課の進み = g;
      if (!k || !k.進み.提出) return;
      if (!p.考課のエクセル) p.考課のエクセル = { 考課: p.考課 || null, 部門評価: p.部門評価 || null };
      p.考課 = k; p.部門評価 = k.部門評価;
      n++;
      if (k.進み.提出 < k.進み.段数) part++;
    });
    const all = new Set(Object.keys(snap).concat(Object.keys(prog)));
    return { 使った人数: n, 途中の人数: part, 名簿にない人: [...all].filter(pk => !used.has(pk)) };
  }

  /* 評価者のコメントを段ごとに並べる（考課アプリの考課はそのまま。エクセルの考課は「コメント」を段ごとに分け直す） */
  function stagesView(k) {
    if (!k) return [];
    if (Array.isArray(k.段階)) return k.段階;
    const out = STAGES.map((lab, s) => ({ 段階: lab, 評定者: txt((k.評定者 || [])[s]), 状態: (k.総点 || [])[s] ? '提出済み' : '未入力',
      総点: (k.総点 || [])[s] || null, ランク: k[lab] || null, 良かった点: '', 改善点: '', 特記事項: '', 項目コメント: [], その他: [] }));
    const idx = lab => { const m = /(一|二|三)/.exec(String(lab || '')); return m ? '一二三'.indexOf(m[1]) : -1; };
    Object.entries(k.コメント || {}).forEach(([lab, lst]) => (lst || []).forEach(c => {
      const s = idx(c.段階);
      if (s < 0) return;
      const t = txt(c.コメント);
      if (!t) return;
      if (/良/.test(lab)) out[s].良かった点 += (out[s].良かった点 ? '\n' : '') + t;
      else if (/反省|改善/.test(lab)) out[s].改善点 += (out[s].改善点 ? '\n' : '') + t;
      else out[s].その他.push({ 見出し: lab, コメント: t });
      if (!out[s].評定者 && c.評定者) out[s].評定者 = c.評定者;
    }));
    // エクセルの考課は、点かコメントがあれば「書いた段」として出す（三次はコメントだけのことがある）
    out.forEach(s => { if (s.良かった点 || s.改善点 || s.その他.length) s.状態 = '提出済み'; });
    return out.filter(s => s.総点 || s.良かった点 || s.改善点 || s.その他.length);
  }

  /* 進み具合を出すか：考課アプリでまだ出ていない段があるとき。
     ただし考課表（エクセル）の考課を使っていて、考課アプリでは1段も出ていない人は出さない（エクセルで評価が済んでいるため） */
  function pending(p) {
    const g = p && p.考課の進み;
    if (!g || g.提出 >= g.段数) return null;
    if (!g.提出 && p.考課 && p.考課.元 !== '考課アプリ') return null;
    return g;
  }

  return { STAGES, periodOf, keyOf, fromRows, byPerson, progress, snapshot, diff, apply, stagesView, pending };
});
