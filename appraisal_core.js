/* 人事考課：画面と保存の両方で使う決まりごと（計算・確認・権限の組み立て）。
   ★ここに実データ（氏名・評価・給与）は入れない。リポジトリは公開されている。
   ★賞与の金額計算は入れない（賞与は payroll_bonus.html で行う）。 */
(function (root, factory) {
  const api = factory();
  if (typeof module === 'object' && module.exports) module.exports = api;
  else root.AppraisalCore = api;
})(typeof globalThis !== 'undefined' ? globalThis : this, function () {
  'use strict';

  /* ---------- ランク・点数 ---------- */
  const RANKS = ['A', 'B上', 'B', 'B下', 'C上', 'C', 'C下', 'D上', 'D', 'D下', 'E'];
  // 合計点 → ランク（この点数以上でそのランク）
  const THRESHOLDS = [[91, 'A'], [86, 'B上'], [75, 'B'], [70, 'B下'], [66, 'C上'], [55, 'C'], [50, 'C下'], [46, 'D上'], [35, 'D'], [30, 'D下'], [0, 'E']];
  const CHOICES = ['A', 'B', 'C', 'D', 'E'];          // 項目ごとの5段階
  const STAGES = ['一次', '二次', '三次'];
  const MAX_STAGES = 3;

  const round = (n, d = 2) => Math.round(n * 10 ** d) / 10 ** d;
  function uniformPoints(max) {                        // 満点から A〜E を均等に（10点なら 10/8/6/4/2）
    const m = Number(max);
    if (!(m > 0 && m <= 100)) return null;
    return [5, 4, 3, 2, 1].map(k => round(m * k / 5, 4));
  }
  function rankFor(total) {
    if (total === null || total === undefined || !Number.isFinite(Number(total))) return null;
    return THRESHOLDS.find(t => Number(total) >= t[0])[1];
  }

  /* 様式（評価項目と配点）。points は満点から自動で作る。合計は100点。 */
  function templateIssues(t) {
    const out = [];
    if (!t || typeof t !== 'object') return ['様式がありません'];
    if (!String(t.name || '').trim()) out.push('様式の名前がありません');
    if (!Array.isArray(t.items) || !t.items.length) { out.push('評価項目がありません'); return out; }
    const ids = new Set();
    let sum = 0;
    t.items.forEach((it, n) => {
      if (!it.id || ids.has(it.id)) out.push((n + 1) + '番目の項目の番号が重複しています');
      ids.add(it.id);
      if (!String(it.label || '').trim()) out.push((n + 1) + '番目の項目名がありません');
      const m = Number(it.max);
      if (!(m > 0 && m <= 100)) out.push('「' + (it.label || (n + 1) + '番目') + '」の満点を確認してください');
      else sum += m;
    });
    if (Math.abs(sum - 100) > 1e-6) out.push('配点の合計が ' + round(sum) + ' 点です（100点にしてください）');
    return out;
  }
  function normalizeTemplate(t) {
    return Object.assign({}, t, { items: (t.items || []).map(i => Object.assign({}, i, { max: Number(i.max), points: uniformPoints(i.max) })) });
  }
  /* choices: {項目id: 0〜4（A〜E）}。全項目そろわないうちは null（未採点を0点にしない） */
  function score(t, choices) {
    if (!t || !Array.isArray(t.items) || !t.items.length) return null;
    let s = 0;
    for (const i of t.items) {
      const c = choices && choices[i.id];
      if (!Number.isInteger(c) || c < 0 || c > 4) return null;
      s += uniformPoints(i.max)[c];
    }
    return round(s);
  }
  function itemPoint(item, choice) {
    return Number.isInteger(choice) && choice >= 0 && choice <= 4 ? uniformPoints(item.max)[choice] : null;
  }
  /* レーダー図用：満点に対する割合（%）。未採点は null のまま */
  function radarValues(t, choices) {
    return (t.items || []).map(i => { const p = itemPoint(i, choices && choices[i.id]); return p === null ? null : round(p / i.max * 100, 1); });
  }
  /* 提出のときに必要なもの（下書きは何も求めない） */
  function submitIssues(t, entry) {
    const e = entry || {}, out = [];
    for (const i of t.items || []) {
      const c = e.choices && e.choices[i.id];
      if (!Number.isInteger(c)) out.push('「' + i.label + '」の評価を選んでください');
      if (!String((e.itemComments || {})[i.id] || '').trim()) out.push('「' + i.label + '」のコメントを書いてください');
    }
    if (!String(e.goodPoints || '').trim()) out.push('「良かった点」を書いてください');
    if (!String(e.improvementPoints || '').trim()) out.push('「反省・改善すべき点」を書いてください');
    return out;
  }

  /* ---------- 対象期 ---------- */
  function period(id) {
    const m = /^(20\d\d)-(summer|winter)$/.exec(id || '');
    if (!m) return null;
    const y = +m[1], summer = m[2] === 'summer';
    const start = summer ? (y - 1) + '-11-16' : y + '-05-16', end = summer ? y + '-05-15' : y + '-11-15';
    return { id, label: y + '年 ' + (summer ? '夏季' : '冬季'), start, end, months: payrollMonths(start, end) };
  }
  /* 給与の月：その月の勤怠は「前月16日〜当月15日」。夏季（11/16〜5/15）なら 12月〜5月の6か月 */
  function payrollMonths(start, end) {
    const out = [];
    let y = +start.slice(0, 4), mo = +start.slice(5, 7) + 1;
    const ey = +end.slice(0, 4), em = +end.slice(5, 7);
    while (y < ey || (y === ey && mo <= em)) {
      if (mo > 12) { mo = 1; y++; continue; }
      out.push(y + '-' + String(mo).padStart(2, '0'));
      mo++;
    }
    return out;
  }
  function addMonths(iso, n) {
    if (!/^\d{4}-\d{2}-\d{2}$/.test(iso || '')) return null;
    const d = new Date(iso + 'T00:00:00Z'), day = d.getUTCDate();
    d.setUTCDate(1); d.setUTCMonth(d.getUTCMonth() + n);
    const last = new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth() + 1, 0)).getUTCDate();
    d.setUTCDate(Math.min(day, last));
    return d.toISOString().slice(0, 10);
  }
  const dayBefore = iso => { const d = new Date(iso + 'T00:00:00Z'); d.setUTCDate(d.getUTCDate() - 1); return d.toISOString().slice(0, 10); };
  const dayAfter = iso => { const d = new Date(iso + 'T00:00:00Z'); d.setUTCDate(d.getUTCDate() + 1); return d.toISOString().slice(0, 10); };

  /* ---------- 人・等級 ---------- */
  const personKey = p => String(p.site || '').trim() + '-' + String(p.code || '').trim().replace(/^0+(?=\d)/, '');
  function normGrade(v) {
    const s = String(v || '').normalize('NFKC').replace(/[‐‑–—－]/g, '-').trim().toUpperCase();
    // 「専門R3-1」「専任R3-1」のような前置きは読み飛ばす（等級の表記が1つだけのときに限る）
    const all = [...s.matchAll(/(?:^|[^A-Z0-9])(MGR|R)([1-9])(?:-([1-9]))?(?![A-Z0-9-])/g)].map(m => m[1] + m[2] + (m[3] ? '-' + m[3] : ''));
    const uniq = [...new Set(all)];
    return uniq.length === 1 ? uniq[0] : null;
  }
  const REVIEWER_GRADES = ['MGR3-1', 'MGR3-2', 'MGR4-1', 'MGR4-2', 'MGR5-1'];
  // R の専任職は評価者にしない。役員など等級のない人は、設定する人が理由を書いて「評価者として認める」ときだけ
  const canReview = p => !!p && (REVIEWER_GRADES.includes(normGrade(p.grade)) || !!(p.reviewerException && String(p.reviewerException.reason || '').trim()));

  /* ---------- M365 の上司から評価経路を作る ---------- */
  /* dir: { users: [{id, upn, name}], manager: {id: 上司のid} }
     - アカウントのある人：上司を上へたどり、評価者になれる人だけを3人まで並べる（社長の手前で止める）
     - アカウントのない人：部署の上長（heads['拠点|部署'] = 人のキー）を一次にして、その人の上司をたどる
     名前では結ばない：人とアカウントは、名簿に入れたアカウント（p.account.upn）でだけ結ぶ */
  const normName = s => String(s || '').normalize('NFKC').replace(/[\s・･·]/g, '');
  /* skips: { '拠点|部署': [人のキー…] } … 考課では飛ばす人（部署ごと。M365 の上司は変えない） */
  function routesFromDirectory(people, dir, heads, presidentUpn, skips) {
    const byUpn = {}, byId = {}, keyByUpn = {};
    (dir.users || []).forEach(u => { byUpn[String(u.upn).toLowerCase()] = u; byId[u.id] = u; });
    people.forEach(p => { if (p.account && p.account.upn) keyByUpn[p.account.upn.toLowerCase()] = personKey(p); });
    const index = indexPeople(people), pres = String(presidentUpn || '').toLowerCase();
    let skip = new Set();
    const climb = (startId, out, selfKey) => {
      let cur = startId; const seen = new Set();
      while (cur && !seen.has(cur) && out.length < MAX_STAGES) {
        seen.add(cur);
        const u = byId[cur]; if (!u) break;
        const upn = String(u.upn).toLowerCase(); if (upn === pres) break;
        const k = keyByUpn[upn];
        if (k && k !== selfKey && !skip.has(k) && canReview(index[k]) && !out.includes(k)) out.push(k);
        cur = dir.manager[cur];
      }
      return out;
    };
    const routes = {}, notes = {};
    people.forEach(p => {
      const k = personKey(p);
      if (p.reviewerOnly) return;
      skip = new Set((skips && skips[p.site + '|' + p.dept]) || []);
      const me = p.account && byUpn[p.account.upn.toLowerCase()];
      if (me) {
        routes[k] = climb(dir.manager[me.id], [], k);
        if (!routes[k].length) notes[k] = 'M365 に上司がいないか、上司に評価者になれる人がいません';
        return;
      }
      const head = heads && heads[p.site + '|' + p.dept];
      if (!head) { notes[k] = 'アカウントがないので、部署の上長を決めてください'; routes[k] = []; return; }
      const h = index[head], hu = h && h.account && byUpn[h.account.upn.toLowerCase()];
      routes[k] = head === k || skip.has(head) ? [] : [head];        // 上長に飛ばす印が付いていたら、上長は入れずにその上から
      if (hu) climb(dir.manager[hu.id], routes[k], k);
      else notes[k] = '部署の上長に M365 のアカウントがないので、二次から先をたどれません';
    });
    return { routes, notes };
  }
  /* アカウントのない人がいる部署の、上長の候補（あとで人が直せる）
     ① 同じ部署で、評価者になれてアカウントのある人のうち、いちばん下の等級の人（課長など）
     ② いなければ、同じ部署でアカウントのある人の一次でいちばん多い人 */
  function suggestHeads(people, routes) {
    const count = {};
    people.forEach(p => { if (!p.account || p.reviewerOnly) return; const r = (routes[personKey(p)] || [])[0]; if (!r) return; const d = p.site + '|' + p.dept; count[d] = count[d] || {}; count[d][r] = (count[d][r] || 0) + 1; });
    const out = {};
    people.forEach(p => {
      if (p.account || p.reviewerOnly) return;
      const d = p.site + '|' + p.dept; if (out[d]) return;
      const local = people.filter(x => x.site === p.site && x.dept === p.dept && x.account && canReview(x) && gradeLevel(x.grade) !== null)
        .sort((a, b) => gradeLevel(a.grade) - gradeLevel(b.grade));
      const c = count[d];
      out[d] = local.length ? personKey(local[0]) : c ? Object.keys(c).sort((a, b) => c[b] - c[a])[0] : '';
    });
    return out;
  }
  /* 部署ごとの「M365 の上司の流れ」をそのまま並べる（飛ばす前の姿）。設定の画面で見せて、外す人を選んでもらう。
     戻り値：[{ dept: '拠点|部署', total, chains: [{ count, noAccount, nodes: [{ key, name, grade, eligible }] }] }] */
  function deptChains(people, dir, heads, presidentUpn) {
    const byUpn = {}, byId = {}, keyByUpn = {};
    (dir.users || []).forEach(u => { byUpn[String(u.upn).toLowerCase()] = u; byId[u.id] = u; });
    people.forEach(p => { if (p.account && p.account.upn) keyByUpn[p.account.upn.toLowerCase()] = personKey(p); });
    const index = indexPeople(people), pres = String(presidentUpn || '').toLowerCase();
    const node = k => { const p = index[k]; return { key: k, name: p ? p.name : '?', grade: p ? (p.grade || (p.reviewerException ? p.reviewerException.reason : '')) : '', eligible: canReview(p) }; };
    const walk = (startId, nodes, selfKey) => {
      let cur = startId; const seen = new Set();
      while (cur && !seen.has(cur) && nodes.length < 8) {
        seen.add(cur);
        const u = byId[cur]; if (!u) break;
        const upn = String(u.upn).toLowerCase(); if (upn === pres) break;
        const k = keyByUpn[upn];
        if (k !== selfKey) nodes.push(k ? node(k) : { key: null, name: u.name, grade: '名簿にいない', eligible: false });
        cur = dir.manager[cur];
      }
      return nodes;
    };
    const groups = {};
    people.forEach(p => {
      if (p.reviewerOnly || (p.decision && !isTarget(p))) return;
      const d = p.site + '|' + p.dept, k = personKey(p);
      const g = groups[d] = groups[d] || { dept: d, total: 0, chains: {} };
      g.total++;
      const me = p.account && byUpn[p.account.upn.toLowerCase()];
      let nodes = [], noAccount = !me;
      if (me) walk(dir.manager[me.id], nodes, k);
      else {
        const head = heads && heads[d], h = head && index[head], hu = h && h.account && byUpn[h.account.upn.toLowerCase()];
        if (head && head !== k) { nodes.push(node(head)); if (hu) walk(dir.manager[hu.id], nodes, k); }
      }
      const sig = (noAccount ? 'N:' : 'A:') + nodes.map(n => n.key || n.name).join('>');
      const c = g.chains[sig] = g.chains[sig] || { count: 0, noAccount, nodes };
      c.count++;
    });
    return Object.values(groups).sort((a, b) => a.dept.localeCompare(b.dept, 'ja'))
      .map(g => Object.assign(g, { chains: Object.values(g.chains).sort((a, b) => b.count - a.count) }));
  }
  function gradeLevel(g) {                              // 比べるための数（R は同じ段の MGR と同じ高さに置く）
    const m = /^(MGR|R)(\d)(?:-(\d))?$/.exec(normGrade(g) || '');
    return m ? +m[2] * 10 + (+m[3] || 0) : null;
  }
  /* 考課の対象になれるか（最終判断は総務の確認で決める。ここは候補） */
  function eligibility(p) {
    const g = normGrade(p.grade);
    if (!g) return { eligible: null, reason: '等級を読み取れません' };
    if (/^R([5-9])/.test(g)) return { eligible: false, reason: 'R5以上は考課の対象外' };
    return { eligible: true, reason: '' };
  }

  /* ---------- 様式の割当 ---------- */
  /* rules: [{id, site, dept, grades: '*' | ['MGR1-1',…], templateId}]。個人の指定（override）があればそれを使う */
  function resolveForm(p, rules, templates, override) {
    const has = id => (templates || []).some(t => t.id === id);
    if (override) return has(override) ? { templateId: override, issue: '', individual: true } : { templateId: null, issue: '個別に指定した様式がありません' };
    const g = normGrade(p.grade);
    const hit = (rules || []).filter(r => r.site === p.site && r.dept === p.dept && (r.grades === '*' || (Array.isArray(r.grades) && r.grades.includes(g))));
    const specific = hit.filter(r => r.grades !== '*'), use = specific.length ? specific : hit;
    if (use.length !== 1) return { templateId: null, issue: use.length ? '割当が重複しています' : '様式が決まっていません' };
    return has(use[0].templateId) ? { templateId: use[0].templateId, issue: '', ruleId: use[0].id } : { templateId: null, issue: '割当先の様式がありません' };
  }

  /* ---------- 評価経路 ---------- */
  /* route: [personKey, …]（一次から順）。people: personKey → 人 */
  function routeIssues(p, route, people) {
    const out = [], r = (route || []).filter(Boolean);
    if (!r.length) return ['評価者が決まっていません'];
    if (r.length > MAX_STAGES) out.push('評価者は3人までです');
    if (new Set(r).size !== r.length) out.push('同じ評価者が重なっています');
    const me = personKey(p), myLevel = gradeLevel(p.grade);
    r.forEach((k, n) => {
      const v = people[k], st = STAGES[n] || (n + 1) + '次';
      if (k === me) { out.push(st + '：本人は評価者にできません'); return; }
      if (!v) { out.push(st + '：評価者が人員にいません'); return; }
      if (!canReview(v)) out.push(st + '：' + v.name + '（' + (v.grade || '等級なし') + '）は評価者にできる等級ではありません');
      if (!v.account || !v.account.upn) out.push(st + '：' + v.name + 'の Microsoft 365 アカウントが決まっていません');
      const lv = gradeLevel(v.grade);
      if (myLevel !== null && lv !== null && lv < myLevel) out.push(st + '：' + v.name + 'は本人より下の等級です');
      if (v.decision && v.decision.status === '退職') out.push(st + '：' + v.name + 'は退職扱いです');
    });
    return out;
  }

  /* ---------- 勤怠（給与データの月別明細から勤怠の列だけ） ---------- */
  /* 金額の列（勤怠_本給 など）と、勤怠ではない列（税制扶養数）は写さない */
  const ATT_FIELDS = [
    ['勤怠_出勤日数', '出勤日数', '日'], ['勤怠_欠勤日数', '欠勤日数', '日'], ['勤怠_有給日数', '有給日数', '日'], ['勤怠_有給残日数', '有給残日数', '日'],
    ['勤怠_休日出勤日数', '休日出勤日数', '日'], ['勤怠_代休日数', '代休日数', '日'], ['勤怠_特別休暇日数', '特別休暇日数', '日'],
    ['勤怠_就労時間', '就労時間', '時間'], ['勤怠_普通残業', '普通残業', '時間'], ['勤怠_深夜残業', '深夜残業', '時間'], ['勤怠_法定内残業時間', '法定内残業', '時間'],
    ['勤怠_休日勤務時間', '休日勤務', '時間'], ['勤怠_遅早回数', '遅早回数', '回'], ['勤怠_遅早時間', '遅早時間', '時間'], ['勤怠_有給換算時間', '有給換算時間', '時間']
  ];
  const ATT_KEYS = ATT_FIELDS.map(f => f[1]);
  const SUM_SKIP = ['有給残日数'];                      // 月の合計にしない（残高）
  /* byMonth: { 'YYYY-MM': [給与明細の行…] }（拠点のファイルを合わせたもの）。
     社員番号で1件だけ見つかった月だけ使う。2件以上は「照合できない」にする（推測しない）。 */
  function extractAttendance(p, months, byMonth) {
    const code = String(p.code || '').replace(/^0+(?=\d)/, '');
    const rows = months.map(ym => {
      const src = byMonth[ym];
      if (!src) return { ym, state: '明細なし', values: null };
      const hit = src.filter(r => String(r.従業員コード || '').replace(/^0+(?=\d)/, '') === code && (!r._site || !p.site || r._site === p.site));
      if (hit.length !== 1) return { ym, state: hit.length ? '重複' : '該当なし', values: null };
      const b = hit[0].内訳 || {}, values = {};
      // 給与の明細は 0 の項目を書かない（給与明細の画面も、無い項目は 0 として足している）。
      // 本人の行が見つかった月だけ「無い＝0」にする。残高（有給残日数）は 0 と決められないので空のまま。数字でない値も空。
      ATT_FIELDS.forEach(([src, key]) => {
        const v = b[src];
        values[key] = !(src in b) ? (SUM_SKIP.includes(key) ? null : 0) : typeof v === 'number' && Number.isFinite(v) ? v : null;
      });
      return { ym, state: 'ok', values };
    });
    const totals = {};
    ATT_KEYS.filter(k => !SUM_SKIP.includes(k)).forEach(k => {
      const vals = rows.filter(r => r.values).map(r => r.values[k]);
      totals[k] = vals.length && vals.every(v => v !== null) ? round(vals.reduce((a, b) => a + b, 0)) : null;
    });
    return { months: rows, totals, complete: rows.every(r => r.state === 'ok') };
  }

  /* 賞与の名簿の「支給率の理由」から、一部期間の候補を読む。
     「試用明け 03/01〜（…・辞令）」→ 3/1 から期末まで／「休職 04/03〜（…）」→ 期首から 4/2 まで。
     月/日だけなので、対象期間に入る年を当てる。読めないときは null（推測しない） */
  function bonusPeriod(p, per) {
    const r = String(p.bonusRatioReason || '').normalize('NFKC');
    const ratio = typeof p.bonusRatio === 'number' && p.bonusRatio > 0 && p.bonusRatio < 1 ? Math.round(p.bonusRatio * 10000) / 10000 : undefined;
    const inPeriod = (mo, d) => {
      const hits = [per.start.slice(0, 4), per.end.slice(0, 4)].map(y => y + '-' + String(mo).padStart(2, '0') + '-' + String(d).padStart(2, '0')).filter(x => x >= per.start && x <= per.end);
      return hits.length ? hits[0] : null;
    };
    let m = /試用明け\s*(\d{1,2})\/(\d{1,2})\s*〜/.exec(r);
    if (m) { const from = inPeriod(+m[1], +m[2]); if (from) return { status: '一部期間', from, to: per.end, ratio, reason: '試用期間明け（' + from + '〜。賞与の名簿の辞令）' }; }
    m = /休職\s*(\d{1,2})\/(\d{1,2})\s*〜/.exec(r);
    if (m) { const at = inPeriod(+m[1], +m[2]); if (at && at > per.start) return { status: '一部期間', from: per.start, to: dayBefore(at), ratio, reason: '休職（' + at + '〜。賞与の名簿）' }; }
    return null;
  }

  /* ---------- 事前準備のチェック ---------- */
  /* 自動で出すのは「確認してほしい候補」だけ。対象／対象外／一部期間を決めるのは総務の確認。 */
  function prepFlags(p, per, att, ctx) {
    const out = [], add = (code, label, detail, suggest) => out.push({ code, label, detail: detail || '', suggest: suggest || null });
    const el = eligibility(p);
    if (el.eligible === null) add('grade', '等級を読み取れません', '等級：' + (p.grade || '空欄'));
    else if (el.eligible === false) add('ineligible', '対象外の候補', el.reason, { status: '対象外', reason: el.reason });
    // 賞与の名簿の支給率の理由（辞令の日付が入っている）を、入社日からの見込みより優先する
    const bp = bonusPeriod(p, per);
    // 試用期間（入社日＋3か月の見込み）。期間の途中で明けた人は一部期間の候補
    if (p.joinDate && /^\d{4}-\d{2}-\d{2}$/.test(p.joinDate)) {
      const probEnd = dayBefore(addMonths(p.joinDate, 3));       // 試用期間の最終日（見込み）
      if (probEnd >= per.end) add('probation_all', '対象期間中ずっと試用期間', '入社 ' + p.joinDate + '／試用期間 〜' + probEnd + '（入社＋3か月の見込み）', bp ? null : { status: '対象外', reason: '対象期間中は試用期間' });
      else if (probEnd >= per.start) {
        const from = dayAfter(probEnd);
        add('probation_part', '対象期間の途中で試用期間が明けた', '入社 ' + p.joinDate + '／対象 ' + from + '〜' + per.end + '（入社＋3か月の見込み）', bp ? null : { status: '一部期間', from, to: per.end, reason: '試用期間明け（' + from + '〜）' });
      }
    } else add('join', '入社日が分かりません', '試用期間を確かめられません');
    if (p.bonusRatio !== undefined && p.bonusRatio !== null && Number(p.bonusRatio) < 1) add('bonus_ratio', '賞与の名簿で支給率が100%ではない', Math.round(p.bonusRatio * 10000) / 100 + '%' + (p.bonusRatioReason ? '（' + p.bonusRatioReason + '）' : ''), bp);
    if (att) {
      const zero = att.months.filter(m => m.values && m.values.出勤日数 === 0).map(m => m.ym);
      if (zero.length) add('absent', '出勤0日の月がある（休職・育休などの候補）', zero.join('、'));
      const miss = att.months.filter(m => m.state !== 'ok');
      if (miss.length) add('att_missing', '勤怠を照合できない月がある（入退社・社員番号の違いなど）', miss.map(m => m.ym + '：' + m.state).join('、'));
      const ab = att.totals.欠勤日数;
      if (ab !== null && ab >= 10) add('absence_many', '欠勤が多い', '欠勤 ' + ab + ' 日');
    } else if (ctx && ctx.attendanceCopied) add('att_none', '勤怠がありません', '');
    if (ctx && ctx.formIssue) add('form', '様式', ctx.formIssue);
    if (ctx && ctx.routeIssues && ctx.routeIssues.length) add('route', '評価経路', ctx.routeIssues.join('／'));
    return out;
  }
  /* 総務の確認（decision）で片付いていないチェック。様式と経路は確認ではなく設定で直すので、常に残す */
  const SETTING_FLAGS = ['form', 'route'];
  function openFlags(flags, decision) {
    const done = new Set((decision && decision.flagCodes) || []);
    return flags.filter(f => SETTING_FLAGS.includes(f.code) || !done.has(f.code));
  }
  /* 確認の結果。status：対象／対象外／一部期間／退職 */
  function decisionIssues(d) {
    if (!d) return ['確認されていません'];
    const out = [];
    if (!['対象', '対象外', '一部期間', '退職'].includes(d.status)) out.push('対象かどうかを選んでください');
    if (d.status !== '対象' && !String(d.reason || '').trim()) out.push('理由を書いてください');
    if (d.status === '一部期間') {
      if (!/^\d{4}-\d{2}-\d{2}$/.test(d.from || '') || !/^\d{4}-\d{2}-\d{2}$/.test(d.to || '') || d.from > d.to) out.push('対象の期間を確認してください');
      if (d.ratio !== undefined && d.ratio !== null && d.ratio !== '' && !(Number(d.ratio) > 0 && Number(d.ratio) <= 1)) out.push('割合は 0〜100% で入れてください');
    }
    return out;
  }
  const isTarget = p => !!p.decision && (p.decision.status === '対象' || p.decision.status === '一部期間');
  const specialNote = p => {
    const d = p.decision;
    if (!d || d.status === '対象') return '';
    if (d.status === '一部期間') return '一部期間 ' + d.from + '〜' + d.to + (d.ratio ? '（' + Math.round(d.ratio * 1000) / 10 + '%）' : '') + (d.reason ? '：' + d.reason : '');
    return d.status + (d.reason ? '：' + d.reason : '');
  };

  /* 評価を依頼する前に止める問題（全体） */
  function setupIssues(state) {
    const out = [];
    const people = state.people || [], byKey = indexPeople(people);
    if (!people.length) out.push('人員がいません');
    if (!(state.access && state.access.admins && state.access.admins.length)) out.push('設定する人（管理）が決まっていません');
    if (!(state.access && state.access.viewers && state.access.viewers.length)) out.push('全件を見る人（指定の4名）が決まっていません');
    (state.templates || []).forEach(t => templateIssues(t).forEach(m => out.push('様式「' + (t.name || t.id) + '」：' + m)));
    people.forEach(p => {
      const name = p.name + '（' + p.code + '）';
      if (!p.decision) { out.push(name + '：対象かどうかの確認がまだです'); return; }
      decisionIssues(p.decision).forEach(m => out.push(name + '：' + m));
      const open = openFlags(p.flags || [], p.decision).filter(f => !SETTING_FLAGS.includes(f.code));
      if (open.length) out.push(name + '：確認していないチェックがあります（' + open.map(f => f.label).join('、') + '）');
      if (!isTarget(p)) return;
      const f = resolveForm(p, state.rules, state.templates, p.templateOverride);
      if (f.issue) out.push(name + '：' + f.issue);
      routeIssues(p, (state.routes || {})[personKey(p)], byKey).forEach(m => out.push(name + '：' + m));
    });
    return out;
  }
  function indexPeople(people) { const m = {}; (people || []).forEach(p => { m[personKey(p)] = p; }); return m; }

  /* ---------- 権限の組み立て ---------- */
  /* 1行ごとに「誰が・どの強さで」。full＝管理（設定する人）、edit＝書ける、read＝見るだけ。
     同じ人に複数付くときは強いほうだけにする。 */
  const LEVELS = { full: 3, edit: 2, read: 1 };
  const low = s => String(s || '').trim().toLowerCase();
  function grant(map, upn, level) { const u = low(upn); if (!u) return; if (!map[u] || LEVELS[level] > LEVELS[map[u]]) map[u] = level; }
  function evalKey(periodId, pk, stage) { return periodId + '|' + pk + '|' + stage; }
  function attKey(periodId, pk) { return periodId + '|' + pk; }
  /* 戻り値：{ eval: {行のキー: {upn: level}}, attendance: {...} }
     - 管理：全行 full／指定の4名：全行 read
     - その段の評価者：edit（締めたあとは read）
     - 同じ人の経路にいるほかの評価者：read（上位の段も下位の段も、その人の評価だけ）
     - 勤怠：経路の評価者全員が read */
  function planAccess(state) {
    const out = { eval: {}, attendance: {} };
    const admins = (state.access && state.access.admins) || [], viewers = (state.access && state.access.viewers) || [];
    const byKey = indexPeople(state.people), locked = !!(state.meta && state.meta.locked);
    (state.people || []).filter(isTarget).forEach(p => {
      const pk = personKey(p), route = ((state.routes || {})[pk] || []).filter(Boolean);
      const reviewers = route.map(k => byKey[k] && byKey[k].account && byKey[k].account.upn).filter(Boolean);
      const base = () => { const m = {}; admins.forEach(a => grant(m, a.upn, 'full')); viewers.forEach(v => grant(m, v.upn, 'read')); return m; };
      route.forEach((k, n) => {
        const m = base();
        reviewers.forEach(u => grant(m, u, 'read'));
        const mine = byKey[k] && byKey[k].account && byKey[k].account.upn;
        if (mine) grant(m, mine, locked ? 'read' : 'edit');
        out.eval[evalKey(state.periodId, pk, n + 1)] = m;
      });
      const a = base(); reviewers.forEach(u => grant(a, u, 'read'));
      out.attendance[attKey(state.periodId, pk)] = a;
    });
    return out;
  }
  /* 今の権限（SharePoint から読んだもの）と、あるべき権限を比べる。
     actual: [{ principalId, login, isGroup, title, bindings: [{ id, kind }] }]
     kind は SharePoint の RoleTypeKind（2=閲覧 3=投稿 5=フルコントロール 1=制限付き 6=編集）
     roleIds: { full, edit, read } → 付けるときに使う権限レベルの ID */
  const KIND_OF = { full: 5, edit: 3, read: 2 };
  function upnFromLogin(login) { const s = low(login); const i = s.lastIndexOf('|'); return i >= 0 ? s.slice(i + 1) : s; }
  function diffAccess(desired, actual, roleIds) {
    const want = Object.assign({}, desired), add = [], remove = [], extra = [];
    (actual || []).forEach(a => {
      const upn = a.isGroup ? null : upnFromLogin(a.login);
      const level = upn && want[upn];
      (a.bindings || []).forEach(b => {
        if (b.kind === 1) return;                              // 制限付きアクセスは SharePoint が自動で付けるもの。触らない
        if (level && b.kind === KIND_OF[level]) { delete want[upn]; return; }
        remove.push({ principalId: a.principalId, roleDefId: b.id, who: a.title || a.login, kind: b.kind });
        extra.push(a.title || a.login);
      });
    });
    Object.keys(want).forEach(upn => add.push({ upn, level: want[upn], roleDefId: roleIds && roleIds[want[upn]] }));
    return { add, remove, ok: !add.length && !remove.length };
  }
  /* 照合：あるべき人に、あるべき強さだけが付いているか（余分な人・グループ・強すぎる権限がないか） */
  function verifyAccess(desired, actual) {
    const d = diffAccess(desired, actual);
    return { ok: d.ok, missing: d.add.map(a => a.upn + '（' + a.level + '）'), unexpected: d.remove.map(r => r.who) };
  }
  /* 変化を見つけるための指紋（同じ内容なら同じ文字列） */
  function stable(v) {
    if (Array.isArray(v)) return '[' + v.map(stable).join(',') + ']';
    if (v && typeof v === 'object') return '{' + Object.keys(v).sort().filter(k => v[k] !== undefined).map(k => JSON.stringify(k) + ':' + stable(v[k])).join(',') + '}';
    return JSON.stringify(v === undefined ? null : v);
  }
  function fingerprint(obj) {
    const s = stable(obj);
    let h = 2166136261; for (let i = 0; i < s.length; i++) { h ^= s.charCodeAt(i); h = Math.imul(h, 16777619); }
    return (h >>> 0).toString(36);
  }
  function stableAccess(map) { return Object.keys(map).sort().map(k => k + ':' + Object.keys(map[k]).sort().map(u => u + '=' + map[k][u]).join(',')).join(';'); }

  /* ---------- 一覧の表示 ---------- */
  /* 1人・1段の状態。対象外／担当未設定／未入力／下書き／提出済み */
  function stageState(item) {
    if (!item) return { code: 'none', label: '担当未設定' };
    if (item.status === 'submitted') return { code: 'submitted', label: '提出済み' };
    if (item.status === 'draft') return { code: 'draft', label: '下書き' };
    return { code: 'empty', label: '未入力' };
  }
  function ageOn(birth, asOf) {
    if (!/^\d{4}-\d{2}-\d{2}$/.test(birth || '') || !/^\d{4}-\d{2}-\d{2}$/.test(asOf || '')) return null;
    let a = +asOf.slice(0, 4) - +birth.slice(0, 4);
    if (asOf.slice(5) < birth.slice(5)) a--;
    return a;
  }
  /* 共通の絞り込み。f: {q, site, dept, grade, ageMin, ageMax, state, mine} */
  function matchPerson(row, f) {
    f = f || {};
    const p = row.person;
    if (f.q) {
      const norm = s => String(s || '').normalize('NFKC').replace(/\s/g, '').toLowerCase();
      const q = norm(f.q); if (!(norm(p.name).includes(q) || norm(p.code).includes(q))) return false;
    }
    if (f.site && p.site !== f.site) return false;
    if (f.dept && p.dept !== f.dept) return false;
    if (f.grade && normGrade(p.grade) !== f.grade) return false;
    const age = typeof p.age === 'number' ? p.age : null;
    if ((f.ageMin !== '' && f.ageMin != null) || (f.ageMax !== '' && f.ageMax != null)) {
      if (age === null) return false;                        // 年齢不明は 0 歳にしない（範囲指定のときは出さない）
      if (f.ageMin !== '' && f.ageMin != null && age < +f.ageMin) return false;
      if (f.ageMax !== '' && f.ageMax != null && age > +f.ageMax) return false;
    }
    if (f.state === 'mine_open' && !row.mineOpen) return false;
    if (f.state === 'open' && !row.stages.some(s => s && s.status !== 'submitted')) return false;
    if (f.state === 'done' && !(row.stages.length && row.stages.every(s => s && s.status === 'submitted'))) return false;
    return true;
  }

  /* ---------- 入力の点（5段階の選択か、エクセルから取り込んだ点） ---------- */
  /* エクセルで行った回は、5段階に直さず点のまま entry.points に持つ（6点満点に4点などがあるため） */
  function entryPoint(item, entry) {
    const p = entry && entry.points && entry.points[item.id];
    if (typeof p === 'number' && Number.isFinite(p)) return p;
    return itemPoint(item, entry && entry.choices && entry.choices[item.id]);
  }
  function entryScore(t, entry) {
    if (!t || !Array.isArray(t.items) || !t.items.length) return null;
    let s = 0;
    for (const i of t.items) { const p = entryPoint(i, entry); if (p === null) return null; s += p; }
    return round(s);
  }
  function entryRadar(t, entry) {
    return (t.items || []).map(i => { const p = entryPoint(i, entry); return p === null ? null : round(p / i.max * 100, 1); });
  }

  /* ---------- エクセルで行った回を取り込む ---------- */
  /* 賞与の回の名前（「2026夏」「2026冬」）→ 対象期（2026-summer） */
  function seasonPeriod(season) {
    const m = /^(\d{4})\s*(夏|冬)/.exec(String(season || ''));
    return m ? m[1] + '-' + (m[2] === '夏' ? 'summer' : 'winter') : null;
  }
  const VARIANT = { '髙': '高', '齊': '斉', '齋': '斉', '斎': '斉', '﨑': '崎', '邊': '辺', '邉': '辺', '澤': '沢', '濱': '浜' };
  const nameKey = s => normName(s).replace(/[髙齊齋斎﨑邊邉澤濱]/g, c => VARIANT[c]);
  const sameRater = (a, b) => { const x = nameKey(a), y = nameKey(b); return !!x && !!y && (x.startsWith(y) || y.startsWith(x)); };
  /* 賞与の名簿（エクセルの考課表から読んだもの）→ 考課アプリの行に入れる中身。
     エクセルの段（一次・二次・三次の欄）と考課アプリの段は、ずれることがある（工場は欄の位置が役職で決まっている）ので、
     まず評定者の名前で合わせ、合わない段だけ順番で合わせる。
     rows: その対象期の評価の行／people: 名簿の 対象者／at: 取り込んだ日時
     戻り値：{ plan:[{row, entry, xlStage, rater, moved}], problems:[{name, msg}] } */
  function excelImportPlan(rows, people, at) {
    const plan = [], problems = [];
    const txt = v => String(v == null ? '' : v).trim(), lab = s => normName(s);
    (people || []).forEach(p => {
      const k = p.考課, name = txt(p.氏名);
      if (!k || !Array.isArray(k.総点) || !k.総点.some(v => Number(v) > 0)) return;
      const pk = personKey({ site: p.拠点, code: p.社員番号 });
      const mine = (rows || []).filter(r => r.personKey === pk && r.stage >= 1 && r.meta && !r.meta.removed).sort((a, b) => a.stage - b.stage);
      if (!mine.length) { problems.push({ name, msg: '考課アプリに行がない（対象外か、名簿にいない）' }); return; }
      const cm = (kind, n) => ((k.コメント || {})[kind] || []).filter(c => txt(c.段階) === '第' + STAGES[n]);
      const xs = [0, 1, 2].filter(n => Number(k.総点[n]) > 0).map(n => {
        // 評定者の欄とコメント欄の名前は、どちらも外れていることがある（様式の書き残しなど）。経路にいるほうを使い、どちらもいなければコメントを書いた人
        const cands = [txt(([].concat(cm('良かった点', n), cm('反省すべき点', n)).find(c => txt(c.評定者)) || {}).評定者), txt((k.評定者 || [])[n])].filter(Boolean);
        const rater = cands.find(c => mine.some(m => sameRater(m.meta.reviewer && m.meta.reviewer.name, c))) || cands[0] || '';
        return { n, rater };
      });
      const used = new Set(), pair = [];
      xs.forEach(x => { const r = x.rater && mine.find(m => !used.has(m) && sameRater(m.meta.reviewer && m.meta.reviewer.name, x.rater)); if (r) { used.add(r); pair.push([x, r]); } });
      xs.filter(x => !pair.some(q => q[0] === x)).forEach(x => {
        const r = mine.find(m => !used.has(m));
        if (r) { used.add(r); pair.push([x, r]); } else problems.push({ name, msg: 'エクセルの' + STAGES[x.n] + '（' + (x.rater || '名前なし') + '）を入れる段がない' });
      });
      pair.forEach(([x, row]) => {
        const t = row.meta.template, n = x.n, items = k.項目 || [], points = {};
        if (row.status === 'submitted' && !(row.entry && row.entry.source === 'excel')) { problems.push({ name, msg: STAGES[row.stage - 1] + 'は考課アプリで提出済みなので入れない' }); return; }
        const bad = [];
        (t.items || []).forEach(ti => {
          const e = items.find(i => lab(i.項目) === lab(ti.label));
          const v = e && Number((e.点 || [])[n]);
          if (!e || !Number.isFinite(v)) bad.push('「' + ti.label + '」がエクセルにない'); else if (v < 0 || v > ti.max) bad.push('「' + ti.label + '」の点が満点を超える'); else points[ti.id] = v;
        });
        items.forEach(i => { const v = Number((i.点 || [])[n]) || 0; if (v && !(t.items || []).some(ti => lab(ti.label) === lab(i.項目))) bad.push('エクセルの「' + txt(i.項目) + '」が様式にない'); });
        if (!bad.length && Math.abs(entryScore(t, { points }) - Number(k.総点[n])) > 0.01) bad.push('項目の合計がエクセルの総点と合わない');
        if (bad.length) { problems.push({ name, msg: STAGES[n] + '：' + bad.join('・') }); return; }
        const text = kind => cm(kind, n).map(c => txt(c.コメント)).filter(Boolean).join('\n\n');
        const who = row.meta.reviewer ? row.meta.reviewer.name : '';
        plan.push({ row, xlStage: n + 1, rater: x.rater, other: !!x.rater && !sameRater(who, x.rater),
          entry: { source: 'excel', points, itemComments: {}, goodPoints: text('良かった点'), improvementPoints: text('反省すべき点'), note: '', rater: x.rater, importedAt: at } });
      });
    });
    return { plan, problems };
  }

  /* ---------- 社長の最終評価（賞与の確定版から） ---------- */
  /* 社長の最終評価は、評価の行と同じリストに「段 0」の行として入れる（1人1行）。
     見られる人はその人の勤怠の行と同じ（設定する人・全件を見る人・経路の評価者）。社長のコメントは評価者にそのまま見せる（2026-12-11 社長・福田決定）。
     金額（評価額・支給額）は入れない。考課アプリは評価のための画面で、お金は賞与の画面だけに置く。 */
  const FINAL_STAGE = 0;
  /* 賞与の確定版（賞与_確定/<回>.json）→ 入れる中身
     rows: その対象期の評価の行／doc: 確定版／at: 入れた日時
     戻り値：{ plan:[{pk, person, existing, entry, changed}], problems:[{name, msg}], fixedAt } */
  function finalImportPlan(rows, doc, at) {
    const plan = [], problems = [], txt = v => String(v == null ? '' : v).trim();
    const dec = (doc && doc.決定) || {}, fix = dec.FIX || null;
    if (!fix) return { plan, problems: [{ name: '', msg: '確定版に FIX がありません（社長が FIX したあとに書き出したものを使ってください）' }], fixedAt: '' };
    const people = ((doc.対象者 || {}).対象者) || [];
    people.forEach(p => {
      const code = txt(p.社員番号), name = txt(p.氏名), pk = personKey({ site: p.拠点, code });
      const stages = (rows || []).filter(r => r.personKey === pk && r.stage >= 1 && r.meta && r.meta.person && !r.meta.removed);
      const rank = txt((dec.ランク || {})[code] || p.部門評価);
      if (!stages.length) { problems.push({ name, msg: '考課アプリに評価の行がない（考課の対象外か、名簿にいない）' }); return; }
      if (!rank) { problems.push({ name, msg: '確定版に決定ランクがない' }); return; }
      const existing = (rows || []).find(r => r.personKey === pk && r.stage === FINAL_STAGE) || null;
      const entry = { rank, comment: txt((dec.社長コメント || {})[code]), season: txt(doc.回), fixedAt: fix.日時 || '', importedAt: at };
      const old = existing && existing.entry || {};
      plan.push({ pk, person: stages[0].meta.person, period: stages[0].meta.period, existing, entry, changed: !existing || old.rank !== entry.rank || (old.comment || '') !== entry.comment || old.fixedAt !== entry.fixedAt });
    });
    return { plan, problems, fixedAt: fix.日時 || '' };
  }

  /* ---------- 部署ごとの評価者（☑の表） ---------- */
  /* 部署の評価者の並び（一次から順）→ その人の経路。本人と、本人より下の等級の人は飛ばし、3人まで */
  function deptRoute(p, reviewers, byKey) {
    const me = personKey(p), mine = gradeLevel(p.grade);
    return (reviewers || []).filter(k => {
      const v = byKey[k]; if (!v || k === me || !canReview(v)) return false;
      const lv = gradeLevel(v.grade);
      return !(mine !== null && lv !== null && lv < mine);
    }).slice(0, MAX_STAGES);
  }
  const deptOf = p => p.site + '|' + p.dept;
  const routeTarget = p => !p.reviewerOnly && (!p.decision || isTarget(p));
  /* 部署の人を分ける：個別の経路の人／その部署で評価者になっている人（自分の経路は上の人まで続くので、この表では触らない）／ふつうの人 */
  function deptMembers(people, routes, overrides, dept) {
    const ms = (people || []).filter(p => routeTarget(p) && deptOf(p) === dept), ov = overrides || {};
    const rv = new Set();
    ms.forEach(p => { if (!ov[personKey(p)]) ((routes || {})[personKey(p)] || []).forEach(k => k && rv.add(k)); });
    return { all: ms, individual: ms.filter(p => ov[personKey(p)]), selfReviewers: ms.filter(p => !ov[personKey(p)] && rv.has(personKey(p))), regular: ms.filter(p => !ov[personKey(p)] && !rv.has(personKey(p))) };
  }
  /* 部署ごとの今の姿。部署の並びは、ふつうの人の経路でいちばん多いもの（同じ数なら長いほう）。
     部署の中に経路が2通り以上あるときは、少ないほうの人が「そろっていない」に出る（③で個別の経路にするか、そろえる）
     戻り値：[{ dept, total, reviewers:[k], individual, selfReviewers:[pk], mixed:[pk] }]（mixed＝部署の並びと経路が違う人） */
  function deptReviewerView(people, routes, overrides) {
    const byKey = indexPeople(people);
    const depts = [...new Set((people || []).filter(routeTarget).map(deptOf))].sort((a, b) => a.localeCompare(b, 'ja'));
    return depts.map(dept => {
      const m = deptMembers(people, routes, overrides, dept), count = {};
      m.regular.forEach(p => { const r = ((routes || {})[personKey(p)] || []).filter(Boolean); if (r.length) { const s = r.join('>'); count[s] = (count[s] || 0) + 1; } });
      const top = Object.keys(count).sort((a, b) => (count[b] - count[a]) || (b.split('>').length - a.split('>').length))[0];
      const reviewers = top ? top.split('>') : [];
      const mixed = m.regular.filter(p => deptRoute(p, reviewers, byKey).join() !== ((routes || {})[personKey(p)] || []).filter(Boolean).join()).map(personKey);
      return { dept, total: m.all.length, reviewers, individual: m.individual.length, selfReviewers: m.selfReviewers.map(personKey), mixed };
    });
  }
  /* 表を見やすくするため、評価者がつながる部署どうしを1つのまとまりにする（工場・総務・営業のように分かれる）。
     列は、そのまとまりの部署に出てくる評価者だけ（等級の低い順）。評価者のいない部署は最後に1つのまとまりにする。
     戻り値：[{ id, title（いちばん多い最後の評価者）, reviewers:[k], depts:[view の行] }] */
  function deptBlocks(view, people) {
    const byKey = indexPeople(people), parent = {};
    const find = x => { while (parent[x] !== x) { parent[x] = parent[parent[x]]; x = parent[x]; } return x; };
    const join = (a, b) => { parent[find(a)] = find(b); };
    (view || []).forEach(v => { parent['d:' + v.dept] = 'd:' + v.dept; v.reviewers.forEach(k => { if (!parent['r:' + k]) parent['r:' + k] = 'r:' + k; join('d:' + v.dept, 'r:' + k); }); });
    const groups = {}, none = [];
    (view || []).forEach(v => { if (!v.reviewers.length) { none.push(v); return; } const g = find('d:' + v.dept); (groups[g] = groups[g] || []).push(v); });
    const lv = k => { const l = gradeLevel((byKey[k] || {}).grade); return l === null ? 99 : l; };
    const people_ = b => b.depts.reduce((n, v) => n + v.total, 0);
    const out = Object.values(groups).map(ds => {
      const reviewers = [...new Set(ds.flatMap(v => v.reviewers))].sort((a, b) => (lv(a) - lv(b)) || String((byKey[a] || {}).name).localeCompare(String((byKey[b] || {}).name), 'ja'));
      const last = {}; ds.forEach(v => { const k = v.reviewers[v.reviewers.length - 1]; last[k] = (last[k] || 0) + 1; });
      const top = Object.keys(last).sort((a, b) => last[b] - last[a])[0];
      return { id: top, title: (byKey[top] || {}).name || '', reviewers, depts: ds };
    }).sort((a, b) => (people_(b) - people_(a)) || a.title.localeCompare(b.title, 'ja'));   // 人の多いまとまりから
    if (none.length) out.push({ id: '', title: '', reviewers: [], depts: none });
    return out;
  }
  /* 評価者を足す：等級の順の位置に入れる（同じ等級なら後ろ）。外す：抜くだけ */
  function toggleReviewer(list, k, on, byKey) {
    const cur = (list || []).filter(x => x !== k);
    if (!on) return cur;
    const lv = gradeLevel((byKey[k] || {}).grade);
    const at = lv === null ? -1 : cur.findIndex(x => { const l = gradeLevel((byKey[x] || {}).grade); return l !== null && l > lv; });
    if (at < 0) cur.push(k); else cur.splice(at, 0, k);
    return cur;
  }
  /* 部署の並びを、その部署のふつうの人の経路に入れる（個別の経路の人・評価者になっている人・新しく評価者にした人・対象外と退職の人は変えない）。
     戻り値：{ routes（新しい写し）, changed:[pk] } */
  function applyDeptReviewers(people, routes, overrides, dept, reviewers) {
    const byKey = indexPeople(people), out = Object.assign({}, routes), changed = [];
    deptMembers(people, routes, overrides, dept).regular.filter(p => !(reviewers || []).includes(personKey(p))).forEach(p => {
      const k = personKey(p), next = deptRoute(p, reviewers, byKey);
      if (next.join() !== ((routes || {})[k] || []).filter(Boolean).join()) changed.push(k);
      out[k] = next;
    });
    return { routes: out, changed };
  }

  return {
    deptRoute, deptReviewerView, deptBlocks, toggleReviewer, applyDeptReviewers,
    entryPoint, entryScore, entryRadar, seasonPeriod, excelImportPlan, sameRater, FINAL_STAGE, finalImportPlan,
    RANKS, THRESHOLDS, CHOICES, STAGES, MAX_STAGES, REVIEWER_GRADES, ATT_FIELDS, ATT_KEYS, SUM_SKIP, SETTING_FLAGS,
    round, uniformPoints, rankFor, templateIssues, normalizeTemplate, score, itemPoint, radarValues, submitIssues,
    period, payrollMonths, addMonths, personKey, normGrade, normName, canReview, routesFromDirectory, suggestHeads, deptChains, gradeLevel, eligibility, resolveForm, routeIssues,
    extractAttendance, prepFlags, openFlags, decisionIssues, isTarget, specialNote, setupIssues, indexPeople,
    planAccess, diffAccess, verifyAccess, upnFromLogin, evalKey, attKey, fingerprint, stableAccess, stageState, ageOn, matchPerson
  };
});
