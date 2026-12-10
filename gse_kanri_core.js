/* ============================================================
   GSE 生産管理（試作）の計算部分（gse_kanri_core.js）
   ------------------------------------------------------------
   画面（gse_kanri.html）から使う。テストは tests/test_gse_kanri_core.cjs。

   ★数字の出どころ★
     試行中   ：Excel「GSEトレーラー_生産進捗.xlsx」の「管理表」「当て込み」タブを読む（Excel → HTML の一方向）
               HTML で入れた計画・実績は SharedMasters の gse_kanri.json に保存する（Excel には書かない）
     本番     ：Excel をやめて gse_kanri.json だけにする（そのときは Excel の読み込みを外す）

   ★計算のきまり（Excel の管理表と同じ）★
     基準日         ：今日の前日。基準日までの計画は書き換えない（実績で見る）
     累計計画       ：基準日までの実績 ＋ 基準日より後の計画
     受注との差     ：受注数 − 4月前 − 累計計画（＋は計画が足りない、−は作りすぎ）
     月目標         ：表示月の計画の合計
     月着地         ：表示月の、基準日までの実績 ＋ 基準日より後の計画
     遅延           ：基準日までの（計画 − 挽回分）の合計 − 基準日までの実績の合計（状態が「終了」の行は出さない）
     挽回分         ：計画のマスに「6+2」と入れると、+2 は遅れを取り戻す分（遅延の計算から外す）
   ============================================================ */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory();
  else root.GseCore = factory();
})(typeof self !== 'undefined' ? self : this, function () {
  'use strict';

  var KANRI_SHEET = '管理表';
  var ATE_SHEET = '当て込み';
  var MASTER_SHEET = '案件マスタ';   // 月目標（会社・機種・仕様ごと、月ごと）
  /* 管理表の列（0 から数える）：A 会社名 B 機種 C 班 D 工程（実績の行は担当） E 計画/実績 F 状態 H 受注数 N 4月前 O 仕様 P 内外 S 担当メモ、Y から日付
     B2 基準日、B3 表示月 */
  var COL = { co: 0, model: 1, han: 2, proc: 3, state: 5, order: 7, before: 13, spec: 14, inout: 15, memo: 18, day0: 24 };
  var FIRST_ROW = 5, LAST_ROW = 528;     // 6 行目〜529 行目（計画・実績の 2 行で 1 組）
  /* 区分の並び（当て込みの候補・現場ビューの並び） */
  var CLS_ORDER = ['フレーム', '機工', 'サブ組', '総組', 'タイヤ組', '完組'];
  /* 班の並び（管理表印刷・現場掲示と同じ。Excel の管理表印刷もこの順） */
  var HAN_ORDER = ['フレーム班', '機工班', 'サブ組班', '総組班', 'タイヤ組班', '完組班', 'ロボット'];
  function hanRank(h) { var i = HAN_ORDER.indexOf(norm(h)); return i < 0 ? HAN_ORDER.length : i; }
  /* 管理表の行の番号を、班の順（同じ班の中は今の順）に並べ替える */
  function sortByHan(rows, idx) {
    return idx.slice().sort(function (a, b) { return hanRank(rows[a].han) - hanRank(rows[b].han) || a - b; });
  }
  /* 会社名・機種ごとにまとめる。まとまりの順は Excel で最初に出てくる順、中の工程は Excel と同じ順（HTML で足した工程はそのまとまりの最後） */
  /* ord＝HTML で並べ替えた順（{ 会社|機種: [行の印, …] }）。並べ替えた機種はその順、ほかは Excel の順 */
  function modelKey(r) { return norm(r.co) + '|' + norm(r.model); }
  function sortByModel(rows, idx, ord) {
    var first = {};
    rows.forEach(function (r, i) { var k = modelKey(r); if (!(k in first)) first[k] = i; });
    var g = function (i) { return first[modelKey(rows[i])]; };
    var p = function (i) { var l = ord && ord[modelKey(rows[i])]; var n = l ? l.indexOf(rowKey(rows[i])) : -1; return n >= 0 ? n : 1e6 + i; };
    return idx.slice().sort(function (a, b) { return g(a) - g(b) || p(a) - p(b) || a - b; });
  }
  /* その日までの実績の合計（累計実績の行） */
  function cumActs(r) {
    var out = [], s = 0;
    r.act.forEach(function (v) { s += v || 0; out.push(s); });
    return out;
  }

  /* ---------- 小さな道具 ---------- */
  function str(v) { return String(v == null ? '' : v).trim(); }
  function norm(s) { return str(s).normalize('NFKC').replace(/[\s　]/g, ''); }
  function num(v) {
    if (v == null || v === '') return null;
    var n = typeof v === 'number' ? v : Number(String(v).normalize('NFKC').replace(/,/g, ''));
    return isFinite(n) ? n : null;
  }
  function day0(d) { return new Date(d.getFullYear(), d.getMonth(), d.getDate()); }
  function addDays(d, n) { return new Date(d.getFullYear(), d.getMonth(), d.getDate() + n); }
  function xlDate(v) {
    if (v instanceof Date) return day0(v);
    if (typeof v === 'number' && v > 20000 && v < 80000) return new Date(1899, 11, 30 + Math.floor(v));
    if (typeof v === 'string') {
      var m = v.match(/(\d{4})[\/\-.](\d{1,2})[\/\-.](\d{1,2})/);
      if (m) return new Date(+m[1], +m[2] - 1, +m[3]);
    }
    return null;
  }
  function isoDay(d) {
    return d.getFullYear() + '-' + String(d.getMonth() + 1).padStart(2, '0') + '-' + String(d.getDate()).padStart(2, '0');
  }
  function fromIso(s) { var m = String(s).split('-'); return new Date(+m[0], +m[1] - 1, +m[2]); }

  /* SheetJS の workbook → sheet(name)(r, c) の形にする（テストでは配列で作る） */
  function fromSheetJS(XLSX, wb) {
    return function (name) {
      var ws = wb.Sheets[name];
      if (!ws) return null;
      return function (r, c) { var x = ws[XLSX.utils.encode_cell({ r: r, c: c })]; return x ? x.v : null; };
    };
  }

  /* 計画のマス：「6」「6+2」（+2 が挽回分）「+2」。空は null、読めないものは undefined */
  function parsePlanCell(raw) {
    if (typeof raw === 'number') return raw < 0 ? undefined : { total: raw, rec: null };
    var s = String(raw == null ? '' : raw).normalize('NFKC').replace(/[\s　]/g, '').replace(/[ー−–]/g, '-');
    if (s === '') return null;
    var m = s.match(/^(\d{0,5})(?:([+-])(\d{1,5}))?$/);
    if (!m || (m[1] === '' && !m[2])) return undefined;
    var base = m[1] === '' ? 0 : +m[1], rec = m[2] ? (m[2] === '+' ? 1 : -1) * +m[3] : 0;
    if (base + rec < 0) return undefined;
    return { total: base + rec, rec: rec || null };
  }
  function planText(total, rec) {
    if (total == null) return '';
    if (!rec) return String(total);
    return (total - rec) + (rec > 0 ? '+' : '-') + Math.abs(rec);
  }
  /* 実績のマス：0 以上の整数。空は null、読めないものは undefined */
  function parseActCell(raw) {
    if (raw == null || raw === '') return null;
    var n = num(raw);
    return n == null || n < 0 ? undefined : n;
  }
  /* 行を見分けるキー：会社・機種・仕様・班・工程と、Excel の行番号（同じ会社・機種・班・工程の行が 2 つある機種があるため） */
  function rowKey(r) { return [norm(r.co), norm(r.model), norm(r.spec), norm(r.han), norm(r.proc), r.xlRow].join('|'); }
  function isOutside(r) { return /外作/.test(str(r.inout)) || /外作/.test(str(r.staff)); }

  /* ---------- Excel の管理表を読む ---------- */
  function parseKanri(sheet) {
    var K = sheet(KANRI_SHEET);
    if (!K) throw new Error('Excel に「' + KANRI_SHEET + '」のタブがありません');
    var dates = [], off = [], c = COL.day0;
    while (c < 700) {
      var d = xlDate(K(3, c));
      if (!d) break;
      dates.push(d);
      var w = K(2, c);
      off.push(w === 0 || w === '0');
      c++;
    }
    if (!dates.length) throw new Error('「' + KANRI_SHEET + '」の4行目（Y 列から）に日付がありません');
    var rows = [];
    for (var r = FIRST_ROW; r <= LAST_ROW; r += 2) {
      var co = str(K(r, COL.co)), model = str(K(r, COL.model)), proc = str(K(r, COL.proc));
      if (!co && !model && !proc) continue;
      if (!proc && !hasNum(K, r, dates.length)) continue;   // 工程が空の「空き行」は出さない
      var plan = [], rec = [], act = [];
      for (var j = 0; j < dates.length; j++) {
        var p = parsePlanCell(K(r, COL.day0 + j));
        plan.push(p ? p.total : null); rec.push(p ? p.rec : null);
        var a = parseActCell(K(r + 1, COL.day0 + j));
        act.push(a == null ? null : a);
      }
      var staff = str(K(r + 1, COL.proc));
      if (/^▲/.test(staff)) staff = '';                     // 「▲ 空き行：工程名を入れる」などの案内
      var han = str(K(r, COL.han));
      rows.push({
        xlRow: r + 1 /* Excel の計画の行番号（当て込みの # と同じ） */, co: co, model: model, han: han, proc: proc, cls: han.replace(/班$/, ''),
        memo: str(K(r + 1, COL.memo)),
        state: str(K(r, COL.state)), order: num(K(r, COL.order)), before: num(K(r, COL.before)),
        spec: str(K(r, COL.spec)), inout: str(K(r, COL.inout)), staff: staff, plan: plan, rec: rec, act: act
      });
    }
    var dm = xlDate(K(2, 1));
    return { dates: dates, off: off, rows: rows, month: dm ? { y: dm.getFullYear(), m: dm.getMonth() + 1 } : null };
  }
  function hasNum(K, r, n) {
    for (var j = 0; j < n; j++) if (num(K(r, COL.day0 + j)) || num(K(r + 1, COL.day0 + j))) return true;
    return false;
  }
  function ymKey(y, m) { return y + '-' + String(m).padStart(2, '0'); }
  /* 案件マスタの月目標：5 行目から、A 会社名・B 機種・C 仕様、AK〜AV が月ごと（4 行目に月の日付） */
  /* 案件マスタの一覧（会社・機種・仕様・受注数）。月次サマリの並びに使う */
  function parseAnken(sheet) {
    var M = sheet(MASTER_SHEET), out = [];
    if (!M) return null;
    for (var r = 4; r <= 103; r++) {
      var co = str(M(r, 0)), model = str(M(r, 1));
      if (!co && !model) continue;
      out.push({ co: co, model: model, spec: str(M(r, 2)), order: num(M(r, 3)) });
    }
    return out;
  }
  function parseTargets(sheet) {
    var M = sheet(MASTER_SHEET);
    if (!M) return null;
    var cols = [];
    for (var c = 36; c <= 47; c++) { var d = xlDate(M(3, c)); if (d) cols.push({ c: c, ym: ymKey(d.getFullYear(), d.getMonth() + 1) }); }
    var out = {};
    for (var r = 4; r <= 103; r++) {
      var co = str(M(r, 0)), model = str(M(r, 1));
      if (!co && !model) continue;
      var key = targetKey(co, model, M(r, 2)), o = out[key] = out[key] || {};
      cols.forEach(function (x) { var v = num(M(r, x.c)); if (v) o[x.ym] = (o[x.ym] || 0) + v; });
    }
    return out;
  }
  function targetKey(co, model, spec) { return [norm(co), norm(model), norm(spec)].join('|'); }

  /* ---------- Excel の当て込みを読む ----------
     4 行目の D 列から日付。5 行目から 2 行で 1 人（上が 1 つ目の仕事、下が「└ 2つ目」）。
     マスの文字は「HSEC 刻み（会社名）#198」。# のあとは管理表の計画の行番号。 */
  function parseLabel(s) {
    s = str(s);
    if (!s) return null;
    var m = s.match(/^(.*?)\s*#\s*(\d+)\s*$/);
    return m ? { text: m[1].trim(), xlRow: +m[2] } : { text: s, xlRow: null };
  }
  function parseAte(sheet) {
    var A = sheet(ATE_SHEET);
    if (!A) return null;
    var dates = [], c = 3;
    while (c < 400) { var d = xlDate(A(3, c)); if (!d) break; dates.push(d); c++; }
    var people = [];
    for (var r = 4; r < 300; r += 2) {
      var name = str(A(r, 0));
      if (!name) { if (r > 120) break; continue; }
      var t1 = [], t2 = [];
      for (var j = 0; j < dates.length; j++) { t1.push(parseLabel(A(r, 3 + j))); t2.push(parseLabel(A(r + 1, 3 + j))); }
      people.push({ name: name, han: str(A(r, 1)), t1: t1, t2: t2, t3: t1.map(function () { return null; }) });
    }
    return { dates: dates, people: people };
  }

  function parseWorkbook(sheet) {
    var k = parseKanri(sheet);
    var tg = parseTargets(sheet);
    k.rows.forEach(function (r) { r.target = tg ? tg[targetKey(r.co, r.model, r.spec)] || {} : null; });
    k.anken = parseAnken(sheet);
    k.ate = parseAte(sheet);
    return k;
  }

  /* ---------- 計算 ---------- */
  /* 基準日（今日の前日）までの最後の列の番号。表の最初より前なら -1 */
  function baseIndex(dates, today) {
    var b = addDays(day0(today), -1).getTime(), i = -1;
    for (var j = 0; j < dates.length; j++) if (dates[j].getTime() <= b) i = j;
    return i;
  }
  /* 1 行ぶんの集計。month は { y, m }（m は 1〜12） */
  /* ti＝今日の列。今日の実績が入っていれば、遅延は今日まで数える（フレームの製造計画と同じ） */
  function rowCalc(r, dates, bi, month, ti) {
    var cumAct = 0, cumPlan = 0, mTarget = 0, mLand = 0, mAct = 0, due = 0, done = 0, anyPlan = false, anyAct = false;
    var withToday = ti != null && ti > bi && r.act[ti] != null;
    var edge = withToday ? ti : bi, recPlus = 0, recMinus = 0;
    for (var j = 0; j < dates.length; j++) {
      var p = r.plan[j], a = r.act[j], rc = r.rec ? r.rec[j] : null;
      var inM = month && dates[j].getFullYear() === month.y && dates[j].getMonth() + 1 === month.m;
      if (p != null) anyPlan = true;
      if (a != null) anyAct = true;
      if (a != null) cumAct += a;
      /* 累計計画・月着地：今日の実績が入っていれば、今日は計画ではなく実績で数える（今日の計画が残って受注数を超えないように） */
      if (j <= edge) {
        if (a != null) { cumPlan += a; if (inM) { mLand += a; } }
      } else if (p != null) { cumPlan += p; if (inM) mLand += p; }
      if (j <= edge) {
        if (a != null) done += a;
        if (p != null || rc) due += (p || 0) - (rc || 0);
      } else if (rc) recPlus += rc;   // 先の挽回(+)・調整(−)は差し引きで見る（フレームと同じ）
      if (inM) { if (p != null) mTarget += p; if (a != null) mAct += a; }
    }
    var order = r.order, before = r.before || 0;
    var ended = /終了/.test(str(r.state));
    var mPlan = mTarget;   // その工程のその月の計画の合計
    if (r.target) mTarget = month && r.target[ymKey(month.y, month.m)] || null;   // 月目標は案件マスタ（完組＝完成の目標。Excel と同じ）
    var diff = order == null ? null : order - before - cumPlan;
    /* 遅れは受注数まで：今日までの計画の合計が受注数を超えている（計画を後ろにずらしたとき前の計画が残っている など）ときは、
       超えた分は数えない。超えた分は overPlan で知らせる */
    var cap = order == null ? null : order - before, overPlan = cap != null && due > cap ? Math.round((due - cap) * 100) / 100 : 0;
    var delay = ended ? null : Math.round(((cap != null ? Math.min(due, cap) : due) - done) * 100) / 100;
    /* 挽回：遅れがあるとき、先の計画で受注数まで届いていれば（受注との差が 0 以下）「挽回○」。
       届いていない分（受注との差、遅れより多くは数えない）が「未計画」。Excel の遅延の列（計画の行）と同じ */
    var short = delay > 0 && diff != null ? Math.max(0, Math.min(delay, diff)) : null;
    var recNet = Math.round(recPlus * 100) / 100; recPlus = Math.max(0, recNet); recMinus = Math.max(0, -recNet);
    return {
      cumPlan: cumPlan, cumAct: cumAct, short: short, withToday: withToday, recPlus: recPlus, recMinus: recMinus,
      status: delayStatus(delay, recPlus, recMinus, diff),
      diff: diff,
      mTarget: mTarget, mPlan: mPlan, mLand: mLand, mAct: mAct, overPlan: ended ? 0 : overPlan,
      delay: delay,
      ended: ended, outside: isOutside(r), anyPlan: anyPlan, anyAct: anyAct
    };
  }
  /* 遅延の列に出す言葉（フレームの製造計画と同じ考え）
     遅れ：明日以降の計画に足した挽回分（+）が遅れに足りているか
     先行：明日以降の計画を減らした調整（−）が先行分に足りているか */
  function delayStatus(delay, recPlus, recMinus, diff) {
    /* 明日以降の計画に入れた挽回分（+）・調整分（−）が、遅れ・先行に足りているかだけを見る（フレームと同じ） */
    if (delay == null || delay === 0) return null;
    if (delay > 0) {
      if (recPlus >= delay) return { ok: true, text: '挽回✓' };
      /* 累計計画が受注数まで入っていれば、残りは全部今日以降の計画に入っている＝遅れも取り戻す計画になっている */
      if (diff != null && diff <= 0) return { ok: true, text: '挽回✓', byOrder: true };
      return { ok: false, text: recPlus > 0 ? '挽回' + recPlus : '挽回なし', rest: recPlus > 0 ? delay - recPlus : null };
    }
    var ah = -delay;
    if (recMinus >= ah) return { ok: true, text: '調整✓' };
    return { ok: false, text: recMinus > 0 ? '調整' + recMinus : '調整なし', rest: recMinus > 0 ? ah - recMinus : null };
  }
  /* 先の計画を直したときの挽回分・調整分（工場は普通に数字を入れるだけ）。
     遅れているときに増やした分は挽回分（+）、先行しているときに減らした分（消した分も）は調整分（−）として残す。
     遅れも先行もないときの付け替えは、ただの計画の変更（印は付けない） */
  function autoRec(origTotal, origRec, newTotal, delay) {
    var d = (newTotal || 0) - (origTotal || 0), rec = origRec || 0;
    if (delay > 0 && d > 0) rec += d;
    else if (delay < 0 && d < 0) rec += d;
    return rec || null;
  }
  /* 上の決め方を、フレームの製造計画（nouki_kaitou の autoRec）と同じにしたもの。今はこちらを使う。
     「このマスを元の値（ot・orc）にしたときの、遅れ・先行と、その先の挽回(+)・調整(−)の合計」で決める。
     ・遅れで増やした分は、まだ挽回が入っていない遅れの分まで挽回(+)。先行の調整(−)があれば、残りでその調整を取り消す
     ・先行で減らした分は、まだ調整が入っていない先行の分まで調整(−)。遅れの挽回(+)があれば、残りでその挽回を取り消す
     ・挽回はそのマスの計画より多くしない
     bi・ti：遅れを数える日（ti を渡すと、今日の実績が入っていれば今日まで）。実績を後から入れたときは bi＝その実績の日、ti＝null
     GSE の delay は「遅れが +」（フレームとは符号が逆） */
  function autoRecRow(r, dates, j, total, ot, orc, bi, ti) {
    var keepP = r.plan[j], keepR = r.rec[j];
    r.plan[j] = ot == null ? null : ot; r.rec[j] = orc || null;
    var c0 = rowCalc(r, dates, bi, null, ti);
    r.plan[j] = keepP; r.rec[j] = keepR;
    var delay = c0.delay || 0, recNet = (c0.recPlus || 0) - (c0.recMinus || 0), diff = (total || 0) - (ot || 0), add = 0;
    if (diff > 0) {
      add = Math.min(diff, Math.max(0, delay - Math.max(0, recNet)));
      add += Math.min(diff - add, Math.max(0, -recNet));
    } else if (diff < 0) {
      add = -Math.min(-diff, Math.max(0, -delay + Math.min(0, recNet)));
      add -= Math.min(-diff + add, Math.max(0, recNet));
    }
    var rc = Math.round(((orc || 0) + add) * 100) / 100 || null;
    if (rc > 0 && rc > (total || 0)) rc = total > 0 ? total : null;
    return rc;
  }
  /* 実績を入れ直したときの数え直し：cells＝[{ j, total, ot, orc }]（＋−を書かずに入れた先の計画）。
     全部を元の値に戻してから、日付の順に一つずつ、実績の日 da までの遅れ・先行で数え直す。r の plan・rec を書き換え、c.rc を返す */
  function reAutoRow(r, dates, da, cells) {
    cells = cells.slice().sort(function (a, b) { return a.j - b.j; });
    cells.forEach(function (c) { r.plan[c.j] = c.ot == null ? null : c.ot; r.rec[c.j] = c.orc || null; });
    cells.forEach(function (c) {
      c.rc = autoRecRow(r, dates, c.j, c.total, c.ot, c.orc, da, null);
      r.plan[c.j] = c.total; r.rec[c.j] = c.rc;
    });
    return cells;
  }
  /* 実績を後から入れたときに数え直す、前に保存した計画の直し（保存の記録 log から）。
     実績の日 da の 0 時より後に直された、da より後の日の計画で、今の rec が空、記録の最後の to が今の数と同じマス。
     記録の最初の from を元の値とする。skip(j)＝この画面で入れたマスなど、ここでは扱わないマス */
  function logAutoCells(r, dates, da, log, skip) {
    var start = day0(dates[da]).getTime(), ix = {}, first = {}, last = {}, out = [];
    dates.forEach(function (d, i) { ix[isoDay(d)] = i; });
    (log || []).forEach(function (l) {
      if (l.kind !== '計画' || String(l.row) !== String(r.xlRow)) return;
      var j = ix[l.day]; if (j == null || j <= da || !(new Date(l.at).getTime() >= start)) return;
      if (!(j in first)) first[j] = l; last[j] = l;
    });
    Object.keys(first).forEach(function (js) {
      var j = +js;
      if (skip && skip(j)) return;
      if (r.rec && r.rec[j]) return;
      if (String(last[j].to == null ? '' : last[j].to) !== planText(r.plan[j], r.rec ? r.rec[j] : null)) return;
      var o = parsePlanCell(first[j].from); if (o === undefined) return;
      out.push({ j: j, ot: o ? o.total : null, orc: o ? o.rec : null });
    });
    return out;
  }
  /* 実績のマスの状態：'miss'＝基準日までで計画があるのに空、'short'＝計画より少ない */
  function actState(j, bi, p, a) {
    if (j > bi) return '';
    if (a == null) return p ? 'miss' : '';
    return p && a < p ? 'short' : '';
  }

  /* 当て込みから「管理表の行（Excel の計画の行番号）→ 日付(iso) → 担当の名前」を作る（マスにマウスを乗せたとき出す） */
  function staffByRow(ate) {
    var out = {};
    if (!ate) return out;
    var iso = ate.dates.map(isoDay);
    ate.people.forEach(function (p) {
      [p.t1, p.t2, p.t3 || []].forEach(function (arr) {
        arr.forEach(function (lb, j) {
          if (!lb || !lb.xlRow) return;
          var o = out[lb.xlRow] = out[lb.xlRow] || {};
          (o[iso[j]] = o[iso[j]] || []).push(p.name);
        });
      });
    });
    return out;
  }

  /* 現場ビュー：班ごと、縦に人、横に日付（start から稼働日を n 日）。マスに仕事と、その日の計画台数 */
  function fieldView(K, ate, han, start, n) {
    if (!ate) return { dates: [], people: [], tasks: [] };
    var byXl = {}; K.rows.forEach(function (r) { byXl[r.xlRow] = r; });
    var kIdx = {}; K.dates.forEach(function (d, j) { kIdx[isoDay(d)] = j; });
    var aIdx = {}; ate.dates.forEach(function (d, j) { aIdx[isoDay(d)] = j; });
    var dates = [], offs = [], d = day0(start), guard = 0;
    /* 休みの日でも、計画か実績が入っていれば出勤日として出す（土曜出勤など） */
    var offOf = function (x) { var ki = kIdx[isoDay(x)]; if (ki == null) return x.getDay() === 0 || x.getDay() === 6; return !!K.off[ki] && !K.rows.some(function (r) { return r.plan[ki] > 0 || r.act[ki] > 0; }); };
    if (n === 'week') {
      /* 1 週間：その日の週の月曜〜土曜（土曜が休みでも列は出す。休みの印を付ける） */
      d = addDays(d, -((d.getDay() + 6) % 7));
      for (var w = 0; w < 6; w++) { var x = addDays(d, w); dates.push(x); offs.push(offOf(x)); }
    } else {
      while (dates.length < n && guard++ < 120) {
        if (!offOf(d)) { dates.push(d); offs.push(false); }
        d = addDays(d, 1);
      }
    }
    var tasks = [];
    var cell = function (lb, dd) {
      if (!lb) return null;
      var r = lb.xlRow ? byXl[lb.xlRow] : null, ki = kIdx[isoDay(dd)];
      var qty = r && ki != null ? r.plan[ki] : null, act = r && ki != null ? r.act[ki] : null;
      if (tasks.indexOf(lb.text) < 0) tasks.push(lb.text);
      return { text: lb.text, qty: qty, act: act, xlRow: lb.xlRow, color: tasks.indexOf(lb.text) };
    };
    var people = ate.people.filter(function (p) { return !han || norm(p.han) === norm(han); }).map(function (p) {
      return {
        name: p.name, han: p.han,
        c1: dates.map(function (dd) { var j = aIdx[isoDay(dd)]; return j == null ? null : cell(p.t1[j], dd); }),
        c2: dates.map(function (dd) { var j = aIdx[isoDay(dd)]; return j == null ? null : cell(p.t2[j], dd); }),
        c3: dates.map(function (dd) { var j = aIdx[isoDay(dd)]; return j == null || !p.t3 ? null : cell(p.t3[j], dd); })
      };
    });
    return { dates: dates, off: offs, people: people, tasks: tasks };
  }
  function hans(K, ate) {
    var s = [];
    (ate ? ate.people : []).forEach(function (p) { if (p.han && s.indexOf(p.han) < 0) s.push(p.han); });
    K.rows.forEach(function (r) { if (r.han && s.indexOf(r.han) < 0) s.push(r.han); });
    return s.sort(function (a, b) { return hanRank(a) - hanRank(b); });
  }
  function clsRank(c) { var i = CLS_ORDER.indexOf(str(c)); return i < 0 ? CLS_ORDER.length : i; }

  /* ---------- HTML の保存ファイル（SharedMasters の gse_kanri.json） ---------- */
  function toJson(K, meta) {
    var iso = K.dates.map(isoDay);
    var pick = function (arr) { var o = {}; (arr || []).forEach(function (v, i) { if (v != null) o[iso[i]] = v; }); return o; };
    return {
      kind: 'gse_kanri', version: 1, savedAt: meta && meta.savedAt || null, savedBy: meta && meta.savedBy || null,
      from: iso[0], to: iso[iso.length - 1],
      off: iso.filter(function (x, i) { return K.off[i]; }), offOv: K.offOv || undefined, rowOrd: K.rowOrd || undefined, salesMap: K.salesMap || undefined, month: K.month || null, anken: K.anken || null,
      rows: K.rows.map(function (r) {
        return { xlRow: r.xlRow, co: r.co, model: r.model, han: r.han, proc: r.proc, cls: r.cls, state: r.state,
                 order: r.order, before: r.before, spec: r.spec, inout: r.inout, staff: r.staff, memo: r.memo || '', target: r.target || null,
                 plan: pick(r.plan), rec: pick(r.rec), act: pick(r.act), added: r.added || undefined, ankenNo: r.ankenNo || undefined };
      }),
      xlAt: meta && meta.xlAt || null, edited: meta && meta.edited || {}, ate: ateToJson(K.ate),
      log: meta && meta.log || []
    };
  }
  function fromJson(js) {
    if (!js || js.kind !== 'gse_kanri' || !js.from || !js.to) throw new Error('gse_kanri.json の形が違います');
    var dates = [], d = fromIso(js.from), e = fromIso(js.to);
    while (d.getTime() <= e.getTime()) { dates.push(d); d = addDays(d, 1); }
    var iso = dates.map(isoDay), offSet = {};
    (js.off || []).forEach(function (x) { offSet[x] = 1; });
    var arr = function (o) { return iso.map(function (k) { return o && o[k] != null ? +o[k] : null; }); };
    var rows = (js.rows || []).map(function (r) {
      return { xlRow: r.xlRow, co: r.co || '', model: r.model || '', han: r.han || '', proc: r.proc || '', cls: r.cls || '',
               state: r.state || '', order: r.order == null ? null : +r.order, before: r.before == null ? null : +r.before,
               spec: r.spec || '', inout: r.inout || '', staff: r.staff || '', memo: r.memo || '', target: r.target || null,
               plan: arr(r.plan), rec: arr(r.rec), act: arr(r.act), added: !!r.added, ankenNo: r.ankenNo || '' };
    });
    return { dates: dates, off: iso.map(function (k) { return !!offSet[k]; }), rows: rows, offOv: js.offOv || null, rowOrd: js.rowOrd || null, salesMap: js.salesMap || null, month: js.month || null, anken: js.anken || null, ate: ateFromJson(js.ate) };
  }
  /* ---------- Excel から同期（Excel と HTML を同時に使う間） ----------
     ・形（行・日付・受注数など）と数字は Excel に合わせる
     ・HTML で入れたマス（edited に記録）は、そのとき Excel にあった値から Excel が変わっていなければ HTML の値を残す。
       Excel 側でも同じマスが変わっていたら Excel を正とする（後から Excel で直した、とみなす）
     ・HTML で付けた挽回分（+2）は、計画の合計が Excel と同じなら残す
     edited のキー：cellKey(行, 日付, 'p'|'a') → { at, by, xl: その時の Excel の値（文字） } */
  function cellKey(r, iso, k) { return rowKey(r) + '|' + iso + '|' + k; }
  function cellText(r, j, k) {
    if (k === 'p') return planText(r.plan[j], r.rec ? r.rec[j] : null);
    return r.act[j] == null ? '' : String(r.act[j]);
  }
  function applyOffOv(dates, off, ov) {
    if (!ov) return off;
    return dates.map(function (d, j) { var k = isoDay(d); return k in ov ? !!ov[k] : !!off[j]; });
  }
  function syncFromExcel(xl, prev, edited) {
    edited = edited || {};
    var out = { dates: xl.dates, off: xl.off, month: xl.month, anken: xl.anken, rows: [], ate: null, kept: 0, recKept: 0, dropped: 0, edited: {} };
    /* HTML で決めた休み・出勤（offOv）は Excel から同期しても残し、Excel の休みの印より優先する */
    if (prev && prev.offOv) { out.offOv = prev.offOv; out.off = applyOffOv(xl.dates, xl.off, prev.offOv); }
    /* HTML で並べ替えた工程の順（rowOrd）も残す */
    if (prev && prev.rowOrd) out.rowOrd = prev.rowOrd;
    if (prev && prev.salesMap) out.salesMap = prev.salesMap;
    var pIdx = {}, pIso = {};
    if (prev) {
      prev.dates.forEach(function (d, j) { pIso[isoDay(d)] = j; });
      prev.rows.forEach(function (r) { pIdx[rowKey(r)] = r; });
    }
    var iso = xl.dates.map(isoDay);
    xl.rows.forEach(function (r) {
      var pr = pIdx[rowKey(r)];
      var n = Object.assign({}, r, { plan: r.plan.slice(), rec: r.rec.slice(), act: r.act.slice() });
      iso.forEach(function (k, j) {
        var pj = pIso[k];
        ['p', 'a'].forEach(function (t) {
          var ck = cellKey(r, k, t), e = edited[ck];
          if (!e) return;
          if (!pr || pj == null || cellText(r, j, t) !== e.xl) { out.dropped++; return; }   // Excel 側が変わった → Excel を正
          if (t === 'p') { n.plan[j] = pr.plan[pj]; n.rec[j] = pr.rec[pj]; } else n.act[j] = pr.act[pj];
          out.edited[ck] = e; out.kept++;
        });
        if (pr && pj != null && !edited[cellKey(r, k, 'p')] && !n.rec[j] && pr.rec[pj] && pr.plan[pj] === n.plan[j]) { n.rec[j] = pr.rec[pj]; out.recKept++; }
      });
      out.rows.push(n);
    });
    /* HTML で足した行（Excel にまだない工程）は残す */
    if (prev) {
      var have = {}; out.rows.forEach(function (r) { have[rowKey(r)] = 1; });
      var pIso2 = prev.dates.map(isoDay), xIdx = {}; iso.forEach(function (k, j) { xIdx[k] = j; });
      prev.rows.forEach(function (r) {
        if (!r.added || have[rowKey(r)]) return;
        var n = Object.assign({}, r, { plan: iso.map(function () { return null; }), rec: iso.map(function () { return null; }), act: iso.map(function () { return null; }) });
        pIso2.forEach(function (k, j) { var x = xIdx[k]; if (x == null) return; n.plan[x] = r.plan[j]; n.rec[x] = r.rec[j]; n.act[x] = r.act[j]; });
        out.rows.push(n);
      });
    }
    out.ate = syncAte(xl.ate, prev && prev.ate, edited, out.edited);
    return out;
  }
  /* HTML で入れたマスを edited に記録する（Excel と同じ値に戻したら記録を消す） */
  function markEdited(edited, xl, r, j, k, at, by, dateIso) {
    var xr = null;
    if (xl) for (var i = 0; i < xl.rows.length; i++) if (rowKey(xl.rows[i]) === rowKey(r)) { xr = xl.rows[i]; break; }
    var xj = -1;
    if (xr) for (var q = 0; q < xl.dates.length; q++) if (isoDay(xl.dates[q]) === dateIso) { xj = q; break; }
    var xv = xr && xj >= 0 ? cellText(xr, xj, k) : '';
    var key = cellKey(r, dateIso, k);
    if (cellText(r, j, k) === xv) delete edited[key];
    else if (!edited[key]) edited[key] = { at: at, by: by, xl: xv };
    else edited[key].at = at;
  }

  /* ---------- 当て込み（HTML で入れる） ----------
     マスのキー：名前|日付|1（1つ目の仕事）・2（2つ目）。値は「機種 工程（会社）#計画の行番号」（Excel の当て込みと同じ書き方） */
  function labelOf(r) { return r.model + ' ' + r.proc + '（' + r.co + '）#' + r.xlRow; }
  function ateKey(name, iso, slot) { return name + '|' + iso + '|' + slot; }
  function ateToJson(ate) {
    if (!ate) return null;
    var iso = ate.dates.map(isoDay), cells = {};
    ate.people.forEach(function (p) {
      [p.t1, p.t2, p.t3 || []].forEach(function (arr, k) {
        arr.forEach(function (lb, j) { if (lb) cells[ateKey(p.name, iso[j], k + 1)] = lb.text + (lb.xlRow ? '#' + lb.xlRow : ''); });
      });
    });
    return { from: iso[0], to: iso[iso.length - 1], people: ate.people.map(function (p) { return { name: p.name, han: p.han }; }), cells: cells };
  }
  function ateFromJson(a) {
    if (!a || !a.from) return null;
    var dates = [], d = fromIso(a.from), e = fromIso(a.to);
    while (d.getTime() <= e.getTime()) { dates.push(d); d = addDays(d, 1); }
    var iso = dates.map(isoDay), c = a.cells || {};
    return { dates: dates, people: (a.people || []).map(function (p) {
      return { name: p.name, han: p.han || '',
               t1: iso.map(function (k) { return parseLabel(c[ateKey(p.name, k, 1)]); }),
               t2: iso.map(function (k) { return parseLabel(c[ateKey(p.name, k, 2)]); }),
               t3: iso.map(function (k) { return parseLabel(c[ateKey(p.name, k, 3)]); }) };
    }) };
  }
  function ateText(lb) { return lb ? lb.text + (lb.xlRow ? '#' + lb.xlRow : '') : ''; }
  /* Excel の当て込みに合わせる。HTML で入れたマス（edited の 'ate|' の印）は、Excel 側のそのマスが変わっていなければ残す */
  function syncAte(xa, pa, edited, outEdited) {
    if (!xa) return pa || null;
    var px = {};
    if (pa) { var piso = pa.dates.map(isoDay); pa.people.forEach(function (p) { [p.t1, p.t2, p.t3 || []].forEach(function (arr, k) { arr.forEach(function (lb, j) { px[ateKey(p.name, piso[j], k + 1)] = ateText(lb); }); }); }); }
    var iso = xa.dates.map(isoDay);
    return { dates: xa.dates, people: xa.people.map(function (p) {
      /* 3 つ目の仕事は Excel にないので、HTML で入れた分をそのまま使う */
      var o = { name: p.name, han: p.han, t1: p.t1.slice(), t2: p.t2.slice(), t3: iso.map(function (k) { return parseLabel(px[ateKey(p.name, k, 3)] || ''); }) };
      [o.t1, o.t2].forEach(function (arr, k) {
        arr.forEach(function (lb, j) {
          var key = ateKey(p.name, iso[j], k + 1), e = edited && edited['ate|' + key];
          if (!e) return;
          if (ateText(lb) !== e.xl) return;                       // Excel 側で直された → Excel を正
          arr[j] = parseLabel(px[key] || ''); outEdited['ate|' + key] = e;
        });
      });
      return o;
    }) };
  }
  /* 当て込みの候補：終わっていない・外作でない工程。その人の班の工程を先に、ほかの班はあと（応援用） */
  function taskOptions(K, han) {
    var list = K.rows.filter(function (r) { return r.proc && !/終了/.test(r.state) && !isOutside(r); }).map(function (r) {
      return { label: labelOf(r), text: r.model + ' ' + r.proc + '（' + r.co + '）', xlRow: r.xlRow, han: r.han, own: norm(r.han) === norm(han) };
    });
    return list.sort(function (a, b) { return (b.own - a.own) || (hanRank(a.han) - hanRank(b.han)) || (a.xlRow - b.xlRow); });
  }

  /* 次の稼働日（休みの印 off を見る）。なければ null */
  function nextWorkIdx(K, j) { for (var x = j + 1; x < K.dates.length; x++) if (!K.off[x]) return x; return null; }
  /* その人の当て込みを、ある日から後ろへ稼働日 1 日ずつずらす（2 つ目の仕事も一緒）。
     ずらしたマスの一覧 [{slot, j, from, to}] を返す（当て込みの日付で数える） */
  function shiftPerson(ate, pi, fromJ, isOff) {
    var p = ate.people[pi], n = ate.dates.length, work = [];
    for (var j = fromJ; j < n; j++) if (!isOff(j)) work.push(j);
    var ch = [];
    if (!p.t3) p.t3 = p.t1.map(function () { return null; });
    [p.t1, p.t2, p.t3].forEach(function (arr, k) {
      var before = work.map(function (j) { return arr[j]; });
      for (var w = work.length - 1; w >= 1; w--) arr[work[w]] = before[w - 1];
      if (work.length) arr[work[0]] = null;
      work.forEach(function (j, w) { var b = before[w], a = arr[j]; if (ateText(a) !== ateText(b)) ch.push({ slot: k + 1, j: j, from: ateText(b), to: ateText(a) }); });
    });
    return ch;
  }

  /* ---------- 国民の祝日（会社の予定表には祝日が入っていないため、計算で出す） ---------- */
  function jpHolidays(y) {
    var set = {}, add = function (m, d) { set[isoDay(new Date(y, m - 1, d))] = 1; };
    var nthMon = function (m, n) { var d = new Date(y, m - 1, 1), first = (8 - d.getDay()) % 7 + 1; return first + (n - 1) * 7; };
    [[1, 1], [2, 11], [2, 23], [4, 29], [5, 3], [5, 4], [5, 5], [8, 11], [11, 3], [11, 23]].forEach(function (x) { add(x[0], x[1]); });
    add(1, nthMon(1, 2)); add(7, nthMon(7, 3)); add(9, nthMon(9, 3)); add(10, nthMon(10, 2));
    var k = y - 1980;
    add(3, Math.floor(20.8431 + 0.242194 * k - Math.floor(k / 4)));
    add(9, Math.floor(23.2488 + 0.242194 * k - Math.floor(k / 4)));
    var base = Object.keys(set).sort();
    base.forEach(function (iso) {                                    // 振替休日：日曜の祝日 → 次の祝日でない日
      var d = fromIso(iso); if (d.getDay() !== 0) return;
      do { d = addDays(d, 1); } while (set[isoDay(d)]);
      set[isoDay(d)] = 1;
    });
    base.forEach(function (iso) {                                    // 国民の休日：祝日にはさまれた平日
      var d = addDays(fromIso(iso), 2);
      if (set[isoDay(d)] && !set[isoDay(addDays(d, -1))] && addDays(d, -1).getDay() !== 0) set[isoDay(addDays(d, -1))] = 1;
    });
    return set;
  }
  /* 休みの日：土日・祝日・予定表の「休日」。予定表の「出社日・出勤日」は稼働日にする（土曜出勤） */
  function offDays(dates, calOff, calWork) {
    var hol = {};
    dates.forEach(function (d) { var y = d.getFullYear(); if (!hol[y]) hol[y] = jpHolidays(y); });
    return dates.map(function (d) {
      var iso = isoDay(d);
      if (calWork && calWork[iso]) return false;
      return d.getDay() === 0 || d.getDay() === 6 || !!hol[d.getFullYear()][iso] || !!(calOff && calOff[iso]);
    });
  }

  /* ---------- 中長期販売計画（Excel のタブ）から、月ごとの生産台数を読む ----------
     いちばん右の「▼○/○更新 工場回答」の表：「4月生産」の段の下に 会社名・機種・台数・備考。過ぎた月の分は実績（工場の回答）。
     返すもの：{ title, items: [{ ym: '202604', co, model, q, note }] } */
  function parseLongPlan(cells, fy) {
    var dec = function (a) { var m = /^([A-Z]+)(\d+)$/.exec(a); if (!m) return null; var c = 0; for (var i = 0; i < m[1].length; i++) c = c * 26 + m[1].charCodeAt(i) - 64; return { c: c - 1, r: +m[2] }; };
    var enc = function (c) { var s = ''; c++; while (c > 0) { var k = (c - 1) % 26; s = String.fromCharCode(65 + k) + s; c = Math.floor((c - 1) / 26); } return s; };
    var g = function (c, r) { var x = cells[enc(c) + r]; return x ? String(x.t == null ? '' : x.t).trim() : ''; };
    var best = null;
    Object.keys(cells).forEach(function (a) { if (!/更新/.test(cells[a].t)) return; var p = dec(a); if (p && (!best || p.c > best.c)) best = { c: p.c, r: p.r, t: String(cells[a].t).trim() }; });
    if (!best) return { title: '', items: [] };
    var out = [], ym = null, maxR = 0;
    Object.keys(cells).forEach(function (a) { var p = dec(a); if (p && p.r > maxR) maxR = p.r; });
    for (var r = best.r + 1; r <= maxR; r++) {
      var h = g(best.c, r).normalize('NFKC'), m = /^(\d{1,2})月生産/.exec(h);
      if (m) { var mm = +m[1]; ym = String(mm >= 4 ? fy : fy + 1) + ('0' + mm).slice(-2); continue; }
      if (/年度|以降/.test(h)) { ym = null; continue; }
      if (!ym) continue;
      var co = g(best.c + 1, r), model = g(best.c + 2, r), q = Number(String(g(best.c + 3, r)).replace(/,/g, ''));
      if (!co || !model || model === '合計' || !(q > 0)) continue;
      out.push({ ym: ym, co: co, model: model, q: q, note: g(best.c + 4, r) });
    }
    return { title: best.t, items: out };
  }
  var LONG_CO = { 'KAAS': '国際興業', '西鉄': '西鉄AIR', '日新電装': '日新電送' };
  var LONG_MODEL = { 'DLE': 'DLE2', 'HDLC-R': 'HDLCR' };
  /* 中長期と案件マスタをつなぐ印（会社名｜機種。メッキ・フルメッキの括弧は見ない） */
  function longKey(co, model) {
    var c = nfk(LONG_CO[String(co).trim()] || co);
    var m = String(model || '').normalize('NFKC').replace(/\((フル)?メッキ\)|（(フル)?メッキ）|(フル)?メッキ$/g, '').replace(/\s/g, '').toUpperCase();
    return c + '|' + (LONG_MODEL[m] || m);
  }
  /* ---------- 売上（SMILE の売上明細出力.csv）を案件ごとに：台数と金額 ----------
     「台」の行だけ。得意先社名・品目コード・年月度ごとに足しておき、案件（会社名・機種）にひも付けて出す。
     ひも付けは、会社名 → 得意先社名、機種 → 品目コード（下の表）。合わないときは案件ごとに直せる（salesMap） */
  var CO_ALIAS = { 'JAL': '日本航空', 'ANA': '全日本空輸', '西鉄AIR': '西鉄エアサービス', '日新電送': '日新電装', '下水道局': '下水道' };
  var MODEL_CODE = { 'DLE2': 'DLE', 'EEP': 'EE15', 'HDLCR': 'HDLC/R', 'HDLC-R': 'HDLC/R', 'BCC-W': 'BCCW', 'トレーラー': 'ID.TRAILER' };
  function nfk(s) { return String(s == null ? '' : s).normalize('NFKC').replace(/株式会社|\(株\)|㈱|\s/g, '').toUpperCase(); }
  function csvFields(l) {
    var o = [], cur = '', q = false;
    for (var i = 0; i < l.length; i++) { var ch = l[i]; if (ch === '"') { q = !q; continue; } if (ch === ',' && !q) { o.push(cur); cur = ''; continue; } cur += ch; }
    o.push(cur); return o;
  }
  function salesAggregate(text) {
    var lines = text.split(/\r?\n/), H = csvFields(lines[0]), ix = function (n) { return H.indexOf(n); };
    var iYm = ix('年月度'), iCo = ix('得意先社名名'), iCode = ix('品目ｺｰﾄﾞ'), iU = ix('数量単位'), iQ = ix('数量'), iA = ix('金額');
    if (iYm < 0 || iCo < 0 || iCode < 0 || iQ < 0 || iA < 0) throw new Error('売上明細の列が見つかりません');
    var agg = {}, from = null, to = null;
    for (var k = 1; k < lines.length; k++) {
      var l = lines[k]; if (!l || l.indexOf('"台"') < 0) continue;
      var f = csvFields(l); if (f[iU] !== '台') continue;
      var key = nfk(f[iCo]) + '|' + nfk(f[iCode]), ym = f[iYm], o = agg[key] || (agg[key] = { co: f[iCo], code: f[iCode], ym: {} });
      var c = o.ym[ym] || (o.ym[ym] = { q: 0, a: 0 }); c.q += +f[iQ] || 0; c.a += +f[iA] || 0;
      if (!from || ym < from) from = ym; if (!to || ym > to) to = ym;
    }
    return { agg: agg, from: from, to: to };
  }
  function salesRule(co, model, ov) {
    if (ov && (ov.cust || ov.code)) return { cust: ov.cust || '', code: ov.code || '' };
    var m = String(model || '').normalize('NFKC').replace(/\(.*\)|（.*）/g, '').replace(/(フル)?メッキ$/, '').trim();
    return { cust: CO_ALIAS[co] || co, code: MODEL_CODE[m] || MODEL_CODE[nfk(m)] || m };
  }
  /* 案件の売上：{ ym: { '202612': { q, a } }, cust, code, hits: [得意先社名…] } */
  function salesOf(S2, co, model, ov) {
    var rule = salesRule(co, model, ov), c = nfk(rule.cust), d = nfk(rule.code), out = { ym: {}, cust: rule.cust, code: rule.code, hits: [] };
    if (!S2 || !c || !d) return out;
    Object.keys(S2.agg).forEach(function (k) {
      var o = S2.agg[k], p = k.split('|');
      if (p[1] !== d || p[0].indexOf(c) < 0) return;
      if (out.hits.indexOf(o.co) < 0) out.hits.push(o.co);
      Object.keys(o.ym).forEach(function (ym) { var t = out.ym[ym] || (out.ym[ym] = { q: 0, a: 0 }); t.q += o.ym[ym].q; t.a += o.ym[ym].a; });
    });
    return out;
  }
  /* 会社の年間休日（CSV 版）：「calendar202704-202803.csv」のような「日付,休み(1/0),曜日」の表。
     SMILE の PDF がない年度（年間営業カレンダーから作ったもの）に使う。返すものは parseCalendarPdf と同じ形 */
  function parseCalendarCsv(text) {
    var off = {}, months = {};
    String(text || '').replace(/^\uFEFF/, '').split(/\r?\n/).forEach(function (l) {
      var f = l.split(','), s = String(f[0] || '').trim().replace(/\//g, '-'); if (!/^\d{4}-\d{1,2}-\d{1,2}$/.test(s)) return;
      var d = fromIso(s);
      var iso = isoDay(d); months[iso.slice(0, 7)] = true;
      if (/^(1|休|休み|○|〇)$/.test(String(f[1] || '').trim())) off[iso] = true;
    });
    return { off: off, months: Object.keys(months).sort() };
  }
  /* 会社の年間休日：SharedMasters の「calendar202604-202703.PDF」（SMILE のカレンダーマスターリスト）から読む。
     1 ページに 1 年分。月ごとの段に「1日 2日…」と「(水)(木)…」が並び、休みの日の下に「休」と出ている。
     PDF の中の文字と位置を取り出して、「休」がどの日の下にあるかで休みの日を決める。
     返すもの：{ off: { '2026-04-04': true, … }, months: ['2026-04', …] }（読めた月の休み。土日でも「休」がなければ出勤日） */
  async function parseCalendarPdf(u8) {
    var bin = ''; for (var i = 0; i < u8.length; i++) bin += String.fromCharCode(u8[i]);
    var inflate = async function (bytes) {
      var ds = new DecompressionStream('deflate'), w = ds.writable.getWriter();
      w.write(bytes).catch(function () {}); w.close().catch(function () {});
      var buf = new Uint8Array(await new Response(ds.readable).arrayBuffer()), s = '';
      for (var k = 0; k < buf.length; k++) s += String.fromCharCode(buf[k]);
      return s;
    };
    var streamOf = async function (dictRe) {
      var re = /(\d+) 0 obj\s*<<((?:(?!\d+ 0 obj)[\s\S])*?)>>\s*stream\r?\n/g, m, out = [];
      while ((m = re.exec(bin))) {
        var len = (m[2].match(/\/Length (\d+)/) || [])[1]; if (!len || !dictRe.test(m[2]) || !/FlateDecode/.test(m[2])) continue;
        out.push(await inflate(u8.slice(re.lastIndex, re.lastIndex + +len)));
      }
      return out;
    };
    /* 文字の対応表（ToUnicode）と、ページの中身（文字を置く命令） */
    var cmaps = (await streamOf(/^(?![\s\S]*Subtype)[\s\S]*$/)).filter(function (s) { return /beginbfchar|beginbfrange/.test(s); });
    var map = {};
    cmaps.forEach(function (cm) {
      (cm.match(/beginbfchar[\s\S]*?endbfchar/g) || []).forEach(function (b) { b.replace(/<([0-9A-Fa-f]+)>\s*<([0-9A-Fa-f]+)>/g, function (_, a, v) { map[a.toUpperCase()] = String.fromCharCode(parseInt(v, 16)); }); });
      (cm.match(/beginbfrange[\s\S]*?endbfrange/g) || []).forEach(function (b) { b.replace(/<([0-9A-Fa-f]+)>\s*<([0-9A-Fa-f]+)>\s*<([0-9A-Fa-f]+)>/g, function (_, a, e, v) { for (var k = parseInt(a, 16); k <= parseInt(e, 16); k++) map[('0000' + k.toString(16).toUpperCase()).slice(-a.length)] = String.fromCharCode(parseInt(v, 16) + k - parseInt(a, 16)); }); });
    });
    var dec = function (h) { var s = ''; for (var k = 0; k < h.length; k += 4) s += map[h.slice(k, k + 4).toUpperCase()] || ''; return s; };
    var pages = (await streamOf(/^(?![\s\S]*Subtype)[\s\S]*$/)).filter(function (s) { return /\bT[jJ]\b/.test(s) && /\bBT\b/.test(s); });
    var items = [];
    pages.forEach(function (c) {
      var re = /([\d.\-]+) ([\d.\-]+) Td|<([0-9A-Fa-f]+)>\s*Tj|\[([^\]]*)\]\s*TJ|[\d.\-]+ [\d.\-]+ [\d.\-]+ [\d.\-]+ ([\d.\-]+) ([\d.\-]+) Tm/g, m, x = 0, y = 0;
      while ((m = re.exec(c))) {
        if (m[5] != null) { x = +m[5]; y = +m[6]; }
        else if (m[1] != null) { x += +m[1]; y += +m[2]; }
        else { var s = m[3] ? dec(m[3]) : (m[4].match(/<([0-9A-Fa-f]+)>/g) || []).map(function (z) { return dec(z.slice(1, -1)); }).join(''); items.push([x, y, s]); }
      }
    });
    var z2h = function (s) { return String(s).replace(/[０-９]/g, function (ch) { return String.fromCharCode(ch.charCodeAt(0) - 0xFEE0); }); };
    /* 月の見出し：「2026」「年」「4」「月」が同じ高さに並ぶ */
    var months = [];
    items.forEach(function (it, n) {
      if (it[2] !== '年') return;
      /* 年の数字は同じ段か、少し上の段にある（4 月だけ上） */
      var yy = items.filter(function (o) { return /^\d{4}$/.test(z2h(o[2])) && Math.abs(o[0] - it[0]) < 45 && o[1] >= it[1] - 1 && o[1] - it[1] < 20; })
        .sort(function (a, b) { return (a[1] - it[1]) - (b[1] - it[1]); })[0];
      var mm = items.filter(function (o) { return /^\d{1,2}$/.test(z2h(o[2])) && Math.abs(o[1] - it[1]) < 1.5 && o[0] > it[0] && o[0] - it[0] < 25; })[0];
      if (yy && mm) months.push({ y: +z2h(yy[2]), m: +z2h(mm[2]), top: it[1] });
    });
    months.sort(function (a, b) { return b.top - a.top; });
    var off = {}, got = [];
    months.forEach(function (mo, i) {
      var below = i + 1 < months.length ? months[i + 1].top : -Infinity;
      /* その月の曜日の文字（日ごとに 1 つ）。一番上の曜日の段を使う */
      var wd = items.filter(function (o) { return /^[月火水木金土日]$/.test(o[2]) && o[1] < mo.top - 2 && o[1] > below; });
      if (!wd.length) return;
      var wy = Math.max.apply(null, wd.map(function (o) { return o[1]; }));
      wd = wd.filter(function (o) { return Math.abs(o[1] - wy) < 1.5; }).sort(function (a, b) { return a[0] - b[0]; });
      var dim = new Date(mo.y, mo.m, 0).getDate();
      if (wd.length !== dim) return;   // 日の数が合わない月は読まない
      if ('日月火水木金土'[new Date(mo.y, mo.m - 1, 1).getDay()] !== wd[0][2]) return;   // 1 日の曜日が合わないときも読まない
      got.push(mo.y + '-' + ('0' + mo.m).slice(-2));
      items.forEach(function (o) {
        if (!/休/.test(o[2]) || !(o[1] < wy) || !(o[1] > below)) return;
        var bi = 0; wd.forEach(function (w, k) { if (Math.abs(w[0] - o[0]) < Math.abs(wd[bi][0] - o[0])) bi = k; });
        if (Math.abs(wd[bi][0] - o[0]) > 12) return;
        off[isoDay(new Date(mo.y, mo.m - 1, bi + 1))] = true;
      });
    });
    return { off: off, months: got };
  }
  /* 表の日付を、その年度の次の年度末（3/31）まで延ばす（本番で年度をまたいで使うため） */
  function extendDates(K, until) {
    var last = K.dates[K.dates.length - 1], add = 0;
    while (last.getTime() < until.getTime()) { last = addDays(last, 1); K.dates.push(last); K.off.push(last.getDay() === 0 || last.getDay() === 6); add++; }
    if (!add) return 0;
    K.rows.forEach(function (r) { for (var i = 0; i < add; i++) { r.plan.push(null); r.rec.push(null); r.act.push(null); } });
    if (K.ate) {
      var al = K.ate.dates[K.ate.dates.length - 1];
      while (al.getTime() < until.getTime()) { al = addDays(al, 1); K.ate.dates.push(al); K.ate.people.forEach(function (p) { p.t1.push(null); p.t2.push(null); if (!p.t3) p.t3 = p.t1.map(function () { return null; }); else p.t3.push(null); }); }
    }
    return add;
  }
  /* ---------- 案件サマリ：案件ごとに、何月に何台作るか（完組）。年度で締める。希望納期に間に合うか
     月の数：今日の実績が入っていれば今日までは実績、そのあとは計画 */
  function ankenSummary(K, fy, today, hope) {
    /* 案件ごと。同じ会社・機種・仕様の案件が案件マスタに 2 つ以上あるとき（納期違いなど）は、
       管理表の完組の計画・実績を、納期の早い（同じなら案件マスタの上の）案件から受注数まで順に割り当てる */
    var t0 = day0(today).getTime(), keys = {}, korder = [];
    var z12 = function () { return [0,0,0,0,0,0,0,0,0,0,0,0]; };
    var bi = baseIndex(K.dates, today), ti = -1, n = K.dates.length;
    K.dates.forEach(function (d, j) { if (d.getTime() === t0) ti = j; });
    var getK = function (co, model, spec) {
      var key = targetKey(co, model, spec);
      if (!keys[key]) { keys[key] = { key: key, co: co, model: model, spec: spec, items: [], before: 0, P: new Array(n).fill(0), A: new Array(n).fill(0), V: new Array(n).fill(0), nRows: 0, nEnded: 0, rowTarget: null, rowOrder: null, link: {} }; korder.push(key); }
      return keys[key];
    };
    (K.anken || []).forEach(function (a, i) { getK(a.co, a.model, a.spec).items.push({ a: a, idx: i }); });
    K.rows.forEach(function (r) {
      if (!/完組/.test(r.han)) return;
      var k = getK(r.co, r.model, r.spec);
      k.nRows++; if (/終了/.test(String(r.state || ''))) k.nEnded++;
      if (!k.rowTarget && r.target && Object.keys(r.target).length) k.rowTarget = r.target;
      if (k.rowOrder == null) k.rowOrder = r.order;
      /* 案件番号が付いた行は、その案件にそのまま入れる。付いていない行は、あとで納期の早い案件から順に割り当てる */
      var tg = k;
      if (r.ankenNo) { tg = k.link[r.ankenNo] || (k.link[r.ankenNo] = { before: 0, P: new Array(n).fill(0), A: new Array(n).fill(0), V: new Array(n).fill(0), nRows: 0, nEnded: 0 }); tg.nRows++; if (/終了/.test(String(r.state || ''))) tg.nEnded++; }
      tg.before += r.before || 0;
      var edge = ti >= 0 && r.act[ti] != null ? ti : bi;
      for (var j = 0; j < n; j++) {
        var pv = r.plan[j] || 0, av = j <= edge ? (r.act[j] || 0) : 0;
        tg.P[j] += pv; tg.A[j] += av; tg.V[j] += j <= edge ? (r.act[j] || 0) : pv;
      }
    });
    var miOf = function (j) { var d = K.dates[j]; return (d.getFullYear() - fy) * 12 + d.getMonth() - 3; };
    /* 列を、受注数の枠に上から順に詰める（最後の案件は上限なし） */
    var alloc = function (caps, before, arr) {
      var m = caps.length, rem = caps.slice(), out = [], b = [];
      for (var i = 0; i < m; i++) { out.push(new Array(n).fill(0)); b.push(0); }
      var put = function (v, fn) { for (var i = 0; i < m && v > 1e-9; i++) { var room = i === m - 1 ? Infinity : rem[i]; var x = Math.min(room, v); if (x > 0) { fn(i, x); rem[i] -= x; v -= x; } } };
      put(before, function (i, x) { b[i] += x; });
      for (var j = 0; j < n; j++) if (arr[j]) put(arr[j], function (i, x) { out[i][j] += x; });
      return { b: b, out: out };
    };
    var res = [];
    korder.forEach(function (key) {
      var k = keys[key], items = k.items.slice();
      if (!items.length) items = [{ a: { co: k.co, model: k.model, spec: k.spec, order: k.rowOrder }, idx: 1e9 }];
      /* 案件マスタから来た案件は、その行の希望納期だけを使う（空なら空。同じ機種のほかの行の納期を借りない） */
      items.forEach(function (it) { it.hope = it.a.hope || ('hopeTxt' in it.a ? null : (hope ? hope({ co: it.a.co, model: it.a.model, spec: it.a.spec, no: it.a.no }) : null)); });
      /* 順番は案件 No（なければ案件マスタの上から）。案件マスタは受けた順に並んでいる前提（納期は書き方がまちまちなので使わない） */
      /* 前の受注（案件マスタにない、終わった受注）は先に作ったので先頭 */
      if (items.length > 1) items.sort(function (x, y) { var nx = +x.a.no || Infinity, ny = +y.a.no || Infinity; return ((x.a.prev ? 0 : 1) - (y.a.prev ? 0 : 1)) || (nx - ny) || (x.idx - y.idx); });
      var sumv = function (a) { var s = 0; for (var q = 0; q < a.length; q++) s += a[q]; return s; };
      var lk = items.map(function (it) { return it.a.no && k.link[it.a.no] || null; });
      /* 番号で直接つながった分を受注数から引いた残りを、番号なしの行の割り当ての枠にする */
      var caps = items.map(function (it, i) { var o = it.a.order != null ? +it.a.order : Infinity; return lk[i] ? Math.max(0, o - lk[i].before - sumv(lk[i].V)) : o; });
      var aP = alloc(caps, 0, k.P), aA = alloc(caps, k.before, k.A), aV = alloc(caps, k.before, k.V);
      var lkN = { r: 0, e: 0 }; Object.keys(k.link).forEach(function (no) { lkN.r += k.link[no].nRows; lkN.e += k.link[no].nEnded; });
      lk.forEach(function (L, i) { if (!L) return; for (var q = 0; q < n; q++) { aP.out[i][q] += L.P[q]; aA.out[i][q] += L.A[q]; aV.out[i][q] += L.V[q]; } aA.b[i] += L.before; aV.b[i] += L.before; });
      items.forEach(function (it, i) {
        var a = it.a, g = { co: a.co, model: a.model, spec: a.spec, no: a.no || '', prev: !!a.prev, mIdx: it.idx, mrow: a.mrow || null, status: a.status || '受注', hopeTxt: a.hopeTxt || '', order: a.order != null ? a.order : k.rowOrder, before: aA.b[i], prevFy: aV.b[i], months: z12(), nextFy: 0, total: 0, finish: null, hope: it.hope || null,
          mPlan: z12(), mAct: z12(), prevPlan: 0, nextPlan: 0, prevAct: aA.b[i], nextAct: 0, actTotal: aA.b[i],
          target: a.target && Object.keys(a.target).length ? a.target : (items.length === 1 ? k.rowTarget : null), nRows: lk[i] ? lk[i].nRows : k.nRows - lkN.r, nEnded: lk[i] ? lk[i].nEnded : k.nEnded - lkN.e, split: items.length > 1, linked: !!lk[i] };
        var cum = aV.b[i];
        for (var j = 0; j < n; j++) {
          var mi = miOf(j), pv = aP.out[i][j], av = aA.out[i][j], v = aV.out[i][j];
          if (pv) { if (mi < 0) g.prevPlan += pv; else if (mi >= 12) g.nextPlan += pv; else g.mPlan[mi] += pv; }
          if (av) { if (mi < 0) g.prevAct += av; else if (mi >= 12) g.nextAct += av; else g.mAct[mi] += av; g.actTotal += av; }
          if (v) { if (mi < 0) g.prevFy += v; else if (mi >= 12) g.nextFy += v; else g.months[mi] += v; g.total += v; cum += v; }
          if (g.order != null && !g.finish && cum >= g.order - 1e-9 && g.order > 0) g.finish = K.dates[j];
        }
        g.total += aV.b[i];
        g.diff = g.order == null ? null : g.total - g.order;
        g.sPlan = z12(); for (var q = 0; q < 12; q++) { var yy = fy + (q >= 9 ? 1 : 0), mm = ((3 + q) % 12) + 1; g.sPlan[q] = g.target ? (g.target[ymKey(yy, mm)] || 0) : 0; }
        /* 同じ機種の案件が複数のとき、実績が 1 台も割り当たらない案件（次の受注など）は終了扱いにしない */
        g.ended = !!a.ended || (g.nRows > 0 && g.nEnded === g.nRows && (!g.split || g.linked || g.actTotal > 0));
        if (g.hope && g.finish) g.late = Math.round((g.finish - g.hope) / 864e5);
        res.push(g);
      });
    });
    return res;
  }

  /* ---------- 月次サマリ（Excel の月次サマリと同じ考え：完組の行＝完成台数） ---------- */
  function monthSummary(K, month, bi) {
    var nm = month.m === 12 ? { y: month.y + 1, m: 1 } : { y: month.y, m: month.m + 1 };
    var fy = month.m >= 4 ? month.y : month.y - 1, groups = {}, order = [];
    var mk = function (co, model, spec, ord, tgt) { return { co: co, model: model, spec: spec, order: ord, target: tgt || {}, plan: 0, act: 0, nplan: 0, done: 0, months: [0,0,0,0,0,0,0,0,0,0,0,0] }; };
    /* 並びは案件マスタの順（Excel の月次サマリと同じ）。管理表にまだ行がない案件も出す */
    (K.anken || []).forEach(function (a) { var key = targetKey(a.co, a.model, a.spec); if (!groups[key]) { groups[key] = mk(a.co, a.model, a.spec, a.order, null); order.push(key); } });
    K.rows.forEach(function (r) {
      if (!/完組/.test(r.han)) return;                         // 終了した行も数える（Excel の式と同じ）
      var key = targetKey(r.co, r.model, r.spec);
      var g = groups[key];
      if (!g) { g = groups[key] = mk(r.co, r.model, r.spec, r.order, r.target); order.push(key); }
      if (r.target && Object.keys(r.target).length) g.target = r.target;
      if (g.order == null) g.order = r.order;
      g.done += r.before || 0;
      var c = rowCalc(r, K.dates, bi, month);
      g.plan += c.mLand; g.act += c.mAct;
      K.dates.forEach(function (d, j) {
        var p = r.plan[j] || 0, a = r.act[j] || 0;
        if (d.getFullYear() === nm.y && d.getMonth() + 1 === nm.m) g.nplan += p;
        g.done += a;
        var mi = (d.getFullYear() - fy) * 12 + d.getMonth() - 3;
        if (mi >= 0 && mi < 12) g.months[mi] += p;
      });
    });
    return order.map(function (k) {
      var g = groups[k];
      g.diff = g.act - g.plan;
      g.tgt = g.target[ymKey(month.y, month.m)] || null;
      g.ntgt = g.target[ymKey(nm.y, nm.m)] || null;
      g.rest = g.order == null ? null : g.order - g.done;
      return g;
    });
  }

  /* ---------- 見本データ（架空。会社名・人の名前はすべて作りもの） ---------- */
  function sample(today) {
    var t = day0(today), start = addDays(t, -40), dates = [], off = [];
    for (var i = 0; i < 120; i++) { var d = addDays(start, i); dates.push(d); off.push(d.getDay() === 0 || d.getDay() === 6); }
    var defs = [
      ['見本航空', 'TR-100', 'A班', '刻み', 'フレーム', '', 40, 4, ''],
      ['見本航空', 'TR-100', 'A班', '溶接', 'フレーム', '', 40, 4, ''],
      ['見本航空', 'TR-100', 'B班', '総組', '総組', '', 40, 0, ''],
      ['見本航空', 'TR-100', 'B班', 'タイヤ組', 'タイヤ組', '', 40, 0, '外作'],
      ['架空エアサービス', 'DL-20', 'A班', '刻み', 'フレーム', '', 24, 0, ''],
      ['架空エアサービス', 'DL-20', 'B班', '完組', '完組', '', 24, 0, ''],
      ['テスト空港', 'BC-5', 'C班', 'サブ組', 'サブ組', '終了', 10, 10, '']
    ];
    var rows = defs.map(function (f, k) {
      var plan = [], rec = [], act = [];
      dates.forEach(function (d, j) {
        var p = !off[j] && (j + k) % 3 !== 0 && f[5] !== '終了' ? 2 : null;
        plan.push(p); rec.push(null);
        act.push(d.getTime() < t.getTime() && p ? (j % 5 === k % 5 ? 1 : 2) : null);
      });
      return { xlRow: 6 + k * 2, co: f[0], model: f[1], han: f[2], proc: f[3], cls: f[4], state: f[5], order: f[6], before: f[7],
               spec: '', inout: f[8], staff: f[8] === '外作' ? '外作' : '担当(2名)：見本 太郎、見本 花子', plan: plan, rec: rec, act: act };
    });
    var names = ['見本 太郎', '見本 花子', '架空 一郎', '架空 次郎', '試作 三郎', '試作 四郎'];
    var hanOf = ['A班', 'A班', 'B班', 'B班', 'C班', 'C班'];
    var people = names.map(function (n, i) {
      var mine = rows.filter(function (r) { return r.han === hanOf[i] && !isOutside(r); });
      var t1 = [], t2 = [];
      dates.forEach(function (d, j) {
        var r = mine.length ? mine[(i + Math.floor(j / 3)) % mine.length] : null;
        t1.push(r && !off[j] ? { text: r.model + ' ' + r.proc + '（' + r.co + '）', xlRow: r.xlRow } : null);
        var r2 = mine.length > 1 && j % 4 === 0 ? mine[(i + 1) % mine.length] : null;
        t2.push(r2 && !off[j] ? { text: r2.model + ' ' + r2.proc + '（' + r2.co + '）', xlRow: r2.xlRow } : null);
      });
      return { name: n, han: hanOf[i], t1: t1, t2: t2, t3: t1.map(function () { return null; }) };
    });
    return { dates: dates, off: off, rows: rows, ate: { dates: dates, people: people } };
  }

  return { KANRI_SHEET: KANRI_SHEET, ATE_SHEET: ATE_SHEET, COL: COL, CLS_ORDER: CLS_ORDER, HAN_ORDER: HAN_ORDER, hanRank: hanRank, sortByHan: sortByHan, sortByModel: sortByModel, modelKey: modelKey, parseCalendarPdf: parseCalendarPdf, parseCalendarCsv: parseCalendarCsv, salesAggregate: salesAggregate, parseLongPlan: parseLongPlan, longKey: longKey, salesOf: salesOf, salesRule: salesRule, cumActs: cumActs,
           norm: norm, num: num, day0: day0, addDays: addDays, xlDate: xlDate, isoDay: isoDay, fromIso: fromIso, fromSheetJS: fromSheetJS,
           parsePlanCell: parsePlanCell, planText: planText, parseActCell: parseActCell, rowKey: rowKey, isOutside: isOutside,
           parseKanri: parseKanri, parseAte: parseAte, parseTargets: parseTargets, targetKey: targetKey, parseLabel: parseLabel, parseWorkbook: parseWorkbook,
           baseIndex: baseIndex, rowCalc: rowCalc, delayStatus: delayStatus, autoRec: autoRec, autoRecRow: autoRecRow, logAutoCells: logAutoCells, reAutoRow: reAutoRow, actState: actState, staffByRow: staffByRow, fieldView: fieldView, hans: hans, clsRank: clsRank,
           toJson: toJson, fromJson: fromJson, labelOf: labelOf, ateKey: ateKey, ateText: ateText, ateToJson: ateToJson, ateFromJson: ateFromJson, syncAte: syncAte, taskOptions: taskOptions, extendDates: extendDates, ankenSummary: ankenSummary, jpHolidays: jpHolidays, offDays: offDays, nextWorkIdx: nextWorkIdx, shiftPerson: shiftPerson, monthSummary: monthSummary, cellKey: cellKey, cellText: cellText, syncFromExcel: syncFromExcel, applyOffOv: applyOffOv, markEdited: markEdited, sample: sample };
});
