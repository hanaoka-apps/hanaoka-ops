/* ============================================================
   納期回答（試作）の計算部分（nouki_kaitou_core.js）
   ------------------------------------------------------------
   画面（nouki_kaitou.html）から使う。テストは tests/test_nouki_kaitou_core.cjs。
   ★計算の決まりは NOUKI_KAITOU_LOGIC.md にまとめてある。ここを変えたら、同じ PR でそのファイルも直す（2026/12/11 花岡専務）

   ★数字の出どころ★
     フレーム         ：Teams の Excel「販売計画_管理表」の「引き当て」「注残・出荷明細」タブ
                        （工場が入れた計画・実績と、12/1 などの起点在庫から Excel が計算した見込み在庫）
     ハンドル・キャスター：FUJIN の納期確認のデータ（plan_ledger.json。SMILE の計画・手配・在庫から毎日作る）
     型式 → 部品と取数 ：FUJIN の納期確認のデータ（型式ごとの部品）と、Excel の注残（型式・フレーム・取数）

   ★「あと何台分」★
     部品ごとに「今日から先で、見込み在庫がいちばん少なくなるところ」÷ 取数（切り捨て）。
     型式としては、部品の中でいちばん少ないもの（ボトルネック）。

   ★「この台数がそろう日」★
     部品ごとに「その日から先、ずっと必要な数が残る」最初の日。
     型式としては、部品の中でいちばん遅い日。組立の日数（FUJIN の型式の LT・営業日）を足して出荷の目安にする。
   ============================================================ */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory();
  else root.NoukiCore = factory();
})(typeof self !== 'undefined' ? self : this, function () {
  'use strict';

  var FRAME_SHEET = '引き当て';
  var ORDER_SHEET = '注残・出荷明細';
  /* フレームの品目コード → Excel のフレーム名（Excel の「引き当て」の A 列の名前） */
  var FRAME_CODES = {
    '21061401000': 'DA', '21081901000': 'DG8', '21082001000': 'DG6', '21091801000': 'DH',
    '21062001000': 'DL', '21124001000': 'SA', '21125001000': 'SL',
    /* トレーも構成マスタの品目で数える（DMBT2 は 1 枚、DMBT3 は 2 枚、と構成マスタの取数に入っている） */
    '21062002000': 'DMトレー', '21114502000': 'SMトレー',
    /* 第三工場：リフト・レベラーは完成品（型式）そのものを数える */
    UDL15: 'UDL15', UDL25: 'UDL25', UDA35W: 'UDA35W', UDA50: 'UDA50', UDA80: 'UDA80', UDS50W: 'UDS50W', UDLV15: 'UDLV15', UDLV25: 'UDLV25', UDLV50: 'UDLV50',
    /* 2026/12/11 追加：ステンレスリフト（SMILE の型式は SUS15・SUS25・SUS50）・パレットレベラー・レベルカート。
       PAL-360L（ライト）は PAL-360 と同じフレームを使うので PAL-360 として数える（輸入品発注計画と同じ）。LVC-75 は前の型式コード */
    SUS15: 'SUS15', SUS25: 'SUS25', SUS50: 'SUS50', 'PAL-360': 'PAL-360', 'PAL-360L': 'PAL-360', LVC75: 'LVC75', 'LVC-75': 'LVC75'
  };
  /* 納期回答で、どの部品（フレーム・キャスター・ハンドル）も残しておく予備の数。引き当て表の数字は実数のまま */
  var BUFFER = 10, BUFFER_ALL = BUFFER;
  /* AB・GB・AST の付く型式：準備・組立に2週間かかる（2026/12/3 花岡専務）。
     ・引き当て：フレームは出荷日の2週間前から使う ・納期回答：部品がそろっても出荷まで10営業日（2週間） */
  var PREP_DAYS = 14, PREP_BIZ = 10;
  function isPrep(code) { var b = String(code || '').trim().split('/')[0].replace(/v27$/i, ''); return /(AB|GB|AST)$/.test(b); }
  function prepDate(d, days) { return new Date(d.getFullYear(), d.getMonth(), d.getDate() - (days == null ? PREP_DAYS : days)); }
  /* 台車の特注（型式の末尾が /T）は、フレームを出荷の1週間前から使う（2026/12/4 花岡専務）。AB・GB・AST は2週間のまま（/T でも2週間） */
  var TOKU_DAYS = 7;
  function isToku(code) { return /\/T$/i.test(String(code || '').trim()); }
  function useDays(code, frame) {
    if (isPrep(code)) return PREP_DAYS;
    if (isToku(code) && !(frame && LIFT_MODELS[frame])) return TOKU_DAYS;   // リフト・レベラーは除く
    return 0;
  }
  var LIFT_BUFFER = 0;     // リフト・レベラーの完組の予備（未決のため 0）
  var KLAB = { frame: 'フレーム', handle: 'ハンドル', caster: 'キャスター', product: '完成品', part: '部品' };

  /* ---------- 小さな道具 ---------- */
  function norm(s) {
    return String(s == null ? '' : s).normalize('NFKC').toUpperCase().replace(/[\s　]/g, '');
  }
  function num(v) {
    if (v == null || v === '') return null;
    var n = typeof v === 'number' ? v : Number(String(v).replace(/,/g, ''));
    return isFinite(n) ? n : null;
  }
  function day0(d) { return new Date(d.getFullYear(), d.getMonth(), d.getDate()); }
  /* Excel の日付の数字（シリアル値）→ 日付。文字の日付（2026/12/1）も受ける */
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
  function fromIso(s) { var p = String(s).split('-'); return new Date(+p[0], +p[1] - 1, +p[2]); }
  function addBizDays(d, n) {
    var k = new Date(d), left = Math.ceil(n || 0);
    while (left > 0) { k.setDate(k.getDate() + 1); var w = k.getDay(); if (w !== 0 && w !== 6) left--; }
    return k;
  }

  /* ============================================================
     Excel（販売計画_管理表）を読む
     ws(name) は、シート名を渡すと「cell(行, 列) → 値」を返す関数を返すもの（0 始まり）。
     画面では SheetJS のブックから作る（下の fromSheetJS）。テストでは配列から作る。
     ============================================================ */
  function fromSheetJS(XLSX, wb) {
    return function (name) {
      var ws = wb.Sheets[name];
      if (!ws) return null;
      return function (r, c) { var x = ws[XLSX.utils.encode_cell({ r: r, c: c })]; return x ? x.v : null; };
    };
  }

  function parseWorkbook(sheet) {
    var H = sheet(FRAME_SHEET);
    if (!H) throw new Error('Excel に「' + FRAME_SHEET + '」のタブがありません');
    /* 3行目（r=2）の G 列（c=6）から右へ日付。日付でなくなったところが「4月以降」などの最後の列 */
    var dates = [], c = 6;
    while (c < 400) { var d = xlDate(H(2, c)); if (!d) break; dates.push(d); c++; }
    if (!dates.length) throw new Error('「' + FRAME_SHEET + '」の3行目に日付がありません');
    var afterCol = 6 + dates.length;
    var afterLabel = String(H(2, afterCol) || '').trim();
    var frames = {}, order = [];
    for (var r = 3; r < 300; r++) {
      var b = String(H(r, 1) || '');
      if (b.indexOf('完成') < 0 || b.indexOf('+') !== 0 && b.indexOf('＋') !== 0) continue;
      var name = String(H(r, 0) || '').trim();
      if (!name || frames[name]) continue;
      var row = function (rr) { var a = []; for (var j = 0; j < dates.length; j++) a.push(num(H(rr, 6 + j))); return a; };
      frames[name] = {
        name: name,
        start: xlDate(H(r, 2)),              // 起点日（C 列）
        stock0: num(H(r, 3)),                // 起点在庫（D 列。空なら未入力）
        make: row(r), used: row(r + 1), order: row(r + 2), stock: row(r + 3), atp: row(r + 4),
        after: afterLabel ? { label: afterLabel, order: num(H(r + 2, afterCol)), stock: num(H(r + 3, afterCol)), atp: num(H(r + 4, afterCol)) } : null
      };
      order.push(name);
    }
    if (!order.length) throw new Error('「' + FRAME_SHEET + '」にフレームのまとまりが見つかりません');
    var note = String(H(1, 3) || '').trim();
    var orders = [], ships = [], O = sheet(ORDER_SHEET), shipFrom = -1;
    if (O) {
      for (var i = 4; i < 3000; i++) {
        var fr = String(O(i, 0) || '').trim();
        if (!fr) { if (!String(O(i + 1, 0) || '').trim() && !String(O(i + 2, 0) || '').trim()) break; continue; }
        if (fr.charAt(0) === '■' || fr === 'フレーム') { shipFrom = i; break; }   // 下の「出荷実績」のまとまりは注残ではない
        orders.push({
          frame: fr, ship: xlDate(O(i, 1)), model: String(O(i, 2) || '').trim(), cust: String(O(i, 3) || '').trim(),
          no: String(O(i, 4) == null ? '' : O(i, 4)).trim(), qty: num(O(i, 5)) || 0, per: num(O(i, 6)) || 1,
          need: num(O(i, 7)), note: String(O(i, 8) || '').trim()
        });
      }
    }
    if (O) {
      /* 出荷実績は、注残の右側（今の Excel は K 列から）に並んでいる。無ければ注残の下を探す */
      var side = null;
      for (var hr2 = 2; hr2 < 6 && !side; hr2++) for (var cc = 2; cc < 40; cc++) if (String(O(hr2, cc) || '').trim() === 'フレーム') { side = { r: hr2, c: cc }; break; }
      if (side) ships = parseShips(O, side.r, side.c);
      else if (shipFrom >= 0) {
        for (var h3 = shipFrom; h3 < shipFrom + 6; h3++) if (String(O(h3, 0) || '').trim() === 'フレーム') { ships = parseShips(O, h3, 0); break; }
      }
    }
    /* 型式 → フレーム・取数（注残に出てきた組み合わせ） */
    var models = {};
    orders.forEach(function (o) {
    if (!o.model) return;
    var k = norm(o.model), m = models[k];
    if (!m) m = models[k] = { model: o.model, frame: o.frame, per: o.per, frames: [] };
    /* 同じ型式が複数のフレームを使う（例：DMBT2DX は DX のフレームと DMトレー）。フレームごとに取数を覚える */
    if (!m.frames.some(function (x) { return x.frame === o.frame; })) m.frames.push({ frame: o.frame, per: o.per });
  });
    var kanri = null, hol = null;
    try { kanri = parseKanri(sheet); } catch (e) { kanri = { error: e.message }; }
    try { hol = parseHolidays(sheet); } catch (e) { hol = null; }
    return { dates: dates, frames: frames, frameOrder: order, orders: orders, ships: ships, models: models, note: note, kanri: kanri, hol: hol };
  }
  /* 「注残・出荷明細」タブの出荷実績（売上）のまとまり。hr＝見出しの行、c0＝「フレーム」の列。見出しの名前で列を探す */
  function parseShips(O, hr, c0) {
    var hd = []; for (var c = c0; c < c0 + 14; c++) hd.push(String(O(hr, c) || '').trim());
    var col = function (re) { for (var k = 1; k < hd.length; k++) if (re.test(hd[k])) return c0 + k; return -1; };
    var cD = col(/日/), cM = col(/型式/), cC = col(/客|得意/), cN = col(/No|№|ＮＯ|伝票|番号/i), cQ = col(/台数|数量/), cP = col(/取数/),
        cF = col(/フレーム.*(枚|数)|枚数/), cR = col(/備考/);
    var out = [], blank = 0;
    for (var r = hr + 1; r < hr + 3000; r++) {
      var fr = String(O(r, c0) || '').trim();
      if (!fr) { if (++blank > 2) break; continue; }
      blank = 0;
      if (fr.charAt(0) === '■') break;
      var g = function (k) { return k >= 0 ? O(r, k) : null; };
      out.push({ frame: fr, ship: xlDate(g(cD)), model: String(g(cM) || '').trim(), cust: String(g(cC) || '').trim(),
                 no: String(g(cN) == null ? '' : g(cN)).trim(), qty: num(g(cQ)) || 0, per: num(g(cP)) || 1, need: num(g(cF)),
                 note: String(g(cR) || '').trim() });
    }
    return out;
  }

  /* ============================================================
     「管理表」タブ（工場が入れる工程ごとの計画・実績）を読む
     ・3行目に日付（今は M 列から。列を足しても見つかるように、続いている日付を探す）
     ・見出しの行（A 列「品目」・B 列「工程」）の下に、工程ごとに 2 行（上＝計画、下＝実績）
     ・品目が空の行（空き枠）は読まない
     ============================================================ */
  var KANRI_SHEET = '管理表', HOL_SHEET = '休日';
  function parseKanri(sheet) {
    var K = sheet(KANRI_SHEET);
    if (!K) return null;
    var c0 = -1;
    for (var c = 3; c < 60 && c0 < 0; c++) {
      var a = xlDate(K(2, c)), b = xlDate(K(2, c + 1));
      if (a && b && b - a === 864e5) c0 = c;
    }
    if (c0 < 0) throw new Error('「' + KANRI_SHEET + '」の3行目に日付が見つかりません');
    var dates = [];
    for (var j = c0; j < c0 + 400; j++) { var d = xlDate(K(2, j)); if (!d) break; dates.push(d); }
    var hr = -1;
    for (var r = 0; r < 30 && hr < 0; r++) {
      if (String(K(r, 0) || '').indexOf('品') >= 0 && String(K(r, 1) || '').indexOf('工程') >= 0) hr = r;
    }
    if (hr < 0) throw new Error('「' + KANRI_SHEET + '」の見出し（品目・工程）が見つかりません');
    var vals = function (rr) { var v = []; for (var k = 0; k < dates.length; k++) v.push(num(K(rr, c0 + k))); return v; };
    var rows = [], items = [];
    for (r = hr + 1; r < hr + 600; r++) {
      var kind = String(K(r, 2) || '').trim();
      if (kind !== '計画') { if (!kind && !String(K(r, 1) || '').trim() && !String(K(r + 1, 2) || '').trim()) break; continue; }
      var item = String(K(r, 0) || '').trim(), proc = String(K(r, 1) || '').trim();
      if (!item || !proc) continue;                      // 空き枠
      if (String(K(r + 1, 2) || '').trim() !== '実績') continue;
      rows.push({ item: item, proc: proc, note: String(K(r, 3) || '').trim(), plan: vals(r), act: vals(r + 1), row: r + 1 });
      if (items.indexOf(item) < 0) items.push(item);
    }
    return { dates: dates, rows: rows, items: items };
  }
  /* 「休日」タブ：A 列 日付、C 列 区分（休業／出勤）。休業の日を返す（'2026-12-28': true） */
  function parseHolidays(sheet) {
    var H = sheet(HOL_SHEET);
    if (!H) return null;
    var off = {}, n = 0;
    for (var r = 1; r < 800; r++) {
      var d = xlDate(H(r, 0));
      if (!d) { if (++n > 3) break; continue; }
      n = 0;
      if (String(H(r, 2) || '').indexOf('休') >= 0) off[isoDay(d)] = true;
    }
    return off;
  }
  /* 会社の共通予定表（Outlook）の予定 → 休みの日の辞書（parseHolidays と同じ形）。
     件名に「休日」「祝」＝休み、「土曜出社」＝その土曜は出勤。それ以外の土日は休み（支払予定の画面と同じ読み方） */
  function holidaysFromEvents(events, from, to) {
    var hol = {}, sat = {}, off = {};
    (events || []).forEach(function (e) {
      var subj = String(e.subject || ''), a = fromIso(String(e.start || '').slice(0, 10)), b = fromIso(String(e.end || '').slice(0, 10));
      if (!a) return;
      if (!e.allDay || !b || b.getTime() <= a.getTime()) b = new Date(a.getFullYear(), a.getMonth(), a.getDate() + 1);
      for (var d = a, g = 0; d.getTime() < b.getTime() && g < 40; d = new Date(d.getFullYear(), d.getMonth(), d.getDate() + 1), g++) {
        if (/土曜出社/.test(subj)) sat[isoDay(d)] = true; else if (/休日|祝/.test(subj)) hol[isoDay(d)] = true;
      }
    });
    for (var x = day0(from); x.getTime() <= day0(to).getTime(); x = new Date(x.getFullYear(), x.getMonth(), x.getDate() + 1)) {
      var k = isoDay(x), w = x.getDay();
      if (hol[k] || ((w === 0 || w === 6) && !sat[k])) off[k] = true;
    }
    off.__src = 'calendar';
    return off;
  }
  function isOff(hol, d) {
    if (hol && Object.keys(hol).length) return !!hol[isoDay(d)];
    var w = d.getDay(); return w === 0 || w === 6;
  }
  /* 品目のまとまり（DG8・DG6 は DG、トレーはそのまま） */
  /* 品目のまとまり（絞り込みの札・表の区切り線）。DL と DMトレー、SL と SMトレーは、DG8・DG6 と同じく1つのまとまり（共通の工程の行も入る） */
  var GROUP_OF = { DX: 'DX・DMトレー', DL: 'DX・DMトレー', 'DMトレー': 'DX・DMトレー', 'DX・DMトレー': 'DX・DMトレー',
                   SL: 'SL・SMトレー', 'SMトレー': 'SL・SMトレー', 'SL・SMトレー': 'SL・SMトレー' };
  function itemGroup(item) { return GROUP_OF[item] || (LIFT_MODELS[item] ? String(item) : String(item).replace(/\d+$/, '')); }
  /* フレーム名（引き当て）が品目のまとまりに入るか。DL は管理表では DX */
  function frameInGroup(frame, group) {
    var g = itemGroup(frame);
    if (GROUP_OF[frame]) return g === group;
    return g === group || (g === 'DL' && group === 'DX') || (g === 'SM' && group === 'SL');
  }

  /* ---------- 管理表の数字（工程 1 つ分） ----------
     着地     ＝ 今月の、昨日までの実績 ＋ 今日からの「実績（入っていれば）か計画」
     翌月計画 ＝ 来月 1 日〜末日の計画の合計
     遅延     ＝ 昨日までの（実績 − 計画）の合計。マイナスが遅れ、プラスが先行
     月別     ＝ 月ごとの計画と実績の合計 */
  /* 工程 1 行の計算。rec＝計画のうち「挽回分」（計画のマスに 94+61 のように入れた ＋ の後ろ。−も可）。
     遅延は挽回分を除いた計画（元の計画）と実績で数える → 挽回分を作り終わると 0 に戻る。着地・引き当ては挽回分も含めた計画で数える */
  function kanriCalc(dates, plan, act, today, hol, rec) {
    var t = day0(today).getTime(), y = today.getFullYear(), m = today.getMonth();
    var ny = m === 11 ? y + 1 : y, nm = (m + 1) % 12;
    var land = 0, next = 0, delay = 0, recPlan = 0, months = {}, order = [], withToday = false;
    for (var i = 0; i < dates.length; i++) {
      var d = dates[i], p = plan[i] || 0, a = act[i], dt = d.getTime(), rc = (rec && rec[i]) || 0;
      var key = d.getFullYear() + '-' + (d.getMonth() + 1);
      if (!months[key]) { months[key] = { y: d.getFullYear(), m: d.getMonth() + 1, plan: 0, act: 0 }; order.push(key); }
      months[key].plan += p; months[key].act += a || 0;
      if (d.getFullYear() === y && d.getMonth() === m) land += dt < t ? (a || 0) : p;   // 着地＝昨日までの実績＋今日からの計画（GSE と同じ。今日の実績を入れても着地は変わらない）
      if (d.getFullYear() === ny && d.getMonth() === nm) next += p;
      /* 遅延＝昨日までの実績−計画。今日の実績を入れたら、今日の分も入れる（入れた時点で今日の遅れが分かる。12/2 花岡専務） */
      if (dt < t || (dt === t && a != null)) { delay += (a || 0) - (p - rc); if (dt === t) withToday = true; }
      else recPlan += rc;
    }
    return { land: land, next: next, delay: delay, recPlan: recPlan, withToday: withToday, months: order.map(function (k) { return months[k]; }) };
  }
  /* 計画のマスの文字 → { total, rec }。「94」「94+61」「+61」「42-42」。空は null。読めない文字は undefined */
  function parsePlanCell(raw) {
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
  /* 工場の計画・実績を HTML で入れたときの保存形式（SharedMasters の frame_kanri.json）。日付は yyyy-mm-dd の辞書で持つ */
  function kanriToJson(kanri, meta) {
    var iso = kanri.dates.map(isoDay);
    var pick = function (arr) { var o = {}; (arr || []).forEach(function (v, i) { if (v != null) o[iso[i]] = v; }); return o; };
    return {
      kind: 'frame_kanri', version: 1, procVer: 2, savedAt: meta && meta.savedAt || null, savedBy: meta && meta.savedBy || null,
      from: iso[0], to: iso[iso.length - 1],
      rows: kanri.rows.map(function (r) { var o = { item: r.item, proc: r.proc, note: r.note || '', plan: pick(r.plan), rec: pick(r.rec), act: pick(r.act) }; if (r.io) o.io = r.io; return o; }),   // io＝内作／外作（第三工場の工程。2026/12/11）
      caps: (meta && meta.caps) || kanri.caps || {},          // 工程ごとの 1 日の能力（例 { スポット: 100 }）
      counts: (meta && meta.counts) || kanri.counts || {},    // 工場が夜に数えた実棚（例 { DA: { '2026-12-02': 90 } }）
      countCalc: (meta && meta.countCalc) || kanri.countCalc || {},   // 実棚を入れたときの計算上の在庫（あとから違いを見るため）
      v27: (meta && meta.v27) || kanri.v27 || {},             // 新品（V27）を作り始める日（最初の工程）。例 { DA: '2027-01-12' }
      log: (meta && meta.log) || []
    };
  }
  function kanriFromJson(js) {
    if (!js || js.kind !== 'frame_kanri' || !js.from || !js.to) throw new Error('frame_kanri.json の形が違います');
    var dates = [], d = fromIso(js.from), e = fromIso(js.to);
    while (d.getTime() <= e.getTime()) { dates.push(d); d = new Date(d.getFullYear(), d.getMonth(), d.getDate() + 1); }
    var iso = dates.map(isoDay), items = [];
    var arr = function (o) { return iso.map(function (k) { return o && o[k] != null ? +o[k] : null; }); };
    var rows = (js.rows || []).map(function (r) {
      if (items.indexOf(r.item) < 0) items.push(r.item);
      if (LIFT_MODELS[r.item] === 'lev' && r.proc === 'テーブル・入荷') r = Object.assign({}, r, { proc: 'テーブル・ロボット溶接' });   // 12/3 の名前の直し
      var rn = !(js.procVer >= 2) && PROC_RENAME[r.item] && PROC_RENAME[r.item][r.proc]; if (rn) r = Object.assign({}, r, { proc: rn });   // 12/9 の名前の直し（前の形のファイルだけ）
      var o = { item: r.item, proc: r.proc, note: r.note || '', plan: arr(r.plan), rec: arr(r.rec), act: arr(r.act) }; if (r.io) o.io = r.io; return o;
    });
    rows = mergeShared(rows, dates.length);
    Object.keys(SHARED).forEach(function (sh) { if (items.indexOf(sh) < 0 && rows.some(function (r) { return r.item === sh; })) items.push(sh); });
    rows = interleaveShared(alignProcs(rows, dates.length));
    return { dates: dates, rows: rows, items: items, caps: js.caps || {}, counts: js.counts || {}, countCalc: js.countCalc || {}, v27: js.v27 || {} };
  }
  /* PROCS_OF の機種：入力が1つもない余分な工程の行は外し、足りない工程の行は空で足して、FUJINの並びにする。入力のある余分な行は残す（消さない） */
  function alignProcs(rows, n) {
    var empty = function (r) { var z = function (a) { return (a || []).every(function (v) { return v == null || v === 0; }); }; return z(r.plan) && z(r.rec) && z(r.act); };
    var out = [], placed = {};
    rows.forEach(function (r) {
      var spec = PROCS_OF[r.item];
      if (!spec) { out.push(r); return; }
      if (placed[r.item]) return;
      placed[r.item] = 1;
      /* 絞りは入荷・内作を画面で切り替える（2026/12/10）。今の行の名前に合わせる */
      var sh = rows.filter(function (x) { return x.item === r.item && isShibori(x.proc); })[0];
      if (sh) spec = spec.map(function (pr) { return isShibori(pr) ? sh.proc : pr; });
      var mine = rows.filter(function (x) { return x.item === r.item && (spec.indexOf(x.proc) >= 0 || !empty(x)); });
      spec.forEach(function (pr) {
        if (!mine.some(function (x) { return x.proc === pr; })) mine.push(newRow(r.item, pr, n));
      });
      var ix = function (x) { var k = spec.indexOf(x.proc); return k < 0 ? 99 : k; };
      mine.map(function (x, i) { return [x, i]; }).sort(function (a, b) { return ix(a[0]) - ix(b[0]) || a[1] - b[1]; }).forEach(function (a) { out.push(a[0]); });
    });
    /* 行がまだ1つも無い機種（SMトレーなど）も、工程の行を足す */
    Object.keys(PROCS_OF).forEach(function (it) {
      if (placed[it] || !rows.length) return;
      PROCS_OF[it].forEach(function (pr) { out.push(newRow(it, pr, n)); });
    });
    return out;
  }
  /* 空の行。初めから外作の工程（ステンレスリフトの部品一式の入荷など）は外作にしておく */
  function newRow(item, proc, n) {
    var o = { item: item, proc: proc, note: '', plan: new Array(n).fill(null), rec: new Array(n).fill(null), act: new Array(n).fill(null) };
    var io = defaultIo(item, proc); if (io) o.io = io;
    return o;
  }

  /* 実績のマスの状態：'miss'＝計画があるのに昨日までに入っていない、'short'＝計画より少ない、'' */
  function actState(d, p, a, today) {
    if (day0(d).getTime() >= day0(today).getTime()) return '';
    if (a == null) return p ? 'miss' : '';
    return p && a < p ? 'short' : '';
  }

  /* ---------- フレームの計算（Excel の値をそのまま使う） ---------- */
  /* 流れのチェック（ロット）。2026/12/10 花岡専務：フレームはロット（例 DA 850枚・900枚）で 絞り→袖穴→スポット→鍍金出し→鍍金戻り→全周ゴム と流れる。
     途中で 900 が 800 や 950 になったらミスなので、すぐ分かるようにする。
     input: { dates, hol, today, rows: [{ item, proc, q:[日ごとの数（過ぎた日は実績、今日から先は実績があれば実績・無ければ計画）] }] }
     ・ロット＝最初の工程の数を、3出勤日以上あいたところで区切ったもの
     ・後の工程は、先に来たロットから順に数を当てる（ロットが混ざっても数えられる）
     ・前の工程に1つも数が無い日までの数は「前の分」（表より前のロットの残り）
     ・前の工程から来た数より多く作っている日があれば知らせる（over）。ロットの合計より多い分は extra */
  function flowChain(dates, hol, stages, T) {
    var N = dates.length, GAP = 3;
    var s0 = stages[0], lots = [], cur = null, zeros = 0;
    for (var i = 0; i < N; i++) {
      var v = s0.q[i] || 0;
      if (v > 0) {
        if (!cur || zeros >= GAP) { cur = { from: i, to: i, size: 0 }; lots.push(cur); }
        cur.to = i; cur.size += v; zeros = 0;
      } else if (cur && !isOff(hol, dates[i])) zeros++;
    }
    var out = [{ proc: s0.proc, item: s0.item, pre: 0, alloc: lots.map(function (l) { return l.size; }), extra: 0, total: lots.reduce(function (a, l) { return a + l.size; }, 0), over: null }];
    var q0 = s0.q, carryS = 0;                           // 絞り（最初の工程）からの持ち越しの合計
    for (var k = 1; k < stages.length; k++) {
      var up = stages[k - 1].q, me = stages[k].q, started = false, pre = 0, cu = 0, cm = 0, over = null, alloc = lots.map(function () { return 0; }), extra = 0, li = 0, carry = 0, c0 = 0, overS = null;
      for (i = 0; i < N; i++) {
        /* 今日の時点で、前の工程より多く作っている分（表より前のロットの残りなど。実績なので正しいとみなす）は持ち越しとして認める。
           知らせるのは今日から先の計画の食い違いだけ（過ぎた日の実績は数え直さない） */
        if (i === T && started) { if (cm > cu) carry = cm - cu; }
        cu += up[i] || 0; c0 += q0[i] || 0;
        if (!started && (up[i] || 0) > 0) started = true;
        var v2 = me[i] || 0;
        if (!started) { pre += v2; continue; }
        cm += v2;
        /* 流れは最初の工程（絞り）から始まるので、絞りから来る数より多い計画は「この工程が多すぎる」（2026/12/10 花岡専務） */
        var upS = c0 + carryS + (i >= T ? carry : 0);
        if (i >= T && cm > upS) { if (!overS) overS = { day: i, n: cm - upS, first: i, firstN: cm - upS }; else if (cm - upS > overS.n) { overS.day = i; overS.n = cm - upS; } }
        var upTo = cu + carry;                           // 前の工程の「前の分」も後の工程には来る。今日までの持ち越しは足す
        if (i >= T && cm > upTo) { if (!over) over = { day: i, n: cm - upTo, first: i, firstN: cm - upTo }; else if (cm - upTo > over.n) { over.day = i; over.n = cm - upTo; } }
        var r = v2;
        while (r > 0 && li < lots.length) { var room = lots[li].size - alloc[li], t = Math.min(room, r); alloc[li] += t; r -= t; if (alloc[li] >= lots[li].size) li++; }
        extra += r;
      }
      stages[k]._pre = pre; carryS += carry;
      if (overS) overS.limit = c0 + carryS;             // 絞りから来る数（表の期間の合計）
      out.push({ proc: stages[k].proc, item: stages[k].item, pre: pre, carry: carry, overS: overS, alloc: alloc, extra: extra, total: cm, over: over });
    }
    return { lots: lots.map(function (l) { return { from: dates[l.from], to: dates[l.to], size: l.size }; }), stages: out };
  }
  /* 新品（V27）の流れ：最初の工程の start 日から先に作った分を新品とし、後の工程は先に来た分から順に（旧品が先に流れる）数える。
     数え方は flowChain と同じ（前の工程に数が無いうちに作った分・今日の持ち越しは旧品）。工程ごとに、その日に作る数のうち新品の数を返す */
  function newSplit(stages, start, T) {
    var N = stages[0].q.length, res = [], B = 0, q0 = stages[0].q, n0 = [];
    for (var i = 0; i < N; i++) { var v = q0[i] || 0; if (i < start) B += v; n0.push(i >= start ? v : 0); }
    res.push({ proc: stages[0].proc, newQ: n0, B: B });
    for (var k = 1; k < stages.length; k++) {
      var up = stages[k - 1].q, me = stages[k].q, started = false, pre = 0, cu = 0, cm = 0, carry = 0;
      for (i = 0; i < N; i++) {                          // flowChain と同じ数え方で、前の分と持ち越しを出す
        if (i === T && started) { if (cm > cu) carry = cm - cu; }
        cu += up[i] || 0; if (!started && (up[i] || 0) > 0) started = true;
        if (!started) pre += me[i] || 0; else cm += me[i] || 0;
      }
      B = pre + B + carry;                               // この工程で、ここまでが旧品（表の始めからの数）
      var tot = 0, nq = [];
      for (i = 0; i < N; i++) { var q = me[i] || 0, a = tot + q; nq.push(Math.max(0, a - Math.max(tot, B))); tot = a; }
      res.push({ proc: stages[k].proc, newQ: nq, B: B });
    }
    return res;
  }
  function flowCheck(input) {
    var dates = input.dates, hol = input.hol, rows = input.rows, groups = {}, order = [], T = input.today ? todayIndex(dates, input.today) : 0;
    rows.forEach(function (r) {
      if (/^梁/.test(r.proc)) return;                          // ハリ（持ち手の部品）は別の流れ
      var g = itemGroup(r.item); if (!groups[g]) { groups[g] = []; order.push(g); } groups[g].push(r);
    });
    var res = [];
    order.forEach(function (g) {
      var rs = groups[g], items = []; rs.forEach(function (r) { if (items.indexOf(r.item) < 0) items.push(r.item); });
      var st = function (list) { return list.map(function (r) { return { item: r.item, proc: r.proc, q: r.q, _pre: 0 }; }); };
      var chains = [];
      if (LIFT_MODELS[g]) {                                    // リフト・レベラー：部品ごとに流れ、最後に完組
        var parts = {}, pk = [];
        var names = flowOf(g).map(function (f) { return f[0]; });
        rs.forEach(function (r) { var pt = String(r.proc).split('・')[0]; if (r.proc.indexOf('・') < 0 || names.indexOf(pt) < 0) return; if (!parts[pt]) { parts[pt] = []; pk.push(pt); } parts[pt].push(r); });
        pk.forEach(function (p) { if (parts[p].length) chains.push(Object.assign({ label: g + ' ' + p }, flowChain(dates, hol, st(parts[p]), T))); });
      } else {
        var parent = rs.filter(function (r) { return r.item === g; }), kids = items.filter(function (it) { return it !== g; });
        if (parent.length && kids.length) {                    // 途中で分かれる（DG→DG8・DG6、DX・DMトレー→DX・DMトレー）
          var firstKid = kids.map(function (it) { return rs.filter(function (r) { return r.item === it; })[0]; }).filter(Boolean);
          var sum = { item: kids.join('＋'), proc: firstKid.length ? firstKid[0].proc : '', q: dates.map(function (_, i) { return firstKid.reduce(function (a, r) { return a + (r.q[i] || 0); }, 0); }) };
          chains.push(Object.assign({ label: g }, flowChain(dates, hol, st(parent.concat([sum])), T)));
          kids.forEach(function (it) { var l = rs.filter(function (r) { return r.item === it; }); if (l.length > 1) chains.push(Object.assign({ label: it }, flowChain(dates, hol, st(l), T))); });
        } else if (rs.length > 1) chains.push(Object.assign({ label: g }, flowChain(dates, hol, st(rs), T)));
      }
      chains = chains.filter(function (c) { return c.lots.length || c.stages.some(function (x) { return x.over; }); });
      if (chains.length) res.push({ group: g, chains: chains });
    });
    return res;
  }
  function todayIndex(dates, today) {
    var t = day0(today).getTime();
    for (var i = 0; i < dates.length; i++) if (dates[i].getTime() >= t) return i;
    return dates.length;               // 表の期間を過ぎた
  }
  function frameInfo(FR, name, today) {
    var f = FR.frames[name];
    if (!f) return null;
    var T = todayIndex(FR.dates, today);
    /* 起点日（例 12/1）より前は Excel が空欄にするので、起点日からの数字を使う */
    var a = null;
    for (var i = T; i < FR.dates.length && a == null; i++) a = f.atp[i];
    if (a == null && f.after) a = f.after.atp;
    return { f: f, T: T, avail: a, noStock: f.stock0 == null };
  }
  /* 足りないところ：見込み在庫が最初にマイナスになる日（この日の出荷予定の一部が出せない）と、
     いちばん足りなくなる枚数（＝計画をこれだけ増やさないと注残を全部は出せない） */
  function frameShort(FR, name, today) {
    var x = frameInfo(FR, name, today);
    if (!x) return null;
    var f = x.f, first = null, worst = null;
    for (var i = x.T; i < FR.dates.length; i++) {
      var v = f.stock[i];
      if (v == null) continue;
      if (v < 0 && !first) first = { date: FR.dates[i], stock: v };
      if (v < 0 && (!worst || v < worst.stock)) worst = { date: FR.dates[i], stock: v };
    }
    if (f.after && f.after.stock != null && f.after.stock < 0) {
      if (!first) first = { date: null, label: f.after.label, stock: f.after.stock };
      if (!worst || f.after.stock < worst.stock) worst = { date: null, label: f.after.label, stock: f.after.stock };
    }
    /* 工場の要確認用：全注残 ＞ 在庫＋全計画 のときだけ不足。日付の前後は見ない（「以降」の在庫＝全部足し引きしたあとの数）。
       日ごとに足りない日があっても、全部で足りていれば工場の不足ではない（営業・業務の納期変更の話） */
    var fin = f.after && f.after.stock != null ? f.after.stock : (function () { for (var k = f.stock.length - 1; k >= 0; k--) if (f.stock[k] != null) return f.stock[k]; return null; })();
    return { first: first, worst: worst, short: worst ? -worst.stock : 0, total: fin, totalShort: fin != null && fin < 0 ? -fin : 0 };
  }
  /* need 枚がそろう最初の日。{ date, after:true（期間の外）}。そろわなければ null */
  function frameEarliest(FR, name, need, today) {
    var x = frameInfo(FR, name, today);
    if (!x) return null;
    for (var i = x.T; i < FR.dates.length; i++) {
      var v = x.f.atp[i];
      if (v != null && v >= need) return { date: FR.dates[i], i: i };
    }
    if (x.f.after && x.f.after.atp != null && x.f.after.atp >= need) return { date: null, after: true, label: x.f.after.label };
    return null;
  }

  /* ============================================================
     FUJIN の納期確認のデータ（plan_ledger.json）の計算
     FUJIN の画面（fujin/plan_ledger.html の calc）と同じ考え方。「計画・所要量込み」で見る。
     ============================================================ */
  function plCalc(PL, code, cache) {
    cache = cache || {};
    if (cache[code]) return cache[code];
    var r = PL.items[code];
    if (!r) return null;
    var N = PL.dates.length, T = PL.today;
    var inF = new Array(N).fill(0), outF = new Array(N).fill(0);
    r.ev.forEach(function (e) {
      var i = e[0], t = e[1], q = e[2], x = e[3];
      if ((t === 'conf' || t === 'req') && x && x.late && i < T) { if (t === 'req') outF[T] += q; else inF[T] += q; return; }
      if (i < T) return;
      if (t === 'req') outF[i] += q;
      else if (t === 'conf' || t === 'unc') inF[i] += q;
      else if (t === 'plan') inF[i] += Math.max(0, q - ((x && x.done) || 0));
    });
    var bal = new Array(N).fill(null), s = r.stock || 0;
    for (var i = T; i < N; i++) { s += inF[i] - outF[i]; bal[i] = s; }
    var atp = new Array(N).fill(null), mn = Infinity;
    for (var j = N - 1; j >= T; j--) { mn = Math.min(mn, bal[j]); atp[j] = Math.max(0, mn); }
    return (cache[code] = { inF: inF, outF: outF, bal: bal, atp: atp });
  }
  /* 次に入る予定（今日から先でいちばん早い入り）。{ date, qty, kinds:[確定手配/未確定手配/生産計画], late: 遅れている確定手配の数 } か null */
  var IN_LAB = { conf: '確定手配', unc: '未確定手配', plan: '生産計画' };
  function plNextIn(PL, code) {
    var r = PL.items[code]; if (!r) return null;
    var T = PL.today, by = {}, late = 0;
    r.ev.forEach(function (e) {
      var i = e[0], t = e[1], q = e[2], x = e[3] || {};
      if (!IN_LAB[t]) return;
      if (t === 'plan') q = Math.max(0, q - (x.done || 0));
      if (!(q > 0)) return;
      if (t === 'conf' && x.late && i < T) { late += q; return; }
      if (i < T) return;
      var b = by[i] || (by[i] = { qty: 0, kinds: [] });
      b.qty += q; if (b.kinds.indexOf(IN_LAB[t]) < 0) b.kinds.push(IN_LAB[t]);
    });
    var ks = Object.keys(by).map(Number).sort(function (a, b) { return a - b; });
    if (!ks.length) return late ? { date: null, qty: 0, kinds: [], late: late } : null;
    return { date: fromIso(PL.dates[ks[0]]), qty: by[ks[0]].qty, kinds: by[ks[0]].kinds, late: late };
  }
  /* フレーム：次に全周ゴムが完成して使えるようになる日（今日から先） */
  function frameNextIn(FR, name, today) {
    var f = FR.frames[name]; if (!f) return null;
    var T = todayIndex(FR.dates, today), av = f.avail || f.make;
    for (var i = T; i < FR.dates.length; i++) if (av[i] > 0) return { date: FR.dates[i], qty: av[i], kinds: [f.imp ? '入荷予定（発注済み）の翌日' : '工場の計画（' + finalProcOf(name) + 'の翌日）'], late: 0 };
    return null;
  }
  function plEarliest(PL, code, need, cache) {
    var c = plCalc(PL, code, cache);
    if (!c) return null;
    for (var i = PL.today; i < PL.dates.length; i++) if (c.atp[i] >= need) return { date: fromIso(PL.dates[i]), i: i };
    return null;
  }
  /* 部品の注残（その部品を使う型式の受注残。FUJIN の「ord」） */
  function plOrders(PL, code) {
    var r = PL.items[code];
    if (!r) return [];
    return r.ev.filter(function (e) { return e[1] === 'ord'; }).map(function (e) {
      var x = e[3] || {};
      return { ship: e[0] >= 0 ? fromIso(PL.dates[e[0]]) : null, model: x.p || '', cust: x.c || '', no: x.no || '',
               qty: x.q || 0, per: x.per || 1, need: e[2], due: x.due || '' };
    }).sort(function (a, b) { return (a.ship ? a.ship.getTime() : 0) - (b.ship ? b.ship.getTime() : 0); });
  }

  /* ---------- 型式の一覧（候補） ---------- */
  function modelList(FR, PL) {
    var m = {};
    if (PL) Object.keys(PL.models).forEach(function (k) {
      var x = PL.models[k];
      m[norm(k)] = { code: k, name: x.name || '' };
    });
    if (FR) Object.keys(FR.models).forEach(function (k) { if (!m[k]) m[k] = { code: FR.models[k].model, name: '' }; });
    return Object.keys(m).map(function (k) { return m[k]; }).sort(function (a, b) { return a.code < b.code ? -1 : 1; });
  }
  function frameNameOf(PL, code, FR) {
    if (FRAME_CODES[code]) return FRAME_CODES[code];
    var nm = PL && PL.items[code] ? norm(PL.items[code].name) : '';
    var names = FR ? FR.frameOrder.slice().sort(function (a, b) { return b.length - a.length; }) : [];
    for (var i = 0; i < names.length; i++) if (nm.indexOf(norm(names[i])) >= 0) return names[i];
    return null;
  }

  /* ============================================================
     型式と台数から、回答を作る
     ============================================================ */
  function answer(FR, PL, input, qty, today) {
    qty = Math.max(1, Math.floor(qty || 1));
    var key = norm(input), plKey = null;
    if (PL) Object.keys(PL.models).some(function (k) { if (norm(k) === key) { plKey = k; return true; } return false; });
    /* オプション（例 PB）は「OP/」を付けなくても見つける：DAPB → OP/DAPB */
    if (PL && !plKey) Object.keys(PL.models).some(function (k) { if (norm(k) === 'OP/' + key) { plKey = k; return true; } return false; });
    var M = plKey ? PL.models[plKey] : null, frM = FR ? FR.models[key] : null;
    if (!M && !frM) return null;
    var cache = {}, parts = [], notes = [];
    var frameDone = false;
    if (M) M.parts.forEach(function (p) {
      var code = p[0], per = p[1], kind = p[2];
      var lf = frameOfCode(code);
      if (lf && LIFT_MODELS[lf] && FR && FR.frames[lf]) { parts.push(framePart(FR, lf, per, qty, today, code)); frameDone = true; return; }   // リフト・レベラーは完組の数で見る
      if (kind === 'frame') {
        var fn = frameNameOf(PL, code, FR);
        if (fn && FR && FR.frames[fn]) { parts.push(framePart(FR, fn, per, qty, today, code)); frameDone = true; return; }
        notes.push('フレーム ' + code + ' は工場の計画にないため、FUJIN の数字で出しています');
      }
      parts.push(plPart(PL, code, per, kind, qty, cache));
    });
    /* Excel の注残に出てくるフレームのうち、まだ部品に入っていないものを足す（トレー付きの型式は 2 つ以上になる） */
  var covered = {};
  parts.forEach(function (p) { if (p.frame) covered[p.frame] = true; });
  if (frM && FR) (frM.frames || [{ frame: frM.frame, per: frM.per }]).slice().reverse().forEach(function (x) {
    if (!covered[x.frame] && FR.frames[x.frame]) { parts.unshift(framePart(FR, x.frame, x.per, qty, today, null)); covered[x.frame] = true; }
  });
    if (!parts.some(function (p) { return p.kind === 'frame' || p.kind === 'product'; })) notes.push('この型式のフレームが分かりません（注残にも FUJIN の型式の部品にも出てきません）');
    var liftOnly = parts.length && parts.every(function (p) { return p.frame && LIFT_MODELS[p.frame]; });
    if (!M && !liftOnly) notes.push('FUJIN の型式の部品に無いので、ハンドル・キャスターは出せません（フレームだけで判断しています）');

    /* 完成品の在庫が先、足りない分は本体などで組む型式（PC90。2026-12-04 花岡専務）。早く出せるほうで答える */
    var altLt = null;
    if (M && M.alt && parts.length === 1 && parts[0].kind === 'product') {
      var p0 = parts[0], have = Math.min(qty, Math.max(0, p0.units || 0));
      var todayD = fromIso(PL.dates[PL.today]);
      var finishedNow = p0.when && p0.when.i === PL.today;
      if (!finishedNow) {
        var rest = qty - have, ap = M.alt.map(function (a) { return plPart(PL, a[0], a[1], a[2], rest, cache); });
        var aReady = null, aNg = false;
        ap.forEach(function (p) { if (!p.when) aNg = true; else if (!aReady || p.when.date > aReady) aReady = p.when.date; });
        var aShip = aNg || !aReady ? null : addBizDays(aReady, M.altLt || 0);
        var fShip = p0.when ? p0.when.date : null;
        if (aShip && (!fShip || aShip < fShip)) {
          var stockUnits = p0.units;
          p0 = Object.assign({}, p0, { need: have, when: { date: todayD, i: PL.today }, whenBuf: { date: todayD, i: PL.today },
                                         units: null, unitsBuf: null, label: p0.label + '（在庫から ' + have + ' 台）' });
          ap.forEach(function (p) { p.label = '本体・部品 ' + p.label.replace(/^部品 /, ''); });
          parts = [p0].concat(ap);
          altLt = M.altLt || 0;
          notes.push('完成品の在庫 ' + (stockUnits == null ? 0 : stockUnits) + ' 台。足りない ' + rest + ' 台は本体などの部品で組む前提です（組む日数 ' + altLt + ' 日）');
        }
      }
    }

    /* まとめ */
    var units = null, neck = null, ready = null, ng = false, after = false;
    parts.forEach(function (p) {
      if (p.units != null && (units == null || p.units < units)) { units = p.units; neck = p; }
      if (!p.when) ng = true;
      else if (p.when.after) after = true;
      else if (!ready || p.when.date > ready) ready = p.when.date;
    });
    var isLift = parts.some(function (p) { return p.frame && LIFT_MODELS[p.frame]; });
    var lt = altLt != null ? altLt : isLift ? 0 : M ? (M.lt || 0) : 0;            // リフト・レベラーは完組が最後（組立の日数は足さない）
    var prep = isPrep(plKey || input); if (prep) lt = Math.max(lt, PREP_BIZ);   // AB・GB・AST は部品がそろっても2週間
    var ship = !ng && !after && ready ? addBizDays(ready, lt) : null;
    /* 予備（BUFFER）：どの部品も BUFFER 個は無いものとして、そろう日を出す（2026/12/3 花岡専務・業務センター） */
    var b = { units: null, neck: null, ready: null, ng: false, after: false };
    parts.forEach(function (p) {
      if (p.unitsBuf != null && (b.units == null || p.unitsBuf < b.units)) { b.units = p.unitsBuf; b.neck = p; }
      if (!p.whenBuf) b.ng = true;
      else if (p.whenBuf.after) b.after = true;
      else if (!b.ready || p.whenBuf.date > b.ready) b.ready = p.whenBuf.date;
    });
    b.ship = !b.ng && !b.after && b.ready ? addBizDays(b.ready, lt) : null;
    return { model: plKey || (frM && frM.model) || input, name: M ? M.name : '', qty: qty, parts: parts, units: units, neck: neck,
             ready: ready, ship: ship, lt: lt, ng: ng, after: after, notes: notes, buf: b, BUFFER: BUFFER, prep: prep };
  }
  function framePart(FR, fn, per, qty, today, code) {
    var x = frameInfo(FR, fn, today), need = qty * per, B = LIFT_MODELS[fn] ? LIFT_BUFFER : BUFFER;
    return { kind: 'frame', label: (LIFT_MODELS[fn] ? '完組 ' : 'フレーム ') + fn, frame: fn, code: code, per: per, need: need,
             avail: x.avail, units: x.avail == null ? null : Math.floor(Math.max(0, x.avail) / per),
             when: frameEarliest(FR, fn, need, today), whenBuf: frameEarliest(FR, fn, need + B, today),
             unitsBuf: x.avail == null ? null : Math.floor(Math.max(0, x.avail - B) / per), noStock: x.noStock, src: FR.frames[fn].imp ? 'IMP' : 'Excel', nextIn: frameNextIn(FR, fn, today),
             orders: FR.orders.filter(function (o) { return o.frame === fn; }) };
  }
  function plPart(PL, code, per, kind, qty, cache) {
    var c = plCalc(PL, code, cache), need = qty * per, it = PL.items[code] || {};
    var BUFFER = kind === 'part' ? 0 : BUFFER_ALL;    // ブレーキ部品などの構成部品は予備を取らない（2026-12-03）
    var avail = c ? c.atp[PL.today] : null;
    return { kind: kind, label: (KLAB[kind] || kind) + ' ' + (it.name || code), code: code, per: per, need: need,
             avail: avail, units: avail == null ? null : Math.floor(Math.max(0, avail) / per),
             when: plEarliest(PL, code, need, cache), whenBuf: plEarliest(PL, code, need + BUFFER, cache),
             unitsBuf: avail == null ? null : Math.floor(Math.max(0, avail - BUFFER) / per), src: 'FUJIN', orders: plOrders(PL, code), nextIn: plNextIn(PL, code),
             /* ハンドルをメッキ品で見ているとき：今の在庫の内訳（メッキ品＋FullASSY のまま残っている分） */
             stockNote: it.stockAssy ? '今の在庫 ' + (it.stockPlating || 0) + '（メッキ品）＋' + it.stockAssy + '（FullASSY のまま）' : '' };
  }

  /* ============================================================
     注残・出荷実績・見込み在庫を、SMILE のデータから自分で計算する（Excel の引き当てタブの代わり）
     ・注残     ：FUJIN が 1 日 2 回作る item_history.json の「未完納の受注」（sales_order_details）
     ・出荷実績 ：同じファイルの品目ごとの売上（items[品目].sales）
     ・型式 → フレーム枚数：構成マスタ.csv を下までたどる（フレームの品目に当たったら止める）
       トレーも同じ（DMトレー 21062002000・SMトレー 21114502000 の品目に当たったら止める）
     ・完成     ：工場の計画（管理表）の各フレームの「全周ゴム」。昨日までは実績、今日からは実績か計画
     ・起点在庫 ：frame_stock.json（チャットで聞いた実棚を Claude が入れる）
     ・使える日 ：全周ゴムが終わった日の翌日から出荷に使える（終わった日には出さない）
     見込み在庫 ＝ 起点在庫 ＋ 完成（前の日の分）− 出荷実績（今日まで）− 注残（今日から。期限切れは今日に引く）
     新規で出せる枚数 ＝ その日から先で見込み在庫がいちばん少ないところ
     ============================================================ */
  var FRAME_ITEM_OF = { DL: 'DX' };          // 引き当てのフレーム名 → 管理表の品目名（違うものだけ）
  /* 機種ごとの工程（FUJINの品目手順マスタ・構成マスタに合わせる。2026/12/2 花岡専務）。ここに書いた機種だけ、管理表の行をこの並びにそろえる。
     SA：絞り→袖穴→スポット→全周ゴム ／ SL：絞り→袖穴→裾切り→スポット（全周ゴムなし）／ SMトレー：絞り→袖穴→スポット（裾切り・全周ゴムなし）。
     この3機種にメッキは無い。コーナーカットは計画で見ない */
  var PROCS_OF = {
    SA: ['絞り(内作)', '袖穴', 'スポット', '全周ゴム'],
    SL: ['スポット'],
    'SMトレー': ['スポット'],
    /* 途中まで同じ部品を作る機種は、そこまでを1行にまとめる（2026/12/3 花岡専務）。
       DL と DMトレー：絞り・袖穴が同じ（スポットから分かれる）／SL と SMトレー：絞り・袖穴・裾切りが同じ（スポットから分かれる） */
    'DX・DMトレー': ['絞り(入荷)', '袖穴'],
    'SL・SMトレー': ['絞り(入荷)', '袖穴', '裾切り']
  };
  /* 並び：共通の行 → そのあとは工程ごとに機種を交互（DX→DMトレー、SL→SMトレー、DG8→DG6）。
     2026/12/3 に機種ごとにしたが、工程ごとに戻す（2026/12/4 花岡専務） */
  var ORDER_GROUPS = { 'DX・DMトレー': ['DX', 'DMトレー'], 'SL・SMトレー': ['SL', 'SMトレー'], DG: ['DG8', 'DG6'] };
  function interleaveShared(rows) {
    Object.keys(ORDER_GROUPS).forEach(function (sh) {
      var src = ORDER_GROUPS[sh], inG = function (r) { return r.item === sh || src.indexOf(r.item) >= 0; };
      var at = rows.findIndex(inG);
      if (at < 0) return;
      var block = rows.filter(inG), out = block.filter(function (r) { return r.item === sh; });
      /* 工程の順は1つ目の機種の並び。2つ目の機種にしかない工程は、その機種の中の1つ前の工程のあとに入れる */
      var order = [];
      src.forEach(function (it) { var prev = -1; block.forEach(function (r) { if (r.item !== it) return; var k = order.indexOf(r.proc); if (k < 0) { order.splice(prev + 1, 0, r.proc); k = prev + 1; } prev = k; }); });
      order.forEach(function (pr) { src.forEach(function (it) { block.forEach(function (r) { if (r.item === it && r.proc === pr) out.push(r); }); }); });
      var rest = rows.filter(function (r) { return !inG(r); });
      var before = rows.slice(0, at).filter(function (r) { return !inG(r); }).length;
      rest.splice.apply(rest, [before, 0].concat(out));
      rows.length = 0; rest.forEach(function (r) { rows.push(r); });
    });
    return rows;
  }
  var SHARED = { 'DX・DMトレー': ['DX', 'DMトレー'], 'SL・SMトレー': ['SL', 'SMトレー'] };
  /* 前は機種ごとに別の行だった共通の工程を、まとめた行へ移す（数字は足して引き継ぐ。計画・挽回・実績とも） */
  function mergeShared(rows, n) {
    var same = function (a, b) { var k = function (x) { return String(x).replace(/\(.*\)/, ''); }; return k(a) === k(b); };
    Object.keys(SHARED).forEach(function (sh) {
      var spec = PROCS_OF[sh], src = SHARED[sh];
      var firstAt = -1;
      rows.forEach(function (r, i) { if (firstAt < 0 && (r.item === sh || (src.indexOf(r.item) >= 0 && spec.some(function (p) { return same(p, r.proc); })))) firstAt = i; });
      if (firstAt < 0) return;
      var made = spec.map(function (p) {
        var have = rows.filter(function (r) { return r.item === sh && same(p, r.proc); })[0];
        return have || { item: sh, proc: p, note: '', plan: new Array(n).fill(null), rec: new Array(n).fill(null), act: new Array(n).fill(null) };
      });
      var add = function (a, b) { for (var i = 0; i < n; i++) if (b[i] != null) a[i] = (a[i] || 0) + b[i]; };
      var keep = [];
      rows.forEach(function (r) {
        var j = src.indexOf(r.item) >= 0 ? spec.findIndex(function (p) { return same(p, r.proc); }) : -1;
        if (j >= 0) { add(made[j].plan, r.plan); add(made[j].rec, r.rec || []); add(made[j].act, r.act); if (r.note && !made[j].note) made[j].note = r.note; return; }
        if (r.item === sh) return;
        keep.push(r);
      });
      /* まとめた行は、元の機種の行の一番前に置く */
      var at = 0; for (var i = 0; i < firstAt && i < rows.length; i++) if (keep.indexOf(rows[i]) >= 0) at++;
      keep.splice.apply(keep, [at, 0].concat(made));
      rows.length = 0; keep.forEach(function (r) { rows.push(r); });
    });
    return rows;
  }
  /* 第三工場：ダンディリフト・ダンディレベラー（2026/12/3 花岡専務）。型式ごとに3部品（テーブル・シザー・下部フレーム）を追いかけ、そろったあとに「完組」。
     完組が最後の工程（引き当て・納期回答は完組の数で見る）。レベラーのシザーは内側・外側をまとめて1行。
     /E・/T は同じ構成として元の型式で数える。/SW・/PART は仕様が違うので数えない（あとで別の型式として足す）。v27 は FUJIN の構成が入ってから */
  var LIFT_PARTS = ['テーブル', 'シザー', '下部フレーム'];
  var LIFT_STEP = { lift: ['ロボット溶接', '塗装出し', '塗装戻り'], lev: ['入荷', '塗装出し', '塗装戻り'] };
  /* レベラーでも、テーブルは社内でロボット溶接（入荷ではない。2026/12/3 花岡専務） */
  function liftSteps(model, part) { return LIFT_MODELS[model] === 'lev' && part !== 'テーブル' ? LIFT_STEP.lev : LIFT_STEP.lift; }
  /* 機種 → 分類。lift＝ダンディリフト、lev＝ダンディレベラー、sus＝ステンレスリフト、pal＝パレットレベラー、lvc＝レベルカート（2026/12/11 花岡専務） */
  var LIFT_MODELS = { UDL15: 'lift', UDL25: 'lift', UDA35W: 'lift', UDA50: 'lift', UDA80: 'lift', UDS50W: 'lift', UDLV15: 'lev', UDLV25: 'lev', UDLV50: 'lev',
                      SUS15: 'sus', SUS25: 'sus', SUS50: 'sus', 'PAL-360': 'pal', LVC75: 'lvc' };
  /* リフト・レベラー以外の部品の流れ（[部品, 工程の並び]。最後に完組）。2026/12/11 花岡専務
     ・ステンレスリフト：部品一式を入荷（外作）→ 完組
     ・パレットレベラー：フレームを入荷（輸入）して在庫 → 完組。在庫は輸入品発注計画と同じく「実棚 ＋ 入荷 − 使った数」
     ・レベルカート：メインフレーム・テーブルフレームは溶接（内作）→ 塗装出し → 塗装戻り、バネ回りは入荷（外作）→ 塗装出し → 塗装戻り */
  var MODEL_FLOW = {
    sus: [['部品一式', ['入荷']]],
    pal: [['フレーム', ['入荷']]],
    lvc: [['メインフレーム', ['溶接', '塗装出し', '塗装戻り']], ['テーブルフレーム', ['溶接', '塗装出し', '塗装戻り']], ['バネ回り', ['入荷', '塗装出し', '塗装戻り']]]
  };
  /* 初めから外作の工程（行を足すときの内外作。画面のプルダウンで変えられる） */
  var DEFAULT_IO = { sus: { '部品一式・入荷': '外作' }, pal: { 'フレーム・入荷': '外作' }, lvc: { 'バネ回り・入荷': '外作' } };
  function flowOf(model) {
    var c = LIFT_MODELS[model]; if (!c) return [];
    if (MODEL_FLOW[c]) return MODEL_FLOW[c];
    return LIFT_PARTS.map(function (pt) { return [pt, liftSteps(model, pt)]; });
  }
  function defaultIo(item, proc) { return (DEFAULT_IO[LIFT_MODELS[item]] || {})[proc] || ''; }
  /* 部品が完組を待つ在庫になる工程（部品ごとの最後の工程）なら、その部品の名前。その下に在庫（実棚）の行を出す */
  function stockPart(item, proc) {
    var f = flowOf(item).filter(function (x) { return x[0] + '・' + x[1][x[1].length - 1] === proc; })[0];
    return f ? f[0] : '';
  }
  Object.keys(LIFT_MODELS).forEach(function (m) {
    var l = []; flowOf(m).forEach(function (f) { f[1].forEach(function (st) { l.push(f[0] + '・' + st); }); });
    l.push('完組'); PROCS_OF[m] = l;
  });
  /* 工場：'3'＝第三工場（リフト・レベラー）、'1'＝第一工場（台車のフレーム） */
  function factoryOf(item) { return LIFT_MODELS[String(item).split('・')[0]] ? '3' : '1'; }   // 「UDL15・テーブル」（部品の実棚）も第三工場
  /* 「完成」とする最後の工程。指定がなければ全周ゴム */
  function finalProc(item) { var l = PROCS_OF[item]; return l ? l[l.length - 1] : '全周ゴム'; }
  function finalProcOf(frameName) { return finalProc(FRAME_ITEM_OF[frameName] || frameName); }
  /* 計画表の工程 → FUJIN の「品目コード・手順№」（製造実績を FUJIN に入れるときの番号）。
     フレームの品目（構成マスタ）から下へたどり、品目手順マスタの工程名に、計画の工程名のことばが入っているものを当てる。
     ハリ（持ち手の部品）の工程は除く。見つからない工程は null（画面には出さない）。
     routeText = 品目手順マスタ.csv（品目ｺｰﾄﾞ,品目名,手順№,優先№,工程ｺｰﾄﾞ,工程名,内外区分,内外区分名 …） */
  /* 絞りは「入荷（外作）」と「内作」に分ける（2026/12/9 花岡専務）。前の名前で保存した行は、読み込むときに付け替える（次に保存すると新しい名前になる）
     DG：フレーム絞り → 絞り(入荷)／DA：絞り(入荷) → 絞り(内作)／SA：絞り → 絞り(内作) */
  var PROC_RENAME = { DG: { 'フレーム絞り': '絞り(入荷)' }, DA: { '絞り(入荷)': '絞り(内作)' }, SA: { '絞り': '絞り(内作)' },
                      'SL・SMトレー': { '絞り': '絞り(入荷)' }, SL: { '絞り': '絞り(入荷)' }, 'SMトレー': { '絞り': '絞り(入荷)' } };   // トレーは外作（12/9）
  var SHIBORI = ['絞り(入荷)', '絞り(内作)'];
  function isShibori(p) { return SHIBORI.indexOf(p) >= 0; }
  function otherShibori(p) { return p === SHIBORI[0] ? SHIBORI[1] : SHIBORI[0]; }
  var PROC_WORD = { '全周ゴム': /全周ゴム/, '鍍金出し': /メッキ|鍍金/, '鍍金戻り': /メッキ|鍍金/, 'スポット': /スポット/,
                    '袖穴': /フレーム袖[孔穴]/, '絞り': /フレーム(プレス|絞り)/, '絞り(入荷)': /フレーム(プレス|絞り)/, '絞り(内作)': /フレーム(プレス|絞り)/, 'フレーム絞り': /フレーム(プレス|絞り)/,
                    '梁絞り': /ハリ(プレス|絞り)/, '梁袖穴': /ハリ袖[孔穴]/, '裾切り': /裾切/ };
  /* 管理表で DG8・DG6 をまとめて「DG」と書く工程（フレーム絞り・梁絞り）は、DG8 の品目で見る（DG6 も同じ品目を使う） */
  var PROC_ITEM_OF = { DG: 'DG8', 'DX・DMトレー': 'DL', 'SL・SMトレー': 'SL' };
  /* 計画表の行 → FUJIN の品目コード（第一工場のフレーム。2026/12/3 室長・花岡専務で確認した紐付け表）。
     ここに書いた行は、上のことばで探すやり方より優先する（ことばだと共通品や別の品目に当たることがあるため）。
     ・袖穴（DG8・DG6）はハリの袖孔。フレーム本体の袖孔は DG8・DG6 共通なので計画では見ない
     ・鍍金出しは、鍍金屋へ支給する品目（スポットまで終わった SubASSY）。実績は支給伝票で数える
     ・1/1 からの v27 の品目（末尾 V・VA・V1）が品目手順マスタにあれば、それも一緒に出す（12月までの手配が残るため両方） */
  var PROC_MAP = {
    DG: { '絞り(入荷)': '21081901002-A', 'フレーム絞り': '21081901002-A', '梁絞り': '21081901006-A' },
    DG8: { '袖穴': '21081901006', 'スポット': '21081901001', '鍍金出し': '21081901001', '鍍金戻り': '21081901007', '全周ゴム': '21081901000' },
    DG6: { '袖穴': '21082001003', 'スポット': '21082001001', '鍍金出し': '21082001001', '鍍金戻り': '21082001004', '全周ゴム': '21082001000' },
    DA: { '絞り(内作)': '21061401001-A', '絞り(入荷)': '21061401001-A', '袖穴': '21061401001', 'スポット': '21061401002', '鍍金出し': '21061401002', '鍍金戻り': '21061401004', '全周ゴム': '21061401000' },
    DH: { '絞り(入荷)': '21091801003-A', '袖穴': '21091801003', 'スポット': '21091801002', '鍍金出し': '21091801002', '鍍金戻り': '21091801001', '全周ゴム': '21091801000' },
    'DX・DMトレー': { '絞り(入荷)': '21062001010-A', '袖穴': '21062001010' },
    DX: { 'スポット': '21062001002', '鍍金出し': '21062001002', '鍍金戻り': '21062001001', '全周ゴム': '21062001000' },
    'DMトレー': { 'スポット': '21062002002', '鍍金出し': '21062002002', '鍍金戻り': '21062002001', '全周ゴム': '21062002000' },
    SA: { '絞り(内作)': '21124001002-A', '絞り': '21124001002-A', '袖穴': '21124001002', 'スポット': '21124001001', '全周ゴム': '21124001000' },
    'SL・SMトレー': { '絞り(入荷)': '21124401001-A', '絞り': '21124401001-A', '袖穴': '21124401001', '裾切り': '21125001000-1' },
    SL: { 'スポット': '21125001000' },
    'SMトレー': { 'スポット': '21114502000' }
  };
  var PROC_NOTE = { '鍍金出し': '鍍金屋へ支給する品目（スポットまで終わった SubASSY）。実績は支給伝票で数える' };
  /* 品目コード → v27 の品目コード（あれば）。-A → VA、-1 → V1、それ以外は末尾に V */
  function v27Of(code) {
    var m = /^(\d+)-([A-Z0-9])$/.exec(code);
    return m ? m[1] + 'V' + m[2] : code + 'V';
  }
  function buildProcInfo(routeText, bom) {
    var rows = parseCsv(routeText), R = {}, h = rows[0] || [], iC = h.indexOf('品目ｺｰﾄﾞ'), iN = h.indexOf('品目名'), iNo = h.indexOf('手順№'),
        iP = h.indexOf('工程名'), iIO = h.indexOf('内外区分名');
    if (iC < 0 || iP < 0) return null;
    for (var i = 1; i < rows.length; i++) {
      var r = rows[i]; if (!r[iC]) continue;
      (R[r[iC]] = R[r[iC]] || []).push({ code: r[iC], item: r[iN] || '', no: r[iNo] || '', proc: r[iP] || '', io: iIO >= 0 ? r[iIO] : '' });
    }
    var info = {};
    Object.keys(FRAME_CODES).forEach(function (fc) {
      var chain = [], seen = {}, q = [fc];
      while (q.length && chain.length < 40) {                 // 手順のある品目だけ、上から順にたどる
        var c = q.shift(); if (seen[c]) continue; seen[c] = 1;
        if (R[c]) R[c].forEach(function (x) { chain.push(x); });
        Object.keys(bom[c] || {}).forEach(function (k) { if (R[k]) q.push(k); });
      }
      var out = {};
      Object.keys(PROC_WORD).forEach(function (pn) {
        for (var j = 0; j < chain.length; j++) {
          var nm = String(chain[j].proc).normalize('NFKC');
          if (PROC_WORD[pn].test(nm) && (/^梁/.test(pn) || !/ハリ/.test(nm))) { out[pn] = chain[j]; return; }
        }
      });
      info[FRAME_CODES[fc]] = out;
    });
    /* リフト・レベラー：型式の下の塗装品（テーブル・シザー・下部）と、その下の溶接・入荷の品目。シザーが2つ（内側・外側）なら両方 */
    Object.keys(LIFT_MODELS).forEach(function (m) {
      if (MODEL_FLOW[LIFT_MODELS[m]]) { info[m] = R[m] ? { '完組': R[m][0] } : {}; return; }   // ステンレスリフト・パレットレベラー・レベルカートは完組だけ（部品の品目はまだ紐付けない）
      var out = {}, nm = function (c) { return R[c] && R[c][0] ? String(R[c][0].item).normalize('NFKC') : ''; };
      var join = function (list) { return list.length ? { code: list.map(function (x) { return x.code; }).join('／'), item: list.map(function (x) { return x.item; }).join('／'), no: list[0].no, proc: list[0].proc, io: list[0].io } : null; };
      LIFT_PARTS.forEach(function (pt) {
        var re = pt === '下部フレーム' ? /下部/ : new RegExp(pt);
        var paint = Object.keys(bom[m] || {}).filter(function (c) { return R[c] && re.test(nm(c)); });
        var under = []; paint.forEach(function (c) { Object.keys(bom[c] || {}).forEach(function (k) { if (R[k]) under.push(R[k][0]); }); });
        var pi = join(paint.map(function (c) { return R[c][0]; })), ui = join(under);
        liftSteps(m, pt).forEach(function (st) { var x = /塗装/.test(st) ? pi : ui; if (x) out[pt + '・' + st] = x; });
      });
      if (R[m]) out['完組'] = R[m][0];
      info[m] = out;
    });
    /* 紐付け表（PROC_MAP）の行。手順が2つある品目は、工程名のことばに合う手順の№を出す（無ければ1つ目） */
    var mapped = {};
    Object.keys(PROC_MAP).forEach(function (it) {
      mapped[it] = {};
      Object.keys(PROC_MAP[it]).forEach(function (pn) {
        var code = PROC_MAP[it][pn], steps = R[code] || [];
        var st = steps.filter(function (x) { return PROC_WORD[pn] && PROC_WORD[pn].test(String(x.proc).normalize('NFKC')); })[0] || steps[0] || { item: '', no: '', proc: '', io: '' };
        var codes = [code], names = [st.item], v = v27Of(code);
        if (R[v]) { codes.push(v); names.push(R[v][0].item); }
        mapped[it][pn] = { code: codes.join('／'), item: names.join('／'), no: st.no, proc: st.proc, io: st.io, note: PROC_NOTE[pn] || '' };
      });
    });
    info._map = mapped;
    return info;
  }
  /* 計画表の品目名（DX など）と工程名から { code, item, no, proc, io } を返す。無ければ null */
  function procInfoOf(info, item, proc) {
    if (!info) return null;
    if (isShibori(proc)) { var a = procInfoOf1(info, item, proc); return a || procInfoOf1(info, item, otherShibori(proc)); }   // 絞りは入荷・内作どちらでも同じ品目
    return procInfoOf1(info, item, proc);
  }
  function procInfoOf1(info, item, proc) {
    if (info._map && info._map[item] && info._map[item][proc]) return info._map[item][proc];
    var fn = PROC_ITEM_OF[item] || item; Object.keys(FRAME_ITEM_OF).forEach(function (k) { if (FRAME_ITEM_OF[k] === item) fn = k; });
    return (info[fn] && info[fn][proc]) || null;
  }

  function frameOfCode(code) {
    var c = String(code || '').trim().replace(/V$/i, '');
    if (FRAME_CODES[c]) return FRAME_CODES[c];
    var m = /^(.+)\/(E|T|TEL)$/.exec(String(code || '').trim());          // リフト・レベラーの /E（輸出）・/T（特）は元の型式
    if (m && LIFT_MODELS[m[1]]) return m[1];
    var j = /^(.+)J$/.exec(c);                                               // ダンディレベラーのジャバラ付き（UDLV15J など）も元の型式で数える（2026/12/11 花岡専務）
    if (j && LIFT_MODELS[j[1]]) return j[1];
    return null;
  }
  /* CSV の文字列 → 行（配列）の配列。タブ区切りかカンマ区切りかは見出しで決める。"" で囲んだ値も読む */
  function parseCsv(text) {
    text = String(text).replace(/^﻿/, '');
    var first = text.slice(0, text.indexOf('\n') > 0 ? text.indexOf('\n') : text.length);
    var sep = first.split('\t').length > first.split(',').length ? '\t' : ',';
    var rows = [], row = [], cur = '', q = false;
    for (var i = 0; i < text.length; i++) {
      var ch = text.charAt(i);
      if (q) { if (ch === '"') { if (text.charAt(i + 1) === '"') { cur += '"'; i++; } else q = false; } else cur += ch; continue; }
      if (ch === '"') { q = true; continue; }
      if (ch === sep) { row.push(cur); cur = ''; continue; }
      if (ch === '\n' || ch === '\r') { if (ch === '\r' && text.charAt(i + 1) === '\n') i++; row.push(cur); rows.push(row); row = []; cur = ''; continue; }
      cur += ch;
    }
    if (cur !== '' || row.length) { row.push(cur); rows.push(row); }
    return rows;
  }
  function ymdStr(s) { return ymd(String(s || '').replace(/\//g, '')) || ymd(s); }
  /* 構成マスタ.csv → { 親: { 子: 取数 } }。FUJIN（build_plan_ledger.py）と同じ除外：ダミー・展開ストップ・製番別・使用禁止・失効 */
  function parseBom(text, today) {
    var rows = parseCsv(text);
    if (!rows.length) return {};
    var hd = rows[0].map(function (h) { return String(h).replace(/[\s　]/g, ''); });
    var ix = function (n) { return hd.indexOf(n); };
    var iP = ix('親品目ｺｰﾄﾞ'), iC = ix('子品目ｺｰﾄﾞ'), iD = ix('ﾀﾞﾐｰ構成区分'), iS = ix('展開ｽﾄｯﾌﾟ区分'), iSb = ix('製番'),
        iF = ix('使用禁止日'), iX = ix('失効日'), iN = ix('取数(分子)'), iM = ix('取数(分母)');
    if (iP < 0 || iC < 0) throw new Error('構成マスタの見出し（親品目ｺｰﾄﾞ・子品目ｺｰﾄﾞ）が見つかりません');
    var t = day0(today || new Date()), bom = {};
    var v = function (r, k) { return k >= 0 ? String(r[k] == null ? '' : r[k]).trim() : ''; };
    for (var r = 1; r < rows.length; r++) {
      var R = rows[r], pa = v(R, iP), ch = v(R, iC);
      if (!pa || !ch) continue;
      if (bom[pa] && ch in bom[pa]) continue;
      if (['', '0'].indexOf(v(R, iD)) < 0 || ['', '0'].indexOf(v(R, iS)) < 0) continue;
      var sb = v(R, iSb); if (sb && ['0', '000000000000', '0000000000-00'].indexOf(sb) < 0) continue;
      var fb = ymdStr(v(R, iF)); if (fb && fb <= t) continue;
      var ex = ymdStr(v(R, iX)); if (ex && ex < t) continue;
      var n = num(v(R, iN)) || 0, d = num(v(R, iM)) || 1;
      if (n <= 0) continue;
      (bom[pa] = bom[pa] || {})[ch] = n / d;
    }
    return bom;
  }
  /* 品目（完成品）1 台に、どのフレームが何枚入るか */
  function framesOf(code, bom, memo, depth) {
    memo = memo || {}; depth = depth || 0;
    if (memo[code]) return memo[code];
    var out = {}, f = frameOfCode(code);
    if (f) { out[f] = 1; return (memo[code] = out); }
    if (depth > 12) return out;
    memo[code] = out;                                    // 構成が輪になっていても止まるように
    var ch = bom[code];
    if (!ch && code.indexOf('/') > 0 && !LIFT_MODELS[code.split('/')[0]]) { ch = {}; ch[code.split('/')[0]] = 1; }   // リフトの /SW・/PART は元の型式で数えない   // 末尾の /T などは元の型式で数える
    if (ch) Object.keys(ch).forEach(function (c) {
      var sub = framesOf(c, bom, memo, depth + 1);
      Object.keys(sub).forEach(function (k) { out[k] = (out[k] || 0) + sub[k] * ch[c]; });
    });
    return out;
  }
  /* 注残の一覧・出荷実績の一覧（フレーム枚数に直したもの）
     ・注残：item_history.json（FUJIN・1 日 2 回）の未完納の受注
     ・出荷実績：ship_index.json（RPA 専用機・日中は毎時）の出荷明細。無ければ item_history.json の売上
     item_history.json を作った日（as_of）以降に出荷された分は、注残からも引く（注残の更新が出荷より遅れる間に、二重に引かないように） */
  /* 拠点間移動（工場 → 本社・大阪支店・名古屋）。SMILE では社内の得意先への売上として入る（2026-12-07 花岡専務）。
     ・移動した日に、工場のフレームを使ったとして数える（品目コードが「IDO」のときは品名の頭から型式を読む）
     ・同時にその型式の「本社などの持ち分」を覚え、あとでその型式を売ったとき（出荷・注残）は持ち分から先に引く（二重に引かない）
     ・デモ機・貸出の移動は数えない（品名に「デモ」「貸出」など） */
  var INTERNAL_CUST = /^99[123]000$/;
  var DEMO_RE = /デモ|DEMO|貸出|貸し出|カシダシ|ｶｼﾀﾞｼ|ﾃﾞﾓ/i;
  function moveModel(code, name, bom, memo) {
    if (code !== 'IDO') return Object.keys(framesOf(code, bom, memo)).length ? code : null;
    var tok = String(name || '').normalize('NFKC').split(/[(（【\s　]/)[0].trim();
    if (!tok) return null;
    var cands = [tok, 'U' + tok];
    for (var i = 0; i < cands.length; i++) if (Object.keys(framesOf(cands[i], bom, memo)).length) return cands[i];
    return null;
  }
  function ordersFromHistory(hist, bom, shipIdx) {
    var memo = {}, orders = [], ships = [], since = {}, pool = {};
    var asOf = hist && hist.as_of ? ymdStr(hist.as_of) : null;
    var takePool = function (code, q) {
      var keys = [code, code.split('/')[0]], took = 0;
      keys.forEach(function (k) { if (took < q && pool[k] > 0) { var t = Math.min(q - took, pool[k]); pool[k] -= t; took += t; } });
      return took;
    };
    if (shipIdx && shipIdx.ships) {
      shipIdx.ships.slice().sort(function (a, b) { return String(a.date).localeCompare(String(b.date)); }).forEach(function (sh) {
        var d = ymdStr(sh.date); if (!d) return;
        var internal = INTERNAL_CUST.test(String(sh.cust || ''));
        (sh.lines || []).forEach(function (l) {
          var code = String(l[0] || '').trim(), q = num(l[2]) || 0, jn = jno(l[3] || sh.juchu);
          if (!code || !q) return;
          if (asOf && d >= asOf && jn) since[jn + '|' + code] = (since[jn + '|' + code] || 0) + q;
          if (internal) {
            if (DEMO_RE.test(String(l[1] || ''))) return;          // デモ機・貸出は数えない
            var mm = moveModel(code, l[1], bom, memo); if (!mm) return;
            pool[mm] = (pool[mm] || 0) + q;
            var fm = framesOf(mm, bom, memo);
            Object.keys(fm).forEach(function (f) {
              ships.push({ frame: f, ship: d, model: mm, cust: (sh.custName || '本社') + 'へ移動', no: jn, qty: q, per: fm[f], need: q * fm[f], note: '拠点間移動' });
            });
            return;
          }
          var fr = framesOf(code, bom, memo);
          if (!Object.keys(fr).length) return;
          var took = takePool(code, q), q2 = q - took;                // 本社などに移動済みの分から売った（もう引いてある）
          if (q2 <= 0) return;
          Object.keys(fr).forEach(function (f) {
            ships.push({ frame: f, ship: d, model: code, cust: sh.custName || sh.cust || '', no: jn, qty: q2, per: fr[f], need: q2 * fr[f], note: took ? '移動済み ' + took + ' 台を除く' : '' });
          });
        });
      });
    } else {
      var items = (hist && hist.items) || {};
      Object.keys(items).forEach(function (code) {
        var fr = framesOf(code, bom, memo), fs = Object.keys(fr);
        if (!fs.length) return;
        (items[code].sales || []).forEach(function (x) {
          var q = num(x.qty) || 0; if (!q) return;
          fs.forEach(function (f) { ships.push({ frame: f, ship: ymdStr(x.date), model: code, cust: x.customer || '', no: x.sales_no || '', qty: q, per: fr[f], need: q * fr[f], note: '' }); });
        });
      });
    }
    var det = (hist && hist.sales_order_details) || {};
    /* 注残も、本社などの持ち分が残っていれば先に引く（出荷日の早い順） */
    var detKeys = Object.keys(det).sort(function (a, b) {
      var ha = det[a].header || {}, hb = det[b].header || {};
      return String(ha.shipment_date || ha.due_date || '').localeCompare(String(hb.shipment_date || hb.due_date || ''));
    });
    detKeys.forEach(function (no) {
      var h = det[no].header || {};
      var ship = ymdStr(h.shipment_date) || ymdStr(h.due_date);
      (det[no].lines || []).forEach(function (l) {
        var code = String(l.code || '').trim();
        var rem = num(l.remaining_qty); if (rem == null) rem = (num(l.qty) || 0) - (num(l.sold_qty) || 0);
        var k = jno(no) + '|' + code, gone = Math.min(rem, since[k] || 0);
        if (gone > 0) { since[k] -= gone; rem -= gone; }
        if (!(rem > 0) || !code) return;
        var fr = framesOf(code, bom, memo);
        if (Object.keys(fr).length) { var tk = takePool(code, rem); rem -= tk; if (!(rem > 0)) return; }
        Object.keys(fr).forEach(function (f) {
          orders.push({ frame: f, ship: ship, prep: !!(ship && useDays(code, f)), use: null, model: code, name: l.name || '', cust: h.customer_alias || h.customer_name || '',
                        no: String(no), qty: rem, per: fr[f], need: rem * fr[f], note: '', od: ymdStr(h.order_date), due: ymdStr(h.due_date) });
        });
      });
    });
    return { orders: orders, ships: ships };
  }
  /* 引き当ての表を作る。frameList＝[{ name, start(Date), stock }]、kanri＝管理表、today */
  function buildAlloc(kanri, frameList, data, today) {
    var dates = kanri.dates, N = dates.length, T = todayIndex(dates, today), t0 = day0(today).getTime();
    var last = dates[N - 1], nm = new Date(last.getFullYear(), last.getMonth() + 1, 1);
    var afterLabel = (nm.getMonth() + 1) + '月以降';
    var dIdx = {}; dates.forEach(function (d, i) { dIdx[isoDay(d)] = i; });
    var frames = {}, order = [];
    frameList.forEach(function (fl) {
      var name = fl.name, item = FRAME_ITEM_OF[name] || name;
      var mk = new Array(N).fill(0), used = new Array(N).fill(0), ord = new Array(N).fill(0), ordAfter = 0, late = 0, ahead = 0;
      kanri.rows.forEach(function (r) {
        if (fl.noMake) return;   // 輸入品の在庫（フレーム＋完成品の合計）で見るものは、完組を足さない（組むだけで数は増えない）
        if (r.item !== item || r.proc !== finalProc(item)) return;
        for (var i = 0; i < N; i++) { var a = r.act[i], p = r.plan[i]; mk[i] += i < T ? (a || 0) : (a != null ? a : (p || 0)); }
        /* 先に作った分（昨日までの実績−計画が＋）は、先の計画からその分を引く。
           工場は計画を触らない運用（遅れも先行も実績だけで直す）なので、引かないと二重に数える。遅れ（−）は足さない（作るまで数えない） */
        var sur = 0, rc = r.rec || [];
        for (i = 0; i < T && i < N; i++) sur += (r.act[i] || 0) - ((r.plan[i] || 0) - (rc[i] || 0));   // 元の計画に対する先行・遅れ
        for (i = T; i < N; i++) sur += rc[i] || 0;                                                       // 先の挽回分（−は先行分を工場が減らした分）で相殺
        ahead += Math.max(0, sur);
        for (i = T; i < N && sur > 0; i++) { if (r.act[i] != null) continue; var cut = Math.min(sur, r.plan[i] || 0); mk[i] -= cut; sur -= cut; }
      });
      (fl.inbound || []).forEach(function (x) {   // 輸入品の入荷予定（発注済み）。入荷の日の翌日から使える。過ぎているのにまだ入っていないものは今日
        var i = x.date ? dIdx[isoDay(x.date)] : null;
        if (i == null) i = !x.date || x.date.getTime() < dates[0].getTime() || x.date.getTime() < t0 ? T : null;
        if (i != null && i < T) i = T;
        if (i != null && i < N) mk[i] += x.qty;
      });
      data.ships.forEach(function (x) { if (x.frame !== name || !x.ship) return; var i = dIdx[isoDay(x.ship)]; if (i != null && i <= T) used[i] += x.need; });
      var start = fl.start ? day0(fl.start) : dates[0], s0 = dIdx[isoDay(start)];
      if (s0 == null) s0 = start.getTime() < dates[0].getTime() ? 0 : N;
      /* 完成した日（最後の工程の数がある日）。その翌日から出荷に使える */
      var mkDays = []; for (var q = 0; q < N; q++) if (mk[q] > 0) mkDays.push(q);
      data.orders.forEach(function (o) {
        if (o.frame !== name) return;
        o.use = null;
        var i, si;
        /* AB・GB・AST・特注（/T）：ふつうの注残は出荷日の1つ前の完成から使うが、これは「2つ前の完成」から使う（取っておいて準備する）。
           2つ前の完成の翌日に引き当てる。その日が過ぎていれば今日。表の中に2つ前の完成が無ければ、起点の日（起点在庫）から（2026/12/9 花岡専務。前は出荷の1〜2週間前の日で引いていた）
           遅れ（出荷予定日を過ぎた注残）は今までどおり出荷日で見る */
        if (o.prep && o.ship && o.ship.getTime() >= t0) {
          si = dIdx[isoDay(o.ship)]; if (si == null) si = o.ship.getTime() < dates[0].getTime() ? 0 : N;
          var before = mkDays.filter(function (j) { return j < si; });
          i = before.length >= 2 ? before[before.length - 2] + 1 : Math.min(si, Math.max(s0, 0));
          if (i < T) i = T;
          if (i >= N) { ordAfter += o.need; return; }
          if (i < si) o.use = dates[i];                                   // 出荷より前に使う日（一覧の備考に出す）
          ord[i] += o.need;
          return;
        }
        var d = o.ship;
        if (!d) i = T; else if (d.getTime() < dates[0].getTime()) i = 0; else { i = dIdx[isoDay(d)]; if (i == null) { ordAfter += o.need; return; } }
        ord[i] += o.need;
        if (o.ship && o.ship.getTime() < t0) late += o.need;
      });
      /* 全周ゴムが終わった日は出荷に使えない。翌日から使える（av＝その日に使える完成数）。表の最後の日の完成は「以降」に回す。
         起点の日は足さない（起点在庫＝起点の日の朝の実棚＝前の日の完成はもう入っている） */
      var av = new Array(N).fill(0); for (var j = 0; j < N - 1; j++) av[j + 1] = mk[j];
      var lastMk = N ? mk[N - 1] : 0;
      var lateAt = Math.max(T, s0), stock = new Array(N).fill(null), s = null;
      for (var i = 0; i < N; i++) {
        if (i < s0) continue;
        if (i === s0) s = fl.stock || 0;
        s += (i === s0 ? 0 : av[i]) - (i <= T ? used[i] : 0) - (i >= T ? ord[i] : 0) - (i === lateAt ? late : 0);   // 今日は、もう出た分と今日の注残の両方を引く
        stock[i] = s;
      }
      var stockAfter = s == null ? null : s + lastMk - ordAfter, atp = new Array(N).fill(null), mn = stockAfter == null ? Infinity : stockAfter;
      for (i = N - 1; i >= 0; i--) { if (stock[i] != null) mn = Math.min(mn, stock[i]); if (i >= T && stock[i] != null) atp[i] = mn; }
      frames[name] = { name: name, start: start, stock0: fl.stock == null ? null : fl.stock, ahead: ahead, imp: !!fl.noMake, make: mk, avail: av, used: used, order: ord, stock: stock, atp: atp,
                       after: { label: afterLabel, order: ordAfter, stock: stockAfter, atp: stockAfter } };
      order.push(name);
    });
    var models = {};
    data.orders.forEach(function (o) {
      var k = norm(o.model), m = models[k];
      if (!m) m = models[k] = { model: o.model, frame: o.frame, per: o.per, frames: [] };
      if (!m.frames.some(function (x) { return x.frame === o.frame; })) m.frames.push({ frame: o.frame, per: o.per });
    });
    return { dates: dates, frames: frames, frameOrder: order, orders: data.orders.filter(function (o) { return frames[o.frame]; }),
             ships: data.ships.filter(function (o) { return frames[o.frame]; }), models: models };
  }
  /* frame_stock.json → [{ name, start, stock }]  */
  function parseStockCfg(j) {
    return ((j && j.frames) || []).map(function (f) { return { name: String(f.name), start: ymdStr(f.start) || xlDate(f.start), stock: num(f.stock) }; });
  }

  /* ============================================================
     見本データ（架空）。サインインせずに画面の動きを見るため。実在の型式・客先は使わない
     ============================================================ */
  function sample(today) {
    var t = day0(today), dates = [], i;
    var start = new Date(t.getFullYear(), t.getMonth(), 1);
    for (i = 0; i < 120; i++) dates.push(new Date(start.getFullYear(), start.getMonth(), start.getDate() + i));
    var T = todayIndex(dates, t);
    function frame(name, stock0, perDay, orderEvery, orderQty, shortAt) {
      var make = [], used = [], order = [], stock = [], atp = [], s = stock0;
      for (var j = 0; j < dates.length; j++) {
        var w = dates[j].getDay(), work = w !== 0 && w !== 6;
        var mk = work ? (shortAt && j > T + shortAt && j < T + shortAt + 10 ? 0 : perDay) : 0;
        var od = j >= T && work && (j % orderEvery === 0) ? orderQty : 0;
        var us = j < T && work ? Math.round(perDay * 0.8) : 0;
        make.push(mk); used.push(us); order.push(od);
        s = s + mk - (j < T ? us : od); stock.push(s);
      }
      var mn = Infinity;
      for (j = dates.length - 1; j >= 0; j--) { mn = Math.min(mn, stock[j]); atp[j] = j < T ? null : mn; }
      return { name: name, start: dates[0], stock0: stock0, make: make, used: used, order: order, stock: stock, atp: atp,
               after: { label: 'それ以降', order: 0, stock: stock[stock.length - 1], atp: stock[stock.length - 1] } };
    }
    var FR = {
      dates: dates, frameOrder: ['フレームA', 'フレームB'],
      frames: { 'フレームA': frame('フレームA', 40, 12, 3, 30, 0), 'フレームB': frame('フレームB', 5, 4, 4, 14, 6) },
      orders: [], models: {}, note: '見本データ（架空）'
    };
    var custs = ['見本商事', '例示物流', '架空運輸', 'サンプル空港サービス'];
    var mods = [['SAMPLE-100', 'フレームA', 1], ['SAMPLE-200', 'フレームA', 1], ['SAMPLE-300', 'フレームB', 2]];
    for (i = 0; i < 14; i++) {
      var m = mods[i % 3], q = 3 + (i * 7) % 12;
      FR.orders.push({ frame: m[1], ship: dates[Math.min(dates.length - 1, T + 2 + i * 3)], model: m[0], cust: custs[i % 4],
                       no: String(900100 + i), qty: q, per: m[2], need: q * m[2], note: '' });
    }
    mods.forEach(function (m) { FR.models[norm(m[0])] = { model: m[0], frame: m[1], per: m[2], frames: [{ frame: m[1], per: m[2] }] }; });
    /* 出荷実績（売上）の見本 */
    FR.ships = [];
    ['フレームA', 'フレームB'].forEach(function (nm) {
      FR.frames[nm].used.forEach(function (u, j) { if (u) FR.ships.push({ frame: nm, ship: dates[j], model: nm === 'フレームA' ? 'SAMPLE-100' : 'SAMPLE-300', cust: custs[j % 4], no: String(800000 + j), qty: u, per: 1, need: u, note: '' }); });
    });
    /* 期限切れの注残（出荷予定日を過ぎてまだ出ていない）を 1 件 */
    var late = Math.max(0, T - 3);
    FR.frames['フレームB'].order[late] = 4;
    FR.orders.push({ frame: 'フレームB', ship: dates[late], model: 'SAMPLE-300', cust: '見本商事', no: '900199', qty: 2, per: 2, need: 4, note: '' });
    /* 管理表（工程ごとの計画・実績）の見本 */
    var procs = ['絞り(入荷)', 'スポット', '鍍金出し', '鍍金戻り', '全周ゴム'], krows = [];
    ['フレームA', 'フレームB'].forEach(function (nm, fi) {
      procs.forEach(function (pr, pi) {
        var plan = [], act = [];
        for (var j = 0; j < dates.length; j++) {
          var w = dates[j].getDay(), work = w !== 0 && w !== 6, p = work && (j + pi + fi) % 3 === 0 ? 10 + 5 * fi : null;
          plan.push(p);
          act.push(j < T && p ? (j % 7 === 0 ? null : j % 5 === 0 ? p - 3 : p) : null);
        }
        krows.push({ item: nm, proc: pr, note: '', plan: plan, act: act, row: 0 });
      });
    });
    FR.kanri = { dates: dates, rows: krows, items: ['フレームA', 'フレームB'] };
    FR.hol = null;

    var PLd = [];
    for (i = -14; i < 100; i++) PLd.push(isoDay(new Date(t.getFullYear(), t.getMonth(), t.getDate() + i)));
    var PT = 14;
    function item(code, name, kind, stock, plans, reqs) {
      var ev = [];
      plans.forEach(function (p) { ev.push([PT + p[0], 'plan', p[1], { firm: true, done: 0 }]); });
      reqs.forEach(function (p) { ev.push([PT + p[0], 'req', p[1], { p: p[2] }]); });
      FR.orders.forEach(function (o) {
        var useH = { 'SAMPLE-100': 1, 'SAMPLE-200': 1 };
        if (o.model && (kind !== 'handle' || useH[o.model])) {
          var per = kind === 'caster' ? 4 : 1, k = Math.round((o.ship - t) / 864e5);
          if (k >= 0 && k < 100) ev.push([PT + k, 'ord', o.qty * per, { p: o.model, c: o.cust, no: o.no, q: o.qty, per: per }]);
        }
      });
      return { code: code, name: name, kind: kind, stock: stock, ev: ev };
    }
    var PL = {
      asOf: isoDay(t), stockAsOf: isoDay(t), dates: PLd, today: PT,
      items: {
        'S-H01': item('S-H01', '見本ハンドル H1', 'handle', 25, [[5, 20], [20, 20], [40, 20]], [[3, 15], [12, 15], [30, 15], [50, 15]]),
        'S-C01': item('S-C01', '見本キャスター 自在', 'caster', 120, [[10, 200]], [[2, 60], [15, 80], [35, 80]]),
        'S-C02': item('S-C02', '見本キャスター 固定', 'caster', 30, [[25, 100]], [[4, 20], [18, 30]])
      },
      models: {
        'SAMPLE-100': { name: '見本台車 100', lt: 2, parts: [['S-H01', 1, 'handle'], ['S-C01', 4, 'caster']] },
        'SAMPLE-200': { name: '見本台車 200', lt: 3, parts: [['S-H01', 1, 'handle'], ['S-C01', 2, 'caster'], ['S-C02', 2, 'caster']] },
        'SAMPLE-300': { name: '見本台車 300', lt: 3, parts: [['S-C02', 4, 'caster']] }
      }
    };
    return { FR: FR, PL: PL };
  }

  /* ============================================================
     受注入力日・納期（Excel の注残には無いので、SMILE の 受注明細出力.csv から受注№で引く）
     ファイルは大きい（約90MB）ので全部は読まない。新しい受注ほど後ろにあるので、後ろから 8MB ずつ読み、
     要る受注№が全部見つかったらやめる（最大 48MB）。支払管理（ap_smile.js の juchuLookup）と同じ読み方。
     bytes(a, b)：ファイルの a〜b バイト目を Uint8Array で返す関数。size：ファイルの大きさ
     ============================================================ */
  function jno(s) { return String(s == null ? '' : s).replace(/"/g, '').trim().replace(/^0+/, ''); }
  function ymd(s) {
    s = String(s || '').replace(/"/g, '').trim();
    var m = s.match(/^(\d{4})[\/\-]?(\d{1,2})[\/\-]?(\d{1,2})$/);
    if (!m || s === '00000000' || s === '99999999') return null;
    return new Date(+m[1], +m[2] - 1, +m[3]);
  }
  async function juchuDates(bytes, size, nos, cache) {
    var need = new Set(Array.from(nos).map(jno).filter(function (n) { return n && !(n in cache); }));
    if (!need.size || !size) return cache;
    var h0 = await bytes(0, Math.min(size - 1, 65535)), bom = h0[0] === 0xEF && h0[1] === 0xBB && h0[2] === 0xBF;
    var enc = bom || new TextDecoder('utf-8').decode(h0.slice(0, 60000)).indexOf('\uFFFD') < 0 ? 'utf-8' : 'shift_jis';
    var cell = function (x) { return String(x || '').replace(/^\uFEFF/, '').replace(/^"|"$/g, '').trim(); };
    var hd = new TextDecoder(enc).decode(h0).split(/\r?\n/)[0].split('\t').map(cell);
    var pick = function (names) { for (var i = 0; i < names.length; i++) { var k = hd.indexOf(names[i]); if (k >= 0) return k; } return -1; };
    var iNo = pick(['受注№', '受注No', '受注NO']), iD = pick(['受注日付', '受注日']), iDue = pick(['納期', '受注納期']);
    if (iNo < 0) return cache;
    var CH = 8 * 1024 * 1024, OV = 65536, end = size - 1;
    for (var k = 0; k < 6 && end > 0 && need.size; k++) {
      var start = Math.max(0, end - CH + 1);
      var ls = new TextDecoder(enc).decode(await bytes(start, Math.min(size - 1, end + OV))).split(/\r?\n/);
      if (start > 0) ls.shift();
      ls.forEach(function (l) {
        var c = l.split('\t'), n = jno(c[iNo]);
        if (n && need.has(n)) { cache[n] = { od: iD >= 0 ? ymd(c[iD]) : null, due: iDue >= 0 ? ymd(c[iDue]) : null }; need.delete(n); }
      });
      end = start - 1;
    }
    need.forEach(function (n) { cache[n] = null; });
    return cache;
  }

  return { norm: norm, jno: jno, ymd: ymd, juchuDates: juchuDates, xlDate: xlDate, isoDay: isoDay, fromIso: fromIso, addBizDays: addBizDays, fromSheetJS: fromSheetJS,
           parseWorkbook: parseWorkbook, todayIndex: todayIndex, frameInfo: frameInfo, frameEarliest: frameEarliest,
           frameShort: frameShort, plCalc: plCalc, plEarliest: plEarliest, plOrders: plOrders, modelList: modelList, answer: answer, sample: sample,
           parseKanri: parseKanri, parseHolidays: parseHolidays, isOff: isOff, itemGroup: itemGroup, frameInGroup: frameInGroup,
           kanriCalc: kanriCalc, actState: actState, holidaysFromEvents: holidaysFromEvents, parsePlanCell: parsePlanCell, planText: planText, kanriToJson: kanriToJson, kanriFromJson: kanriFromJson,
           parseCsv: parseCsv, parseBom: parseBom, framesOf: framesOf, ordersFromHistory: ordersFromHistory, buildAlloc: buildAlloc, parseStockCfg: parseStockCfg,
           FRAME_CODES: FRAME_CODES, BUFFER: BUFFER, flowCheck: flowCheck, newSplit: newSplit, isShibori: isShibori, otherShibori: otherShibori, isPrep: isPrep, isToku: isToku, useDays: useDays, TOKU_DAYS: TOKU_DAYS, PREP_BIZ: PREP_BIZ, PREP_DAYS: PREP_DAYS, LIFT_MODELS: LIFT_MODELS, flowOf: flowOf, defaultIo: defaultIo, stockPart: stockPart, factoryOf: factoryOf, FRAME_ITEM_OF: FRAME_ITEM_OF, KLAB: KLAB, PROCS_OF: PROCS_OF, finalProc: finalProc, finalProcOf: finalProcOf, alignProcs: alignProcs, buildProcInfo: buildProcInfo, procInfoOf: procInfoOf, PROC_MAP: PROC_MAP };
});
