/* 賞与の画面（payroll_bonus.html）で、人事考課アプリ（appraisal.html）の評価を使うための決まりごと。
   ・考課_評価 リストの行（1行＝対象期×社員×段）を、賞与の画面の「考課」の形に組み直す
   ・提出済みの段だけを使う（下書きは評価者本人のもの。社長にも見せない）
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
    const k = { 一次: null, 二次: null, 三次: null, 総点: [null, null, null], 評定者: ['', '', ''], 項目: items, 段階: [], 社長コメント: '', 元: '考課アプリ' };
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
        const sc = C.score(r.meta.template, ch);
        st.総点 = sc; st.ランク = C.rankFor(sc);
        st.良かった点 = txt(e.goodPoints); st.改善点 = txt(e.improvementPoints); st.特記事項 = txt(e.note);
        st.日時 = e.submittedAt || e.updatedAt || '';
        items.forEach(it => {
          const src = (r.meta.template.items || []).find(x => x.id === it.id);
          if (!src) return;
          it.点[s - 1] = C.itemPoint(src, ch[it.id]);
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

  /* 賞与の名簿に当てはめる。
     ・考課アプリで1段でも提出されていれば、そちらを使う（部門評価＝提出済みの一番後ろの段のランク）
     ・まだ1段も提出されていなければ、考課表（エクセル）の考課をそのまま使い、進み具合だけ付ける
     戻り値：{ 使った人数, 途中の人数, 名簿にない人のキー } */
  function apply(people, map) {
    const used = new Set();
    let n = 0, part = 0;
    people.forEach(p => {
      const k = map[keyOf(p)];
      delete p.考課の進み;
      if (!k) return;
      used.add(keyOf(p));
      p.考課の進み = k.進み;
      if (!k.進み.提出) return;
      if (!p.考課のエクセル) p.考課のエクセル = { 考課: p.考課 || null, 部門評価: p.部門評価 || null };
      p.考課 = k; p.部門評価 = k.部門評価;
      n++;
      if (k.進み.提出 < k.進み.段数) part++;
    });
    return { 使った人数: n, 途中の人数: part, 名簿にない人: Object.keys(map).filter(pk => !used.has(pk)) };
  }

  /* 評価者のコメントを段ごとに並べる（考課アプリの考課はそのまま。エクセルの考課は「コメント」を段ごとに分け直す） */
  function stagesView(k) {
    if (!k) return [];
    if (Array.isArray(k.段階)) return k.段階;
    const out = STAGES.map((lab, s) => ({ 段階: lab, 評定者: (k.評定者 || [])[s] || '', 状態: (k.総点 || [])[s] ? '提出済み' : '未入力',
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
    return out.filter(s => s.総点 || s.良かった点 || s.改善点 || s.その他.length || s.評定者);
  }

  /* 進み具合を出すか：考課アプリでまだ出ていない段があるとき。
     ただし考課表（エクセル）の考課を使っていて、考課アプリでは1段も出ていない人は出さない（エクセルで評価が済んでいるため） */
  function pending(p) {
    const g = p && p.考課の進み;
    if (!g || g.提出 >= g.段数) return null;
    if (!g.提出 && p.考課 && p.考課.元 !== '考課アプリ') return null;
    return g;
  }

  return { STAGES, periodOf, keyOf, fromRows, byPerson, apply, stagesView, pending };
});
