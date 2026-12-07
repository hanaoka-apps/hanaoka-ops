/* ============================================================
   輸入品の発注計画（import_planning.html）の計算部分
   ------------------------------------------------------------
   画面に依存しない計算だけをここに置く（テスト：tests/test_import_planning_core.cjs）。
   ・売上・注残は Sales HUB と同じ SharedMasters の dashboard_facts.json から読む
     （rows＝売上、order_rows＝受注。列の位置は regenerate_facts.py と同じ）
   ・発注・入荷・現在庫は SMILE の CSV（確定済_購買発注一覧／受入明細出力／有効在庫一覧表）から読む
   ・製品の設定（品目コード・原価の版・発注点など）は SharedMasters の import_planning.json。
     リポジトリは公開なので、実際の値はここに入れない（sample/ に架空の見本だけ置く）
   ・このファイルは読むだけ。SharedMasters も SharePoint も書き換えない
   ============================================================ */
(function (root) {
  'use strict';
  var IP = {};

  /* ---------- 文字・日付 ---------- */
  IP.nk = function (s) { return String(s == null ? '' : s).normalize('NFKC').replace(/﻿/g, '').trim(); };
  IP.num = function (s) {
    var t = IP.nk(s).replace(/,/g, '');
    if (t === '' || t === '-') return 0;
    var n = Number(t);
    return isFinite(n) ? n : 0;
  };
  // 20261201 / 2026/12/1 / 2026-12-01 / Date → {y,m,d}。読めなければ null
  IP.parseDate = function (v) {
    if (v == null || v === '') return null;
    if (v instanceof Date) return isNaN(v) ? null : { y: v.getFullYear(), m: v.getMonth() + 1, d: v.getDate() };
    var t = IP.nk(v);
    var m = /^(\d{4})(\d{2})(\d{2})$/.exec(t) || /^(\d{4})[\/\-.](\d{1,2})[\/\-.](\d{1,2})/.exec(t);
    if (!m) return null;
    var y = +m[1], mo = +m[2], d = +m[3];
    if (mo < 1 || mo > 12 || d < 1 || d > 31) return null;
    return { y: y, m: mo, d: d };
  };
  /* 「SHIPPING DATE:1.12.2026」「Shipment date: December 25, 2026」「shippingdate:1st April,2027」など、書き方がばらばらな出荷日のメモから日付を取る */
  var MON = { jan: 1, feb: 2, mar: 3, apr: 4, may: 5, jun: 6, jul: 7, aug: 8, sep: 9, oct: 10, nov: 11, dec: 12 };
  IP.parseShipMemo = function (text) {
    var t = IP.nk(text || '').toLowerCase(), m;
    if (!t) return null;
    if ((m = /(\d{1,2})[.\/\-](\d{1,2})[.\/\-](20\d\d)/.exec(t))) { var d1 = +m[1], mo1 = +m[2]; if (mo1 >= 1 && mo1 <= 12 && d1 >= 1 && d1 <= 31) return { y: +m[3], m: mo1, d: d1 }; }
    var ym = /(20\d\d)/.exec(t), mm = /(jan|feb|mar|apr|may|jun|jul|aug|sep|oct|nov|dec)[a-z]*/.exec(t);
    if (!ym || !mm) return null;
    var rest = t.replace(ym[1], ' '), dm = /(\d{1,2})/.exec(rest);
    return { y: +ym[1], m: MON[mm[1]], d: dm ? +dm[1] : 1 };
  };
  IP.ymOf = function (dt) { return dt ? dt.y * 100 + dt.m : 0; };
  IP.addMonths = function (ym, n) {
    var y = Math.floor(ym / 100), m = ym % 100 - 1 + n;
    y += Math.floor(m / 12); m = ((m % 12) + 12) % 12;
    return y * 100 + m + 1;
  };
  IP.ymLabel = function (ym) { return Math.floor(ym / 100) + '/' + String(ym % 100).padStart(2, '0'); };
  IP.dateLabel = function (dt) { return dt ? dt.y + '/' + String(dt.m).padStart(2, '0') + '/' + String(dt.d).padStart(2, '0') : ''; };
  IP.todayJst = function (now) {
    var t = new Date((now || new Date()).getTime() + 9 * 3600 * 1000);   // JST
    return { y: t.getUTCFullYear(), m: t.getUTCMonth() + 1, d: t.getUTCDate() };
  };
  IP.daysBetween = function (a, b) {   // b - a（日）
    return Math.round((Date.UTC(b.y, b.m - 1, b.d) - Date.UTC(a.y, a.m - 1, a.d)) / 86400000);
  };

  /* ---------- CSV ---------- */
  // 区切り（カンマ・タブ）を自動判定。引用符内の改行・区切り・"" に対応
  IP.parseCsv = function (text) {
    text = String(text || '').replace(/^﻿/, '');
    var first = text.split(/\r?\n/, 1)[0] || '';
    var delim = (first.split('\t').length > first.split(',').length) ? '\t' : ',';
    var rows = [], row = [], cur = '', q = false, i = 0, n = text.length;
    while (i < n) {
      var c = text[i];
      if (q) {
        if (c === '"') { if (text[i + 1] === '"') { cur += '"'; i += 2; continue; } q = false; i++; continue; }
        cur += c; i++; continue;
      }
      if (c === '"') { q = true; i++; continue; }
      if (c === delim) { row.push(cur); cur = ''; i++; continue; }
      if (c === '\r') { i++; continue; }
      if (c === '\n') { row.push(cur); rows.push(row); row = []; cur = ''; i++; continue; }
      cur += c; i++;
    }
    if (cur !== '' || row.length) { row.push(cur); rows.push(row); }
    return rows;
  };
  // 見出し行を探して、見出しの名前（NFKC）→値 の配列にする。headKey＝見出し行に必ずある列名
  IP.toObjects = function (rows, headKey) {
    var hi = 0;
    if (headKey) {
      hi = rows.findIndex(function (r) { return r.some(function (c) { return IP.nk(c) === headKey; }); });
      if (hi < 0) return [];
    }
    var head = (rows[hi] || []).map(IP.nk);
    var out = [];
    for (var i = hi + 1; i < rows.length; i++) {
      var r = rows[i];
      if (!r || !r.some(function (c) { return String(c).trim() !== ''; })) continue;
      var o = {};
      for (var j = 0; j < head.length; j++) if (head[j] && !(head[j] in o)) o[head[j]] = r[j] == null ? '' : String(r[j]).trim();
      out.push(o);
    }
    return out;
  };
  IP.pick = function (o) {   // 候補の列名のうち最初に値があるもの
    for (var i = 1; i < arguments.length; i++) {
      var k = IP.nk(arguments[i]);
      if (k in o && o[k] !== '') return o[k];
    }
    return '';
  };

  /* ---------- 製品 ---------- */
  IP.codeSet = function (p) {
    var s = Object.create(null);
    (p.codes || []).forEach(function (c) { s[IP.nk(c)] = true; });
    return s;
  };

  /* ---------- 売上（dashboard_facts.json の rows） ----------
     列：0=年月度 18=品目コード 19=品目名 20=数量（regenerate_facts.py の transform_sales）*/
  var S = { ym: 0, code: 18, name: 19, qty: 20 };
  IP.salesByMonth = function (rows, codes) {
    var out = {};
    for (var i = 0; i < rows.length; i++) {
      var r = rows[i];
      if (!codes[IP.nk(r[S.code])]) continue;
      var ym = +r[S.ym];
      if (!ym) continue;
      out[ym] = (out[ym] || 0) + IP.num(r[S.qty]);
    }
    return out;
  };
  IP.itemNames = function (rows, codes) {   // 品目コード→品目名（有効在庫一覧表を品目名で探すため）
    var out = {};
    for (var i = 0; i < rows.length; i++) {
      var r = rows[i], c = IP.nk(r[S.code]);
      if (codes[c] && !out[c] && IP.nk(r[S.name])) out[c] = IP.nk(r[S.name]);
    }
    return out;
  };

  /* ---------- 注残（dashboard_facts.json の order_rows） ----------
     列：18=品目コード 19=品目名 20=数量 27=納期 28=受注No 29=売上状況
     build_meta.order_status.kind … 'remain'＝受注残数 / 'flag'＝完納区分名（空＝注残・完納＝出荷済・取消）
     判定できる列がなければ usable=false（注残は出さず、画面に理由を出す）*/
  var O = { cust: 3, code: 18, name: 19, qty: 20, due: 27, no: 28, st: 29 };
  IP.openOrders = function (orderRows, codes, orderStatus) {
    var res = { usable: false, list: [], total: 0, byYm: {}, reason: '' };
    var kind = orderStatus && orderStatus.kind;
    if (kind !== 'remain' && kind !== 'flag') {
      res.reason = '受注データに「注残」を判定できる列（完納区分・受注残数）がありません。RPA専用機での再集計後に表示されます。';
      return res;
    }
    res.usable = true;
    for (var i = 0; i < orderRows.length; i++) {
      var r = orderRows[i];
      if (!codes[IP.nk(r[O.code])]) continue;
      var v = r[O.st], qty = IP.num(r[O.qty]), remain = qty;
      if (kind === 'remain') {
        if (v === '' || v == null) continue;
        remain = IP.num(v);
        if (remain <= 0) continue;
      } else {
        var t = IP.nk(v);
        if (/取消|取り消し|キャンセル/.test(t)) continue;
        if (t !== '') continue;   // 空＝注残。「完納」などは出荷済み
      }
      var due = IP.parseDate(r[O.due]);
      res.list.push({ no: IP.nk(r[O.no]), cust: IP.nk(r[O.cust]), item: IP.nk(r[O.code]), qty: remain, due: due });
      res.total += remain;
      var ym = due ? IP.ymOf(due) : 0;   // 納期なしは 0（今月扱い）
      res.byYm[ym] = (res.byYm[ym] || 0) + remain;
    }
    res.list.sort(function (a, b) { return (IP.ymOf(a.due) * 100 + (a.due ? a.due.d : 0)) - (IP.ymOf(b.due) * 100 + (b.due ? b.due.d : 0)); });
    return res;
  };

  /* ---------- 発注済み・未入荷（確定済_購買発注一覧.csv） ----------
     build_item_history.py と同じ条件：入出庫区分＝入庫、発注区分＝購買、強制完納でない、数量>0 */
  IP.openPurchases = function (objs, codes, today, backDays, supRe) {   // codes が null なら全品目。supRe があれば仕入先で絞る
    var out = [];
    for (var i = 0; i < objs.length; i++) {
      var o = objs[i];
      var nyuko = IP.pick(o, '入出庫区分');
      if (nyuko && !(nyuko.charAt(0) === '1' || nyuko.indexOf('入庫') >= 0)) continue;
      var hk = IP.pick(o, '発注区分');
      if (hk && !(hk.charAt(0) === '1' || hk.indexOf('購買') >= 0)) continue;
      var forced = IP.pick(o, '強制完納区分');
      if (forced && forced.indexOf('未完') < 0 && (forced.indexOf('完納') >= 0 || /^[12]/.test(forced))) continue;
      var code = IP.nk(IP.pick(o, '商品コード', '品目コード'));
      if (codes && !codes[code]) continue;
      if (supRe && !supRe.test(IP.pick(o, '仕入先略称', '仕入先名略称'))) continue;
      var qty = IP.num(IP.pick(o, '発注数量'));
      if (qty <= 0) continue;
      var due = IP.parseDate(IP.pick(o, '納期日'));
      if (!due) continue;
      if (today && IP.daysBetween(due, today) > (backDays == null ? 180 : backDays)) continue;   // 古い未入荷は残骸とみなす
      var amt = IP.num(IP.pick(o, '発注金額', '発注額', '金額')) || qty * IP.num(IP.pick(o, '発注単価', '単価'));
      out.push({
        amount: amt, no: IP.pick(o, '発注番号'), orderDate: IP.parseDate(IP.pick(o, '発注日')), ship: IP.parseDate(IP.pick(o, '入出荷予定日')),
        due: due, item: code, name: IP.pick(o, '品目名1', '商品名1'), qty: qty, supplier: IP.pick(o, '仕入先略称', '仕入先名略称'), orderNo: IP.pick(o, '備考'), memo: IP.pick(o, 'メモ１'), dest: IP.destOf(o), status: 'open'
      });
    }
    out.sort(function (a, b) { return IP.daysBetween(b.due, a.due); });
    return out;
  };

  /* ---------- 入荷（受入明細出力.csv） ---------- */
  IP.receipts = function (objs, codes, sinceYm, supRe) {
    var list = [], byYm = {};
    for (var i = 0; i < objs.length; i++) {
      var o = objs[i];
      var code = IP.nk(IP.pick(o, '品目コード'));
      if (codes && !codes[code]) continue;
      if (supRe && !supRe.test(IP.pick(o, '仕入先名略称', '仕入先名１'))) continue;
      var d = IP.parseDate(IP.pick(o, '伝票日付'));
      if (!d) continue;
      var ym = IP.ymOf(d);
      if (sinceYm && ym < sinceYm) continue;
      var q = IP.num(IP.pick(o, '受入数量'));
      byYm[ym] = (byYm[ym] || 0) + q;
      var amt = IP.num(IP.pick(o, '受入金額', '仕入金額', '金額')) || q * IP.num(IP.pick(o, '受入単価', '仕入単価', '単価'));
      list.push({ amount: amt, no: IP.pick(o, '発注№'), date: d, item: code, name: IP.pick(o, '品目名'), qty: q, supplier: IP.pick(o, '仕入先名略称', '仕入先名１'), status: 'received' });
    }
    list.sort(function (a, b) { return IP.daysBetween(b.date, a.date); });
    return { list: list, byYm: byYm };
  };

  /* ---------- 現在庫（有効在庫一覧表.csv。品目名で突き合わせ） ---------- */
  IP.stockByName = function (objs) {
    var m = {};
    objs.forEach(function (o) {
      var n = IP.nk(o['品目名']);
      if (n) m[n] = (m[n] || 0) + IP.num(o['現在庫数']);
    });
    return m;
  };
  IP.incomingByName = function (objs) {   // 有効在庫一覧表の「入庫予定数」（SMILEが持っている入荷予定の合計。時期は分からない）
    var m = {};
    objs.forEach(function (o) { var n = IP.nk(o['品目名']); if (n) m[n] = (m[n] || 0) + IP.num(o['入庫予定数']); });
    return m;
  };
  IP.incomingFor = function (incMap, names) {
    var sum = 0; Object.keys(names).forEach(function (c) { var n = IP.nk(names[c]); if (n in incMap) sum += incMap[n]; });
    return sum;
  };
  IP.currentStock = function (stockMap, names) {   // names: {コード:品目名}。見つからなければ null
    var sum = 0, hit = 0, miss = [];
    Object.keys(names).forEach(function (c) {
      var n = IP.nk(names[c]);
      if (n in stockMap) { sum += stockMap[n]; hit++; } else miss.push(c);
    });
    return { value: hit ? sum : null, hit: hit, miss: miss };
  };

  /* ---------- 月販・予測 ---------- */
  IP.avgMonthly = function (salesYm, curYm, n) {
    n = n || 6;
    var s = 0;
    for (var i = 1; i <= n; i++) s += Math.max(salesYm[IP.addMonths(curYm, -i)] || 0, 0);
    return Math.round(s / n);
  };
  IP.forecastFor = function (p, ym, avg) {   // 月ごとの計画があればそれ、なければ月販（設定の monthly があれば優先）
    var plan = p.plan && p.plan[IP.ymLabel(ym).replace('/', '-')];
    if (plan != null && plan !== '') return +plan;
    return p.monthly != null ? +p.monthly : avg;
  };

  /* ---------- 在庫の推移 ----------
     過去：今の在庫から逆算（前月末＝月末−入荷＋出荷）。今月：今の在庫＋入荷予定−残りの予測出荷。先の月：前月末＋入荷予定−予測出荷。
     「注残控除後」＝発注の目安。今の在庫から注残を引き、その後は入荷予定を足し、予測出荷を引く
     （予測のうち、すでに注残になっている分は二重に引かない）。*/
  IP.project = function (a) {
    var cur = a.curYm, back = a.back == null ? 6 : a.back, fwd = a.fwd == null ? 12 : a.fwd;
    var sales = a.sales || {}, rec = a.receipts || {}, poBy = a.poByYm || {}, ordBy = a.ordersByYm || {};
    var stockNow = a.stockNow;
    var fc = a.forecast;   // fc(ym)→予測出荷
    var months = [], i;
    for (i = -back; i <= fwd; i++) months.push(IP.addMonths(cur, i));
    var rowOf = {};
    months.forEach(function (ym) { rowOf[ym] = { ym: ym, kind: ym < cur ? 'past' : ym === cur ? 'cur' : 'future', sales: sales[ym] || 0, receipt: rec[ym] || 0, arrival: 0, forecast: 0, end: null, free: null, orders: 0 }; });
    // 期限切れの入荷予定・注残は今月に寄せる
    function bucket(map, ym) { var s = 0; Object.keys(map).forEach(function (k) { k = +k; if (k === ym || (ym === cur && k < cur)) s += map[k]; }); return s; }
    months.forEach(function (ym) {
      var r = rowOf[ym];
      if (ym >= cur) { r.arrival = bucket(poBy, ym); r.orders = bucket(ordBy, ym); r.forecast = fc(ym); }
    });
    if (stockNow == null) return { rows: months.map(function (m) { return rowOf[m]; }), hasStock: false, free0: null };
    // 過去を逆算
    var e = stockNow - rowOf[cur].receipt + rowOf[cur].sales;   // 先月末
    for (i = months.indexOf(cur) - 1; i >= 0; i--) {
      var r = rowOf[months[i]];
      r.end = e;
      e = e - r.receipt + r.sales;
    }
    // 今月以降
    var prev = stockNow, free = stockNow - (a.ordersTotal || 0);
    var free0 = free;
    months.forEach(function (ym) {
      var r = rowOf[ym];
      if (ym < cur) return;
      var remainFc = ym === cur ? Math.max(r.forecast - r.sales, 0) : r.forecast;
      r.end = prev + r.arrival - remainFc;
      prev = r.end;
      var fcEff = Math.max(remainFc - r.orders, 0);
      free = free + r.arrival - fcEff;
      r.free = free;
    });
    return { rows: months.map(function (m) { return rowOf[m]; }), hasStock: true, free0: free0 };
  };

  /* 発注点を切る月（注残控除後の在庫で判定）。切っていなければ null */
  IP.orderTrigger = function (proj, orderPoint) {
    if (!proj || !proj.hasStock || orderPoint == null) return null;
    for (var i = 0; i < proj.rows.length; i++) {
      var r = proj.rows[i];
      if (r.kind === 'past' || r.free == null) continue;
      if (r.free < orderPoint) return { ym: r.ym, now: r.kind === 'cur' };
    }
    return null;
  };

  /* ---------- 原価 ---------- */
  IP.freightTotal = function (freight, rate) {   // 40FT 1本あたりの諸掛（円）
    var s = 0;
    ((freight && freight.items) || []).forEach(function (it) { s += (it.usd ? it.usd * rate : 0) + (it.jpy || 0); });
    return s;
  };
  IP.landed = function (v) { return Math.round(((+v.fob || 0) * (+v.rate || 1) + (+v.freightPerUnit || 0)) * 100) / 100; };
  IP.currentCost = function (p, fx, freight) {   // 最新の仕入値を、今の社内レートと今の諸掛で試算
    var vs = p.costVersions || [];
    if (!vs.length) return null;
    var last = vs[vs.length - 1];
    var rate = p.currency === 'JPY' ? 1 : fx.rate;
    var fpu = (p.freight && p.containerQty) ? IP.freightTotal(freight, fx.rate) / p.containerQty : 0;
    return { fob: last.fob, rate: rate, freightPerUnit: Math.round(fpu * 100) / 100, landed: IP.landed({ fob: last.fob, rate: rate, freightPerUnit: fpu }) };
  };
  IP.margin = function (cost, minPrice) { return (cost == null || !minPrice) ? null : 1 - cost / minPrice; };

  /* ---------- 発注状況（発注済み未入荷＋最近の入荷） ---------- */
  /* 発注状況：オーダーNo（SMILE発注の「備考」）ごとに1行にまとめる。オーダーNoがない行（入荷済みなど）は発注番号ごと */
  /* 送り先：発注の倉庫名（仕入直送・第一工場など）＋メモ2・メモ3（「Contact: …」「西日本」など）。オーダーNoと同じ文字は除く */
  IP.destOf = function (o) {
    var parts = [IP.pick(o, '倉庫名略称', '倉庫名')], no = IP.pick(o, '備考');
    ['メモ2', 'メモ２', 'メモ3', 'メモ３'].forEach(function (k) { var v = IP.pick(o, k); if (v && v !== no && parts.indexOf(v) < 0) parts.push(v); });
    return parts.filter(function (x) { return x; }).join(' ／ ');
  };
  IP.groupOrders = function (lines) {
    var map = {}, out = [];
    lines.forEach(function (x) {
      var k = x.orderNo ? 'O' + x.orderNo : 'P' + (x.no || out.length + '_' + Math.random());
      var g = map[k];
      if (!g) { g = map[k] = { orderNo: x.orderNo || '', pos: [], orderDate: x.orderDate || null, ship: x.ship || null, due: x.due, dueMax: x.due, items: [], qty: 0, st: {}, supplier: x.supplier || '', dests: [] }; out.push(g); }
      if (x.dest && g.dests.indexOf(x.dest) < 0) g.dests.push(x.dest);
      if (x.no && g.pos.indexOf(x.no) < 0) g.pos.push(x.no);
      if (!g.orderDate && x.orderDate) g.orderDate = x.orderDate;
      if (!g.ship && x.ship) g.ship = x.ship;
      if (x.due && (!g.due || IP.daysBetween(x.due, g.due) > 0)) g.due = x.due;
      if (x.due && (!g.dueMax || IP.daysBetween(g.dueMax, x.due) > 0)) g.dueMax = x.due;
      g.items.push({ product: x.product, qty: x.qty });
      g.qty += x.qty; g.st[x.status] = 1;
    });
    out.forEach(function (g) { g.status = g.st['遅れ'] ? '遅れ' : (g.st['発注済'] ? '発注済' : '入荷済'); });
    return out;
  };
  IP.orderStatusLines = function (open, received, today, receivedDays) {
    var lines = open.map(function (x) { return x; });
    (received || []).forEach(function (x) {
      if (x.no && IP.daysBetween(x.date, today) <= (receivedDays == null ? 120 : receivedDays)) lines.push(x);
    });
    return lines;
  };

  /* ---------- 月次の仕入（入荷月で数える・商品代だけ） ----------
     items: [{ ledger:仕入項目の名前（設定の ledger）, rcv:入荷の行[], pos:未入荷の発注[], unit:金額が取れないときの商品1個の円 }]
     返り値：{ ledger: { ym: { actual:入荷済, plan:入荷予定（未入荷の発注）, total } } } */
  IP.shiireMonthly = function (items, curYm, back, fwd) {
    var res = {}, lo = IP.addMonths(curYm, -(back == null ? 1 : back)), hi = IP.addMonths(curYm, fwd == null ? 2 : fwd);
    function slot(l, ym) { res[l] = res[l] || {}; return (res[l][ym] = res[l][ym] || { actual: 0, plan: 0, total: 0 }); }
    items.forEach(function (it) {
      var l = it.ledger || 'その他', u = +it.unit || 0;
      (it.rcv || []).forEach(function (x) {
        var ym = IP.ymOf(x.date); if (ym < lo || ym > hi) return;
        slot(l, ym).actual += (x.amount || x.qty * u || 0);
      });
      (it.pos || []).forEach(function (x) {
        var ym = IP.ymOf(x.due); if (ym < lo) ym = curYm;   // 納期を過ぎた未入荷は当月に入る見込みとして数える
        if (ym > hi) return;
        slot(l, ym).plan += (x.amount || x.qty * u || 0);
      });
    });
    Object.keys(res).forEach(function (l) { Object.keys(res[l]).forEach(function (ym) { var s = res[l][ym]; s.total = s.actual + s.plan; }); });
    return res;
  };

  /* ---------- 実棚（FUJIN_棚卸入力）と帳簿（FUJIN_棚卸期間の BOOK 行）----------
     inputs:[{period,code,wh,whName,qty,canceled,at}]  books:[{period,ts,wh,code,qty}]
     期間ごとに「実棚の合計」と「同じ期間の帳簿（SMILE）の合計」を出す。帳簿は期間内で最新の取り込み分だけ使う。 */
  var whKey = function (w) { return String(w == null ? '' : w).replace(/^0+(?=\d)/, ''); };
  IP.tanaByPeriod = function (inputs, books, codes) {
    var per = Object.create(null), latestTs = Object.create(null);
    (books || []).forEach(function (b) { if (codes[IP.nk(b.code)] && (!latestTs[b.period] || b.ts > latestTs[b.period])) latestTs[b.period] = b.ts; });
    function slot(p) { return per[p] || (per[p] = { period: p, jisseki: 0, book: null, n: 0, lastAt: '', wh: Object.create(null) }); }
    function whSlot(s, w, name) { var k = whKey(w); return s.wh[k] || (s.wh[k] = { wh: w, name: name || '', jisseki: 0, book: 0, counted: false }); }
    (inputs || []).forEach(function (x) {
      if (x.canceled || !codes[IP.nk(x.code)]) return;
      var s = slot(x.period), q = +x.qty || 0; s.jisseki += q; s.n++;
      if (String(x.at || '') > s.lastAt) s.lastAt = String(x.at || '');
      var w = whSlot(s, x.wh, x.whName); w.jisseki += q; w.counted = true; if (x.whName) w.name = x.whName;
    });
    (books || []).forEach(function (b) {
      if (!codes[IP.nk(b.code)] || b.ts !== latestTs[b.period] || !per[b.period]) return;   // 実棚のない期間は対象外
      var s = per[b.period], q = +b.qty || 0; s.book = (s.book || 0) + q; whSlot(s, b.wh).book += q;
    });
    return Object.keys(per).sort().map(function (k) {
      var s = per[k]; s.diff = s.book == null ? null : s.jisseki - s.book;
      s.whList = Object.keys(s.wh).map(function (w) { var x = s.wh[w]; x.diff = x.jisseki - x.book; return x; })
        .filter(function (x) { return x.counted || x.book; }).sort(function (a, b) { return String(a.wh).localeCompare(String(b.wh)); });
      delete s.wh; return s;
    });
  };
  /* 実棚補正後の在庫＝最新の実棚 ＋（今の SMILE 在庫 − 実棚時点の帳簿）。実棚のあとの出荷・入荷は SMILE の動きをそのまま使う */
  IP.adjustedStock = function (smileNow, last) {
    if (smileNow == null || !last || last.book == null) return null;
    return last.jisseki + (smileNow - last.book);
  };

  /* ---------- 実棚起点の予想在庫（Excelの「在庫＝前月＋入荷−売上」と同じ考え方）----------
     実棚の月の翌月から今月までの入荷・売上を使う（月単位の概算。実棚の月の動きは含めない）。
     差＝いまのSMILE在庫−予想。大きいと、SMILEの在庫がずれている可能性がある。 */
  IP.expectedFromAnchor = function (anchorYm, qty, sales, rcvByYm, curYm) {
    var e = +qty || 0, n = 0, m = IP.addMonths(anchorYm, 1);
    while (m <= curYm && n < 60) { e += ((rcvByYm || {})[m] || 0) - ((sales || {})[m] || 0); m = IP.addMonths(m, 1); n++; }
    return { expected: e, months: n };
  };
  IP.driftFlag = function (expected, smile) {
    if (smile == null || expected == null) return null;
    var diff = smile - expected, th = Math.max(10, Math.abs(expected) * 0.03);
    return { diff: diff, level: Math.abs(diff) >= th * 2 ? 'big' : Math.abs(diff) >= th ? 'warn' : 'ok' };
  };

  root.ImportPlanningCore = IP;
  if (typeof module !== 'undefined' && module.exports) module.exports = IP;
})(typeof window !== 'undefined' ? window : globalThis);
