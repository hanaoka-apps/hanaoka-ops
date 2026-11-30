/* EC売上アプリ（ec_sales.html）の計算部分。画面に依存しないので Node でテストできる（tests/test_ec_sales_core.cjs）。
 *
 * 流れ：Shopify の注文CSV → 注文ごとにまとめる → 品目対応表で SMILE の品目に展開 → 出荷予定日（営業日）を決める
 *       → 人がチェックして OK → 納品先（新規のみ）→ 受注伝票 の取込ファイル（UTF-16・タブ・CRLF）を作る。
 *       入金は Shopify の入金の中身（payment_transactions）を 入金日×得意先 でまとめて入金伝票にする。
 * 決まりごとは EC取込_2026-10/引き継ぎメモ.md（ドキュメント\Claude\SMILEマニュアル一式\明細取込）にある。
 */
(function (root) {
  'use strict';
  var EC = {};

  /* ============================================================ 汎用 */
  EC.stripBom = function (t) { return t && t.charCodeAt(0) === 0xFEFF ? t.slice(1) : t; };

  // 区切り文字つきテキスト → 二次元配列（"…" で囲まれた改行・区切り文字に対応）
  EC.parseDelimited = function (text, delim) {
    text = EC.stripBom(String(text || ''));
    delim = delim || ',';
    var rows = [], row = [], cell = '', q = false, i = 0, n = text.length, c;
    while (i < n) {
      c = text[i];
      if (q) {
        if (c === '"') { if (text[i + 1] === '"') { cell += '"'; i += 2; continue; } q = false; i++; continue; }
        cell += c; i++; continue;
      }
      if (c === '"') { q = true; i++; continue; }
      if (c === delim) { row.push(cell); cell = ''; i++; continue; }
      if (c === '\r') { i++; continue; }
      if (c === '\n') { row.push(cell); rows.push(row); row = []; cell = ''; i++; continue; }
      cell += c; i++;
    }
    if (cell !== '' || row.length) { row.push(cell); rows.push(row); }
    return rows.filter(function (r) { return !(r.length === 1 && r[0] === ''); });
  };
  // 見出し行つき → オブジェクトの配列（同じ見出しが複数あるときは最初のものを使う）
  EC.parseObjects = function (text, delim) {
    var rows = EC.parseDelimited(text, delim);
    if (!rows.length) return [];
    var head = rows[0].map(function (h) { return h.trim(); });
    return rows.slice(1).map(function (r) {
      var o = {};
      head.forEach(function (h, i) { if (!(h in o)) o[h] = r[i] === undefined ? '' : r[i]; });
      return o;
    });
  };
  // SMILE の出力（受注明細出力.csv はタブ区切り）か Shopify（カンマ）かを見出し行で判定
  EC.detectDelim = function (text) {
    var first = EC.stripBom(String(text || '')).split(/\r?\n/, 1)[0] || '';
    return (first.split('\t').length > first.split(',').length) ? '\t' : ',';
  };
  EC.parseAuto = function (text) { return EC.parseObjects(text, EC.detectDelim(text)); };

  function num(v) { var n = Number(String(v == null ? '' : v).replace(/[,\s]/g, '')); return isFinite(n) ? n : 0; }
  function digits(s) { return String(s == null ? '' : s).replace(/\D/g, ''); }
  function norm(s) { return String(s == null ? '' : s).normalize('NFKC').replace(/\s+/g, ' ').trim(); }
  function pad(n, w) { var s = String(n); while (s.length < (w || 2)) s = '0' + s; return s; }

  /* ============================================================ 日付・営業日 */
  function toUTC(s) { var p = s.split('-'); return new Date(Date.UTC(+p[0], +p[1] - 1, +p[2])); }
  function fmt(d) { return d.getUTCFullYear() + '-' + pad(d.getUTCMonth() + 1) + '-' + pad(d.getUTCDate()); }
  EC.addDays = function (s, n) { var d = toUTC(s); d.setUTCDate(d.getUTCDate() + n); return fmt(d); };
  EC.weekday = function (s) { return toUTC(s).getUTCDay(); };
  EC.ymd = function (s) { return s ? s.replace(/-/g, '') : '0'; };
  function nthMonday(y, m, n) {
    var first = new Date(Date.UTC(y, m - 1, 1)).getUTCDay();
    return y + '-' + pad(m) + '-' + pad(1 + ((8 - first) % 7) + (n - 1) * 7);
  }

  // 日本の祝日（2000〜2099。2020・2021 の東京五輪による移動は扱わない＝2025年以降の運用向け）
  var holidayCache = {};
  EC.japaneseHolidays = function (y) {
    if (holidayCache[y]) return holidayCache[y];
    var k = y - 1980, base = {};
    var spring = Math.floor(20.8431 + 0.242194 * k - Math.floor(k / 4));
    var autumn = Math.floor(23.2488 + 0.242194 * k - Math.floor(k / 4));
    var P = function (m, d) { return y + '-' + pad(m) + '-' + pad(d); };
    base[P(1, 1)] = '元日'; base[nthMonday(y, 1, 2)] = '成人の日'; base[P(2, 11)] = '建国記念の日';
    base[P(2, 23)] = '天皇誕生日'; base[P(3, spring)] = '春分の日'; base[P(4, 29)] = '昭和の日';
    base[P(5, 3)] = '憲法記念日'; base[P(5, 4)] = 'みどりの日'; base[P(5, 5)] = 'こどもの日';
    base[nthMonday(y, 7, 3)] = '海の日'; base[P(8, 11)] = '山の日'; base[nthMonday(y, 9, 3)] = '敬老の日';
    base[P(9, autumn)] = '秋分の日'; base[nthMonday(y, 10, 2)] = 'スポーツの日'; base[P(11, 3)] = '文化の日';
    base[P(11, 23)] = '勤労感謝の日';
    var all = {}, d;
    Object.keys(base).forEach(function (s) { all[s] = base[s]; });
    // 日曜が祝日なら、次の祝日でない日が振替休日
    Object.keys(base).forEach(function (s) {
      if (EC.weekday(s) === 0) { d = EC.addDays(s, 1); while (all[d]) d = EC.addDays(d, 1); all[d] = '振替休日'; }
    });
    // 前後を祝日にはさまれた平日は国民の休日
    Object.keys(base).forEach(function (s) {
      var m = EC.addDays(s, 1);
      if (!all[m] && all[EC.addDays(m, 1)] && EC.weekday(m) !== 0) all[m] = '国民の休日';
    });
    holidayCache[y] = all;
    return all;
  };

  // 営業日カレンダー。closedYearly=[['12-29','01-03']]（毎年の休業期間）、closedDates=['2026-08-13',…]（その年だけの休業日）
  EC.makeCalendar = function (opt) {
    opt = opt || {};
    var yearly = opt.closedYearly || [], dates = {};
    (opt.closedDates || []).forEach(function (s) { dates[s] = 1; });
    function closed(s) {
      if (dates[s]) return true;
      var md = s.slice(5);
      return yearly.some(function (r) { return r[0] <= r[1] ? (md >= r[0] && md <= r[1]) : (md >= r[0] || md <= r[1]); });
    }
    var cal = {
      isBusinessDay: function (s) {
        var w = EC.weekday(s);
        return w !== 0 && w !== 6 && !EC.japaneseHolidays(+s.slice(0, 4))[s] && !closed(s);
      },
      onOrAfter: function (s) { while (!cal.isBusinessDay(s)) s = EC.addDays(s, 1); return s; },
      onOrBefore: function (s) { while (!cal.isBusinessDay(s)) s = EC.addDays(s, -1); return s; },
      add: function (s, n) {          // n 営業日あと（n=0 なら当日か、休みなら次の営業日）
        if (n <= 0) return cal.onOrAfter(s);
        var c = 0;
        while (c < n) { s = EC.addDays(s, 1); if (cal.isBusinessDay(s)) c++; }
        return s;
      },
      prev: function (s) { s = EC.addDays(s, -1); return cal.onOrBefore(s); }
    };
    return cal;
  };

  /* ============================================================ Shopify 注文CSV → 注文 */
  function addr(prefix, o) {
    return {
      name: (o[prefix + ' Name'] || '').trim(), company: (o[prefix + ' Company'] || '').trim(),
      zip: (o[prefix + ' Zip'] || '').replace(/^'/, '').trim(),
      province: (o[prefix + ' Province Name'] || '').trim(), city: (o[prefix + ' City'] || '').trim(),
      addr1: (o[prefix + ' Address1'] || '').trim(), addr2: (o[prefix + ' Address2'] || '').trim(),
      phone: (o[prefix + ' Phone'] || '').replace(/^'/, '').trim()
    };
  }
  // 行は注文ごとに複数行。合計（Total）が入っている行が注文の先頭行
  EC.groupShopifyOrders = function (objs) {
    var map = {}, list = [];
    objs.forEach(function (r) {
      var name = (r['Name'] || '').trim();
      if (!name) return;
      var o = map[name];
      if (!o) {
        o = map[name] = { name: name, id: name.replace(/^#/, ''), lines: [], head: false };
        list.push(o);
      }
      if (r['Total'] !== '' && r['Total'] !== undefined && !o.head) {
        o.head = true;
        var created = (r['Created at'] || '');
        o.createdAt = created.slice(0, 10);
        o.createdTime = created.slice(11, 16);
        o.paidAt = (r['Paid at'] || '').slice(0, 10);   // 決済完了日（Paid at。カード決済が完了した日）。領収証の領収日の初期値
        o.email = r['Email'] || '';
        o.financial = (r['Financial Status'] || '').toLowerCase();
        o.fulfillment = (r['Fulfillment Status'] || '').toLowerCase();
        o.cancelledAt = (r['Cancelled at'] || '').slice(0, 10);
        o.total = num(r['Total']); o.subtotal = num(r['Subtotal']); o.shipping = num(r['Shipping']);
        o.taxes = num(r['Taxes']); o.discountAmount = num(r['Discount Amount']);
        o.discountCode = r['Discount Code'] || '';
        o.refunded = num(r['Refunded Amount']);
        o.paymentMethod = r['Payment Method'] || '';
        o.shippingMethod = r['Shipping Method'] || '';
        o.notes = r['Notes'] || '';
        o.tags = r['Tags'] || '';
        o.ship = addr('Shipping', r); o.bill = addr('Billing', r);
        o.phone = r['Phone'] || '';
      }
      if (r['Lineitem name']) {
        o.lines.push({
          name: r['Lineitem name'], sku: (r['Lineitem sku'] || '').trim(), qty: num(r['Lineitem quantity']) || 1,
          price: num(r['Lineitem price']), discount: num(r['Lineitem discount']),
          shipped: (r['Lineitem fulfillment status'] || '').toLowerCase()
        });
      }
    });
    return list.filter(function (o) { return o.head; });
  };

  /* ============================================================ 品目対応表・設定
   * 対応表（mapping）と設定（cfg）はコードに持たず、ec_sales_config.json（と SharedMasters 上の同名ファイル）から読む。
   * mapping.rules の scope: single＝商品名ぜんたいで見る（バッグ・キャスター・コンテナ単品）／body＝「 - 」の前（本体）／option＝「 - 」の後（オプション。全部拾う）
   * パターンは NFKC（全角→半角）にそろえた商品名に当てる。qty は数字（固定）か 'g1'（パターンの最初の（ ）の数字）。
   * net は税抜の標準単価（オプション・部品）。本体は net なし＝注文の合計から残りで決める（値引きは本体が吸収）。
   * includes は「セット品」に含まれる別品目。swap はオプションの文言で含まれる品目を差し替える。
   */

  /* ============================================================ 商品行 → SMILE の品目 */
  // 判定の言葉（words）から正規表現を作る。利用者には正規表現を見せない。
  //   match: contains＝含む／starts＝始まる／exact＝ちょうど一致。qtyUnit があれば「言葉の直後の数字＋単位（例：2個）」の数字を数量にする
  //   words が無い古い行は pattern（正規表現）をそのまま使う
  function escRe(t) { return t.replace(/[.*+?^${}()|[\]\\\/]/g, function (m) { return '\\' + m; }); }
  // 商品名の照合は、空白の有無・大文字小文字・「×」と「x」の違いを無視する
  // （Shopify の商品名が「FLATCART 2x4」「FLAT CART 2×4」のように揺れても同じ品目に当てるため）。言葉の側も同じにそろえる
  function mkey(t) { return norm(t).toLowerCase().replace(/\s+/g, '').replace(/[×✕✖]/g, 'x'); }
  EC.matchKey = mkey;
  EC.ruleSource = function (rule) {
    if (rule.words && rule.words.length) {
      var ws = rule.words.map(function (w) { return mkey(w); }).filter(Boolean).map(escRe);
      if (!ws.length) return '(?!)';
      var alt = '(?:' + ws.join('|') + ')' + (rule.qtyUnit ? '(\\d+)' + escRe(mkey(rule.qtyUnit)) : '');
      return rule.match === 'exact' ? '^' + alt + '$' : rule.match === 'starts' ? '^' + alt : alt;
    }
    return rule.pattern || '(?!)';
  };
  function compile(rule) {
    var src = EC.ruleSource(rule), key = rule.scope + '/' + src;
    if (!(rule._re instanceof RegExp) || rule._reKey !== key) { rule._re = new RegExp(src, rule.scope === 'option' ? 'g' : ''); rule._reKey = key; }
    rule._re.lastIndex = 0; return rule._re;
  }
  // 商品名のうち、品切れの案内（※…）を取り除く。案内に「次回発送は8月20日以降」とあれば日付も返す
  function splitName(raw, orderDate) {
    var t = norm(raw), hint = '';
    var m = t.match(/次回発送は(\d+)月(\d+)日以降/);
    if (m && orderDate) {
      var y = +orderDate.slice(0, 4), mo = +m[1];
      if (mo < +orderDate.slice(5, 7) - 1) y++;
      hint = y + '-' + pad(mo) + '-' + pad(+m[2]);
    }
    t = t.replace(/※[^]*?(?= - |$)/, '').replace(/\s+/g, ' ').trim();
    var i = t.indexOf(' - ');
    return { full: t, body: i < 0 ? t : t.slice(0, i), option: i < 0 ? '' : t.slice(i + 3), stockDate: hint };
  }
  EC.splitName = splitName;

  // 戻り値 { items:[{code,qty,net,kind,ruleId,label}], unknown:[文言], warns:[文言], stockDate }
  EC.mapLine = function (line, mapping, orderDate) {
    var rules = mapping.rules, s = splitName(line.name, orderDate), out = { items: [], unknown: [], warns: [], stockDate: s.stockDate };
    var k = { full: mkey(s.full), body: mkey(s.body), option: mkey(s.option) };
    var r, i, m, single = null, body = null;
    for (i = 0; i < rules.length && !single; i++) { r = rules[i]; if (r.scope === 'single' && compile(r).test(k.full)) single = r; }
    if (single) {
      out.items.push({ code: single.code, qty: line.qty, net: single.net != null ? single.net : null, kind: 'part', ruleId: single.id, label: single.label, lineNet: Math.round(line.price / 1.1) });
      if (single.warn) out.warns.push(single.warn);
      return out;
    }
    for (i = 0; i < rules.length && !body; i++) { r = rules[i]; if (r.scope === 'body' && compile(r).test(k.body)) body = r; }
    var includes = [];
    if (body) {
      out.items.push({ code: body.code, qty: line.qty, net: null, kind: 'body', ruleId: body.id, label: body.label, lineNet: Math.round(line.price / 1.1) });
      (body.includes || []).forEach(function (inc) { includes.push({ code: inc.code, qty: inc.qty * line.qty, net: inc.net, kind: 'option', ruleId: body.id, label: body.label + '（セット内）' }); });
      if (body.warn) out.warns.push(body.warn);
    } else {
      out.unknown.push(s.body);
    }
    // オプション：当たったところを消して、残った文字があれば「対応表にないオプション」
    var rest = k.option;
    rules.forEach(function (o) {
      if (o.scope !== 'option') return;
      var re = compile(o);
      rest = rest.replace(re, function () {
        var g = Array.prototype.slice.call(arguments);
        if (o.swap) { includes.forEach(function (x) { if (x.code === o.swap.from) x.code = o.swap.to; }); }
        else if (o.code) {
          var q = (o.qtyUnit || o.qty === 'g1') ? (+g[1] || 1) : (o.qty || 1);
          out.items.push({ code: o.code, qty: q * line.qty, net: o.net != null ? o.net : null, kind: 'option', ruleId: o.id, label: o.label });
        }
        if (o.warn) out.warns.push(o.warn);
        return ' ';
      });
    });
    includes.forEach(function (x) { out.items.push(x); });
    rest = rest.replace(/追加|する|しない|注文|[+＋\s・、,]/g, '').trim();
    if (rest) out.unknown.push(rest);
    return out;
  };

  /* ============================================================ 得意先・担当 */
  // 月の頭（earlyDays 日まで）は earlyCustomer（東京）、それ以外は defaultCustomer（大阪）。どちらも設定ファイルで決める
  EC.customerFor = function (orderDate, cfg) {
    if (orderDate.slice(0, 7) >= cfg.tokyoFrom && +orderDate.slice(8, 10) <= cfg.tokyoDays) return cfg.earlyCustomer;
    return cfg.defaultCustomer;
  };

  /* ============================================================ 注文 → 伝票（行・金額・出荷予定日・要確認） */
  // ctx: { mapping, cfg, items:{code:{name,unit,teihai}}, smileOrders:{番号:true} }
  EC.buildSlip = function (o, ctx) {
    var cfg = ctx.cfg, mapping = ctx.mapping;
    var cal = ctx.cal || EC.makeCalendar(cfg);
    var flags = [];
    function flag(level, text) { flags.push({ level: level, text: text }); }
    var cust = EC.customerFor(o.createdAt, cfg), cinfo = cfg.customers[cust];
    var slip = { id: o.id, name: o.name, orderDate: o.createdAt, cust: cust, custName: cinfo.name, staff: cinfo.staff, dept: cinfo.dept, lines: [], flags: flags, order: o };

    // ---- 対象外
    if (o.cancelledAt) { slip.excluded = 'キャンセル済み'; return slip; }
    if (o.financial === 'voided') { slip.excluded = '決済が取り消し（voided）'; return slip; }
    if (ctx.smileOrders && ctx.smileOrders[digits(o.id)]) slip.inSmile = true;

    // ---- 商品行を展開
    var items = [], stockDate = '', anyBody = false;
    o.lines.forEach(function (ln) {
      var m = EC.mapLine(ln, mapping, o.createdAt);
      if (m.stockDate && (!stockDate || m.stockDate > stockDate)) stockDate = m.stockDate;
      m.unknown.forEach(function (u) { flag('error', '対応表にない商品：' + u); });
      m.warns.forEach(function (w) { flag('warn', w); });
      m.items.forEach(function (it) { it.line = ln; items.push(it); if (it.kind === 'body') anyBody = true; });
    });
    if (!items.length) flag('error', '商品行がありません');

    // ---- 金額：税込の合計 ÷ 1.1 を SMILE の税抜合計にそろえる。オプション・部品・送料は標準単価で、残りを本体が吸収（値引きは本体）
    var gift = o.total === 0;
    var totalNet = Math.round(o.total / 1.1);
    var freeShip = /FREE_SHIPPING/i.test(o.discountCode);
    var shipNet = (gift || freeShip || !o.shipping) ? 0 : Math.round(o.shipping / 1.1);
    if (!gift && o.shipping && !freeShip && o.total < o.shipping) shipNet = Math.min(shipNet, totalNet);
    var fixed = shipNet;
    items.forEach(function (it) {
      if (it.kind === 'body') return;
      it.unitNet = gift ? 0 : (it.net != null ? it.net : it.lineNet);
      fixed += it.unitNet * it.qty;
    });
    var bodies = items.filter(function (it) { return it.kind === 'body'; });
    // 本体の定価（税抜）＝ その商品行の税抜金額 − 同じ行のオプション（標準単価）
    bodies.forEach(function (b) {
      var opt = items.filter(function (x) { return x.line === b.line && x.kind !== 'body' && x.net != null; })
        .reduce(function (a, x) { return a + x.net * x.qty; }, 0);
      b.listNet = Math.max(b.lineNet * b.qty - opt, 0);
    });
    if (gift) {
      bodies.forEach(function (b) { b.unitNet = 0; });
      flag('warn', 'ギフティング（合計0円）：本体0円・送料行なし');
    } else if (bodies.length) {
      var bodyTotal = totalNet - fixed;
      var listSum = bodies.reduce(function (a, b) { return a + b.listNet; }, 0) || 1;
      var left = bodyTotal;
      bodies.forEach(function (b, i) {
        var share = i === bodies.length - 1 ? left : Math.round(bodyTotal * b.listNet / listSum);
        left -= share;
        b.unitNet = Math.round(share / b.qty);
        b.amountNet = b.unitNet * b.qty;
        if (b.amountNet !== share) flag('warn', '本体の単価が割り切れません（' + share + '円÷' + b.qty + '台）');
      });
      if (bodyTotal <= 0) flag('warn', '本体が0円以下（全額値引き？）：' + bodyTotal + '円');
      else if (Math.abs(bodyTotal - listSum) > 1) {
        flag('info', '値引きあり：本体の税抜 ' + listSum.toLocaleString() + '円 → ' + bodyTotal.toLocaleString() + '円' + (o.discountCode ? '（' + o.discountCode + '）' : ''));
      }
    } else {
      // 本体なし（部品・オプションだけの注文）→ 標準単価のまま。合計とずれたら知らせる
      var diff = totalNet - fixed;
      if (Math.abs(diff) > 1) flag('warn', '合計と明細が ' + diff + '円ずれています（値引き？）');
    }
    items.forEach(function (it) { if (it.amountNet == null) it.amountNet = it.unitNet * it.qty; });

    // ---- 行を並べる：本体 → オプション・部品 → 送料
    var ordered = items.filter(function (i) { return i.kind === 'body'; })
      .concat(items.filter(function (i) { return i.kind !== 'body'; }));
    // 同じ品目・同じ単価の行は1行にまとめる（セット内のコンテナ＋追加分など）
    var merged = [];
    ordered.forEach(function (it) {
      var hit = merged.filter(function (m) { return m.code === it.code && m.unitNet === it.unitNet && m.kind === it.kind; })[0];
      if (hit) { hit.qty += it.qty; hit.amountNet += it.amountNet; } else merged.push(Object.assign({}, it));
    });
    var master = ctx.items || {};
    merged.forEach(function (it) {
      var mi = master[it.code];
      if (!mi) flag('error', '品目マスタにない品目コード：' + it.code);
      slip.lines.push({ code: it.code, name: mi ? mi.name : '', unit: mi ? mi.unit : '', teihai: mi ? mi.teihai : '1', qty: it.qty, unitNet: it.unitNet, amountNet: it.amountNet, kind: it.kind, ruleId: it.ruleId, label: it.label });
    });
    if (shipNet > 0) {
      var sm = master[cfg.shipItem];
      if (!sm) flag('error', '品目マスタにない品目コード：' + cfg.shipItem);
      slip.lines.push({ code: cfg.shipItem, name: sm ? sm.name : '', unit: sm ? sm.unit : '式', teihai: sm ? sm.teihai : '2', qty: 1, unitNet: shipNet, amountNet: shipNet, kind: 'ship', label: '送料' });
    }
    slip.netTotal = slip.lines.reduce(function (a, l) { return a + l.amountNet; }, 0);
    slip.grossTotal = Math.round(slip.netTotal * 1.1);
    if (Math.abs(slip.grossTotal - o.total) > 2 && !gift) flag('warn', 'Shopify合計 ' + o.total.toLocaleString() + '円 と明細（税込）' + slip.grossTotal.toLocaleString() + '円 が一致しません');
    slip.memo = gift ? cfg.memoGift : cfg.memo;

    // ---- 出荷予定日＝受注日から N 営業日後（品目ごとの日数の最大）。品切れ案内の日付があればその日以降
    var days = 0;
    slip.lines.forEach(function (l) {
      if (l.kind === 'ship') return;
      var d = mapping.leadDays;
      (mapping.leadOverrides || []).forEach(function (ov) {
        if (o.createdAt >= ov.from && o.createdAt <= ov.to && (!ov.codes || !ov.codes.length || ov.codes.indexOf(l.code) >= 0)) d = ov.days;
      });
      var rl = mapping.rules.filter(function (r) { return r.id === l.ruleId; })[0];
      if (rl && rl.leadDays != null) d = rl.leadDays;
      if (d > days) days = d;
    });
    slip.leadDays = days || mapping.leadDays;
    slip.stockDate = stockDate || '';
    // 受注の締め（cutoffTime）以降は翌日分。休みの日に入った受注は次の営業日に処理する
    var after = (o.createdTime || '') >= (cfg.cutoffTime || '24:00');
    slip.processDate = cal.onOrAfter(after ? EC.addDays(o.createdAt, 1) : o.createdAt);
    slip.shipDate = cal.add(slip.processDate, slip.leadDays);
    if (slip.processDate !== o.createdAt) flag('info', (after ? cfg.cutoffTime + '以降の受注' : '休業日の受注') + '：' + slip.processDate.slice(5).replace('-', '/') + ' 分として処理');
    if (stockDate) {
      var sd = cal.onOrAfter(stockDate);
      if (sd > slip.shipDate) { slip.shipDate = sd; flag('info', '商品名の案内（次回発送 ' + stockDate.slice(5).replace('-', '/') + ' 以降）に合わせました'); }
    }

    // ---- 注文そのものの確認ポイント
    if (o.financial === 'pending') flag('warn', '入金待ち（' + (o.paymentMethod || '支払方法不明') + '）');
    else if (o.financial === 'refunded' || o.financial === 'partially_refunded') flag('warn', '返金あり（' + (o.refunded ? o.refunded.toLocaleString() + '円' : o.financial) + '）');
    if (o.paymentMethod && !/^shopify[ _]?payments$/i.test(o.paymentMethod)) flag('info', '支払方法：' + o.paymentMethod);
    if (o.notes) flag('warn', 'お客様メモ：' + o.notes.slice(0, 60));
    if (!o.ship.name) flag('error', '配送先の名前がありません');
    if (!o.ship.zip || !(o.ship.province || o.ship.city || o.ship.addr1)) flag('error', '配送先の住所が足りません');
    // 納品先は機械的にマスタへ追加する。入力が足りない・長すぎるときだけ知らせる
    var dv = EC.deliveryFromOrder(o, cfg), lim = cfg.limits || {};
    if (!dv.tel) flag('warn', '電話番号がありません');
    if (lim.name && EC.sjisLen(dv.name) > lim.name) flag('warn', '納品先名が SMILE に入りません（' + EC.sjisLen(dv.name) + 'バイト・上限 ' + lim.name + '）。超えた ' + (EC.sjisLen(dv.name) - lim.name) + 'バイトは切れます');
    if (dv.addrMoved) flag('info', '住所が長いため、SMILE の2行（各 ' + lim.addr2 + 'バイト）に収まるよう、' + (dv.addrHalf ? '区切りを動かし、カタカナを半角にしました' : '住所１を長めに区切りました') + '（住所１ ' + EC.sjisLen(dv.addr1) + '・住所２ ' + EC.sjisLen(dv.addr2) + 'バイト）。区切りの位置は、画面で直せます');
    if (dv.addrOver > 0) flag('warn', '住所が長すぎて SMILE に入りません（合計 ' + dv.addrTotal + 'バイト・住所１と住所２で ' + ((lim.addr1 || 0) + (lim.addr2 || 0)) + 'バイトまで）。超えた ' + dv.addrOver + 'バイトは切れます。画面で住所を短くしてください');
    else {
      if (lim.addr1 && EC.sjisLen(dv.addr1) > lim.addr1) flag('warn', '住所１が SMILE に入りません（' + EC.sjisLen(dv.addr1) + 'バイト・上限 ' + lim.addr1 + '）。超えた分は切れます');
      if (lim.addr2 && EC.sjisLen(dv.addr2) > lim.addr2) flag('warn', '住所２が SMILE に入りません（' + EC.sjisLen(dv.addr2) + 'バイト・上限 ' + lim.addr2 + '）。超えた分は切れます');
    }
    if (lim.itemName) slip.lines.forEach(function (l) { if (EC.sjisLen(l.name) > lim.itemName) flag('info', '品目名が長いため切って取り込みます（' + l.code + '：' + EC.sjisLen(l.name) + 'バイト）'); });
    if (dv.changed.length) flag('info', '文字を整えました（見えない文字・特殊な空白・機種依存文字）：' + dv.changed.join('／'));
    dv.issues.forEach(function (x) {
      flag('warn', '「' + x.ch + '」は' + (x.kind === 'dep' ? '機種依存文字' : 'Shift-JISにない文字') + 'で、配送会社の取込で化ける可能性があります。納品先を直してください');
    });
    // 運送会社の送り状に入る長さ（設定の carriers。実際の送り状のデータで測った、バイト数。全角2・半角1）。超えた分は、送り状で切れる
    (cfg.carriers || []).forEach(function (cr) {
      var nb = EC.carrierLen(dv.name), ab = EC.carrierLen(dv.addr1) + EC.carrierLen(dv.addr2);
      if (cr.nameBytes && nb > cr.nameBytes) {
        var sg = EC.shortenName(dv.name, cr.nameBytes);
        flag('warn', cr.name + '：宛名が' + nb + 'バイトで、送り状には' + cr.nameBytes + 'バイト（全角' + Math.floor(cr.nameBytes / 2) + '字）までしか入らず、超えた分は切れます'
          + (sg.text && sg.text !== dv.name ? '。短縮案：「' + sg.text + '」' + (sg.dropped ? '（省く：' + sg.dropped + '）' : '') : ''));
      }
      var cap = (cr.addrBytes || 0) * (cr.addrFields || 1);
      if (cap && ab > cap) flag('warn', cr.name + '：住所が合計' + ab + 'バイトで、送り状には合計' + cap + 'バイト（全角' + Math.floor(cap / 2) + '字）までしか入らず、超えた分は切れます');
    });
    if (o.ship.zip && EC.normZip(o.ship.zip).length !== 7) flag('warn', '郵便番号が7桁ではありません：' + o.ship.zip);
    if (o.fulfillment === 'fulfilled') flag('info', 'Shopify では発送済み');
    if (slip.inSmile) flag('info', 'SMILE に同じ注文番号の伝票があります（取込済み）');
    return slip;
  };

  /* ============================================================ 納品先 */
  EC.normName = function (s) { return norm(s).replace(/様$/, '').replace(/[\s　]/g, '').toLowerCase(); };
  EC.normZip = function (s) { return digits(s); };
  // SMILE の項目の長さ（半角1・全角2）。半角カナは1
  EC.sjisLen = function (str) { var n = 0; for (var i = 0; i < String(str || '').length; i++) { var c = str.charCodeAt(i); n += (c < 0x100 || (c >= 0xFF61 && c <= 0xFF9F)) ? 1 : 2; } return n; };
  // SMILE の「桁」はバイト数（全角2・半角1。画面で確認済み：納品先名は全角24字・半角48字まで）。超えた分は SMILE が黙って切るので、こちらで先に切って、取込結果の照合とずれないようにする
  EC.cutBytes = function (str, n) {
    str = String(str == null ? '' : str);
    if (!n || EC.sjisLen(str) <= n) return str;
    var out = '', used = 0, chars = Array.from(str);
    for (var i = 0; i < chars.length; i++) { var w = EC.sjisLen(chars[i]); if (used + w > n) break; out += chars[i]; used += w; }
    return out;
  };
  function fmtPhone(p) {
    var d = digits(p);
    if (/^81/.test(d) && d.length >= 11) d = '0' + d.slice(2);
    if (d.length === 11) return d.slice(0, 3) + '-' + d.slice(3, 7) + '-' + d.slice(7);
    if (d.length === 10) return /^0[36]/.test(d) ? d.slice(0, 2) + '-' + d.slice(2, 6) + '-' + d.slice(6) : d.slice(0, 3) + '-' + d.slice(3, 6) + '-' + d.slice(6);
    return p || '';
  }
  EC.formatPhone = fmtPhone;

  /* 宛名を、運送会社の送り状の長さ（max バイト）に収める案。{ text 案, dropped 省いた語, steps 行ったこと }
   * 情報を落とさない順に：①「株式会社」などを (株) に ②空白を1つに ③空白を除く ④（それでも長いとき）後ろの語を省く。
   * 案を出すだけで、勝手には直さない（納品先名は、SMILE の納品書・請求書にも使う大事な名前なので、人が見て選ぶ） */
  // 送り状での長さ：お届け先の名前・住所は、西濃・第一貨物のデータでは半角カナが全角に変わっている（実データで確認：半角カナ0件）ので、半角カナも2バイトで数える。SMILE の項目の長さ（sjisLen）とは別
  EC.carrierLen = function (str) { return EC.sjisLen(str) + (String(str == null ? '' : str).match(/[\uFF61-\uFF9F]/g) || []).length; };
  EC.shortenName = function (name, max) {
    var s = String(name == null ? '' : name), steps = [];
    function fit(x) { return EC.carrierLen(x) <= max; }
    if (!max || fit(s)) return { text: s, dropped: '', steps: steps };
    var cur = s.replace(/株式会社/g, '(株)').replace(/有限会社/g, '(有)').replace(/合同会社/g, '(合)').replace(/一般社団法人/g, '(一社)').replace(/一般財団法人/g, '(一財)').replace(/医療法人/g, '(医)').replace(/社会福祉法人/g, '(福)');
    if (cur !== s) { steps.push('法人名を略す'); if (fit(cur)) return { text: cur, dropped: '', steps: steps }; }
    var r2 = cur.replace(/[\s\u3000]+/g, ' ').trim();
    if (r2 !== cur) { steps.push('空白を1つに'); cur = r2; if (fit(cur)) return { text: cur, dropped: '', steps: steps }; }
    var r3 = cur.replace(/ /g, '');
    if (r3 !== cur) { steps.push('空白を除く'); if (fit(r3)) return { text: r3, dropped: '', steps: steps }; }
    var tokens = cur.split(' '), kept = '', i = 0;   // 語（空白の区切り）の前から、入るだけ
    for (; i < tokens.length; i++) { var cand = kept + tokens[i]; if (fit(cand)) kept = cand; else break; }
    var dropped = tokens.slice(i).join(' ');
    if (!kept) { var chars = Array.from(r3); for (var q = 0; q < chars.length; q++) { if (EC.carrierLen(kept + chars[q]) > max) break; kept += chars[q]; } dropped = r3.slice(kept.length); }   // 送り状での長さで、入るところまで
    steps.push('後ろの語を省く');
    return { text: kept, dropped: dropped, steps: steps };
  };

  /* ---------- 配送会社で化けやすい文字の整理 ----------
   * Shopify のコピペには、見えない文字（幅ゼロの空白など）や機種依存文字（①・㈱・髙 など）が混じることがある。
   * 配送会社（西濃運輸・第一貨物）への取込は Shift-JIS なので、次の順に整える：
   *   1) 見えない文字・制御文字・絵文字を除く、特殊な空白を普通の空白に
   *   2) 機種依存文字は、まず互換の文字に直す（①→1、㈱→(株)）。直らないものは設定の charMap（髙→高 など）で置き換える
   *   3) それでも Shift-JIS（JIS第1・第2水準）にない文字は、受注チェックで知らせる
   */
  var jisSet = null, cp932Set = null;
  function buildSets() {
    if (jisSet) return;
    jisSet = {}; cp932Set = {};
    var dec = new TextDecoder('shift_jis');
    for (var lead = 0x81; lead <= 0xFC; lead++) {
      if (lead > 0x9F && lead < 0xE0) continue;
      for (var tr = 0x40; tr <= 0xFC; tr++) {
        if (tr === 0x7F) continue;
        var ch = dec.decode(new Uint8Array([lead, tr]));
        if (ch.length !== 1 || ch === '\uFFFD') continue;
        cp932Set[ch] = 1;
        if ((lead >= 0x81 && lead <= 0x84) || (lead >= 0x88 && lead <= 0x9F) || (lead >= 0xE0 && lead <= 0xEA)) jisSet[ch] = 1;
      }
    }
  }
  // 'ok'＝そのまま使える／'dep'＝機種依存文字（Shift-JIS には入るが JIS 基本の外）／'out'＝Shift-JIS にない
  EC.charKind = function (ch) {
    buildSets();
    var c = ch.charCodeAt(0);
    if (ch.length === 1 && (c <= 0x7E || (c >= 0xFF61 && c <= 0xFF9F))) return 'ok';
    if (jisSet[ch]) return 'ok';
    if (cp932Set[ch]) return 'dep';
    return 'out';
  };
  EC.cleanText = function (str, cfg) {
    var map = (cfg && cfg.charMap) || {};
    // Windows の Shift-JIS（CP932）で別の字に化ける記号（波ダッシュ問題）を、CP932 側の字に直す
    var WIN = { '〜': '～', '‖': '∥', '¢': '￠', '£': '￡', '¬': '￢' };
    var t = String(str == null ? '' : str)
      .replace(/[\u200B-\u200D\u2060\uFEFF\u00AD]/g, '')
      .replace(/[\u0000-\u001F\u007F]/g, ' ')
      .replace(/[\u00A0\u1680\u2000-\u200A\u202F\u205F]/g, ' ')
      .replace(/\p{Extended_Pictographic}|\uFE0F/gu, '')
      .replace(/ {2,}/g, ' ').trim();
    // ハイフンの揺れ（‐ ‑ – — ― − － ー など）をそろえる：前後が全角の英数なら「－」、それ以外は半角の「-」。
    // 「ー」「ｰ」（長音）は、前後が数字のときだけハイフンとみなす（コーヒー などはそのまま）
    var HY = /[‐-―−﹣－─]/, LV = /[ーｰ]/, DG = /[0-9０-９]/, FW = /[０-９Ａ-Ｚａ-ｚ]/;
    var arr = Array.from(t);
    return arr.map(function (ch, i) {
      var prev = arr[i - 1] || '', next = arr[i + 1] || '';
      if (HY.test(ch) || (LV.test(ch) && DG.test(prev) && DG.test(next))) return (FW.test(prev) || FW.test(next)) ? '－' : '-';
      if (WIN[ch]) return WIN[ch];
      if (EC.charKind(ch) === 'ok') return ch;
      if (map[ch] != null) return map[ch];
      if (EC.charKind(ch) === 'dep') {
        var n = ch.normalize('NFKC');
        if (n !== ch && Array.from(n).every(function (x) { return EC.charKind(x) === 'ok'; })) return n;
      }
      return ch;
    }).join('');
  };
  // Shift-JIS の基本（JIS第1・第2水準）の外にある文字：[{ch, kind}]
  EC.charIssues = function (str) {
    var seen = {}, out = [];
    Array.from(String(str || '')).forEach(function (ch) {
      var k = EC.charKind(ch);
      if (k !== 'ok' && !seen[ch]) { seen[ch] = 1; out.push({ ch: ch, kind: k }); }
    });
    return out;
  };
  function fmtZip(z) { var d = digits(z); return d.length === 7 ? d.slice(0, 3) + '-' + d.slice(3) : (z || ''); }

  // 配送先 → 納品先マスタの項目。個人は「お名前様」、会社は 納品先名＝会社名・荷受け人名１＝担当者様
  /* 全角カタカナ → 半角カナ（濁点・半濁点は別の1字になる：ガ→ｶﾞ）。住所が SMILE の48バイトに入らないときの、短くする手段
   * （SMILE のマスタでは、半角カナがよく使われる。送り状では、運送会社が全角にそろえる） */
  var KANA_FULL = 'アイウエオカキクケコサシスセソタチツテトナニヌネノハヒフヘホマミムメモヤユヨラリルレロワヲンァィゥェォッャュョー・';
  var KANA_HALF = 'ｱｲｳｴｵｶｷｸｹｺｻｼｽｾｿﾀﾁﾂﾃﾄﾅﾆﾇﾈﾉﾊﾋﾌﾍﾎﾏﾐﾑﾒﾓﾔﾕﾖﾗﾘﾙﾚﾛﾜｦﾝｧｨｩｪｫｯｬｭｮｰ･';
  EC.toHalfKana = function (s) {
    return Array.from(String(s == null ? '' : s)).map(function (c) {
      if (!/[ァ-ヺー・]/.test(c)) return c;
      var d = c.normalize('NFD'), k = KANA_FULL.indexOf(d.charAt(0));
      if (k < 0) return c;
      return KANA_HALF.charAt(k) + (d.length > 1 ? (d.charAt(1) === '゙' ? 'ﾞ' : d.charAt(1) === '゚' ? 'ﾟ' : '') : '');
    }).join('');
  };
  /* 住所を、SMILE の住所１・住所２（各 max1・max2 バイト）に収まるように区切る。
   * 初めは「住所１＝都道府県＋市区町村、住所２＝残り」。住所２が入らないときだけ、住所１に余裕があれば、区切りを後ろへ動かす（住所１の頭は今のまま）。
   * 区切りは、収まる位置のうち、自然なところを選ぶ：空白・（ の前 ＞ ・ の前 ＞ 漢字とカナの境目。数字の途中は、ほかに無いときだけ。
   * 自然な位置（空白・（ の前）で収まらないときは、カタカナを半角にして（建物名など）、自然な位置で収める。それでも無ければ、半角にせず、途中の位置で区切る。
   * 戻り値 { addr1, addr2, moved, half（半角にしたか）, total, over }（over＝動かしても収まらない超過バイト。0なら収まる） */
  EC.balanceAddress = function (a1, a2, max1, max2) {
    a1 = String(a1 || ''); a2 = String(a2 || '');
    var keep = { addr1: a1, addr2: a2, moved: false, half: false, total: EC.sjisLen(a1) + EC.sjisLen(a2), over: 0 };
    if (!max1 || !max2) return keep;
    if (EC.sjisLen(a1) <= max1 && EC.sjisLen(a2) <= max2) return keep;
    var isDigit = function (c) { return /[0-9０-９]/.test(c || ''); }, isKata = function (c) { return /[゠-ヿ]/.test(c || ''); }, isKanji = function (c) { return /[一-鿿]/.test(c || ''); };
    // 1つの文字列版（x1＋x2）で、いちばん自然な区切りを探す。{ l1, l2, score, total } か null
    function cutBest(x1, x2) {
      var chars = Array.from(x1 + x2), n = chars.length, pre = [0], i;
      for (i = 0; i < n; i++) pre.push(pre[i] + EC.sjisLen(chars[i]));
      var total = pre[n]; if (total > max1 + max2) return { fail: true, total: total };
      var minCut = EC.sjisLen(x1) <= max1 ? Array.from(x1).length : 0, best = -1, bestScore = -2;
      var score = function (k) {
        var p = chars[k - 1], q = chars[k];
        if (q == null) return 4;
        if (/[\s　]/.test(p) || /[\s　]/.test(q) || /[（(【\[「]/.test(q)) return 5;
        if (q === '・' || q === '･') return 3;
        if ((isKata(p) && isKanji(q)) || (isKanji(p) && isKata(q))) return 2;
        if (isDigit(p) && isDigit(q)) return -1;
        return 0;
      };
      for (i = minCut; i <= n; i++) {
        var b1 = pre[i]; if (b1 > max1) break;
        if (total - b1 > max2) continue;
        var sc = score(i); if (sc >= bestScore) { best = i; bestScore = sc; }
      }
      if (best < 0) return { fail: true, total: total };
      return { l1: chars.slice(0, best).join('').replace(/[\s　]+$/, ''), l2: chars.slice(best).join('').replace(/^[\s　]+/, ''), score: bestScore, total: total };
    }
    var h1 = EC.toHalfKana(a1), h2 = EC.toHalfKana(a2), full = cutBest(a1, a2), half = (h1 !== a1 || h2 !== a2) ? cutBest(h1, h2) : null, pick = null, isHalf = false;
    // 優先：①全角のまま自然な位置 ②半角にして自然な位置 ③全角のまま途中の位置 ④半角にして途中の位置
    if (full && !full.fail && full.score >= 4) pick = full;
    else if (half && !half.fail && half.score >= 4) { pick = half; isHalf = true; }
    else if (full && !full.fail) pick = full;
    else if (half && !half.fail) { pick = half; isHalf = true; }
    if (!pick) {
      var t0 = Math.min(keep.total, half ? half.total : keep.total);
      keep.over = Math.max(0, t0 - (max1 + max2)); return keep;
    }
    return { addr1: pick.l1, addr2: pick.l2, moved: pick.l1 !== a1 || isHalf, half: isHalf, total: pick.total, over: 0 };
  };
  EC.deliveryFromOrder = function (o, cfg) {
    var fix = function (v) { return EC.cleanText(v, cfg); }, changed = [];
    var raw = o.ship, s = {};
    ['name', 'company', 'province', 'city', 'addr1', 'addr2'].forEach(function (k) {
      s[k] = fix(raw[k]);
      if (String(raw[k] || '').trim() !== s[k]) changed.push(raw[k] + ' → ' + s[k]);
    });
    s.zip = raw.zip; s.phone = raw.phone;
    var hasCo = !!s.company, nm = s.name;
    var parts = [s.province, s.city, s.addr1, s.addr2].filter(Boolean), built = '';
    parts.forEach(function (p) { if (built.indexOf(p) < 0) built += p; });
    var a1 = (s.province || '') + (s.city && (s.province || '').indexOf(s.city) < 0 ? s.city : '');
    if (a1 && built.indexOf(a1) !== 0) a1 = '';
    var a2 = a1 ? built.slice(a1.length) : '';
    if (!a1) { a1 = built; a2 = ''; }
    var lim0 = (cfg && cfg.limits) || {}, bal = EC.balanceAddress(a1, a2, lim0.addr1, lim0.addr2);   // 住所２が入らないときは、住所１に余裕があれば区切りを後ろへ
    if (bal.moved) { a1 = bal.addr1; a2 = bal.addr2; }
    var d = {
      name: hasCo ? s.company : nm + '様', person: hasCo ? nm + '様' : '',
      zip: fmtZip(s.zip), addr1: a1, addr2: a2, tel: fmtPhone(s.phone || o.bill.phone || o.phone),
      key: EC.normName(hasCo ? s.company : nm) + '|' + EC.normZip(s.zip) + (hasCo ? '|' + EC.normName(nm) : ''),
      memo: '',   // 配達員向けメモ（荷受け人名１に入る。画面で直接入れる。納品先の同じ・違うの判定には使わない）
      changed: changed, addrMoved: !!bal.moved, addrHalf: !!bal.half, addrTotal: bal.total, addrOver: bal.over
    };
    // 人が画面で直した納品先（o.deliveryEdit＝{項目:値}。SharedMasters の _ec_edits/<注文番号>.json）を重ねる。元の値は d.auto に残す
    d.auto = { name: d.name, person: d.person, memo: '', zip: d.zip, addr1: d.addr1, addr2: d.addr2, tel: d.tel };
    d.edited = [];
    if (o.deliveryEdit) {
      EC.EDIT_FIELDS.forEach(function (f) { if (o.deliveryEdit[f.k] != null && o.deliveryEdit[f.k] !== d.auto[f.k]) { d[f.k] = o.deliveryEdit[f.k]; d.edited.push(f.k); } });
      if (d.edited.some(function (k) { return k !== 'memo'; })) {   // メモだけの変更では、納品先の同じ・違うの判定（key）を変えない
        var bare = function (v) { return String(v || '').replace(/様$/, ''); };
        d.key = EC.normName(bare(d.name)) + '|' + EC.normZip(d.zip) + (d.person ? '|' + EC.normName(bare(d.person)) : '');
      }
    }
    d.issues = EC.charIssues(d.name + d.person + d.addr1 + d.addr2);
    return d;
  };
  // 画面で直せる納品先の項目（k＝deliveryFromOrder の項目名）
  EC.EDIT_FIELDS = [{ k: 'name', label: '納品先名', limit: 'name' }, { k: 'person', label: '荷受け人', limit: 'name' }, { k: 'memo', label: '配達員向けメモ', limit: 'name' }, { k: 'zip', label: '郵便番号' },
    { k: 'addr1', label: '住所１', limit: 'addr1' }, { k: 'addr2', label: '住所２', limit: 'addr2' }, { k: 'tel', label: '電話' }];
  // 必須の項目（空にできない）：納品先名・住所１・郵便番号（7桁）。戻り値 { 項目: 文言 }（空なら問題なし）
  EC.editFieldErrors = function (v) {
    var e = {};
    if (!String(v.name || '').trim()) e.name = '納品先名は必須です';
    if (!String(v.addr1 || '').trim()) e.addr1 = '住所１は必須です';
    if (EC.normZip(v.zip).length !== 7) e.zip = '郵便番号は7桁の数字にしてください';
    return e;
  };
  // 保存する前の確認。戻り値 { errors:[文言], warns:[文言] }（errors があれば保存させない）
  EC.checkDeliveryEdit = function (v, cfg) {
    var errors = [], warns = [], lim = (cfg && cfg.limits) || {};
    if (!String(v.name || '').trim()) errors.push('納品先名が空です');
    if (!String(v.addr1 || '').trim()) errors.push('住所１が空です');
    if (EC.normZip(v.zip).length !== 7) errors.push('郵便番号は7桁の数字にしてください');
    var td = digits(v.tel);
    if (v.tel && (td.length < 10 || td.length > 11)) warns.push('電話番号が10〜11桁ではありません');
    EC.EDIT_FIELDS.forEach(function (f) { if (f.limit && lim[f.limit] && EC.sjisLen(v[f.k]) > lim[f.limit]) warns.push(f.label + 'が長いため、SMILE で切れます（' + EC.sjisLen(v[f.k]) + 'バイト／上限 ' + lim[f.limit] + '）'); });
    if (lim.name && v.memo && v.person && EC.sjisLen(String(v.person) + ' ' + String(v.memo)) > lim.name) warns.push('荷受け人＋配達員向けメモが長いため、SMILE の荷受け人名１で切れます（' + EC.sjisLen(String(v.person) + ' ' + String(v.memo)) + 'バイト／上限 ' + lim.name + '）');
    EC.charIssues(String(v.name || '') + String(v.person || '') + String(v.memo || '') + String(v.addr1 || '') + String(v.addr2 || '')).forEach(function (x) {
      warns.push('「' + x.ch + '」は' + (x.kind === 'dep' ? '機種依存文字' : 'Shift-JISにない文字') + 'で、配送会社の取込で化ける可能性があります');
    });
    return { errors: errors, warns: warns };
  };
  // 元の値（auto）と違う項目だけを返す
  EC.diffDeliveryEdit = function (auto, v) {
    var out = {};
    EC.EDIT_FIELDS.forEach(function (f) { var a = String(auto[f.k] == null ? '' : auto[f.k]), b = String(v[f.k] == null ? '' : v[f.k]).trim(); if (a !== b) out[f.k] = b; });
    return out;
  };

  // 社内メモ：基本のメモ（花岡EC など）のあとに、担当者が追記した文を続ける
  EC.joinMemo = function (base, note, cfg) {
    note = String(note == null ? '' : note).replace(/[\r\n\t]+/g, ' ').trim();
    var full = note ? base + (cfg.memoJoin == null ? ' ' : cfg.memoJoin) + note : base;
    return EC.cutBytes(full, (cfg.limits || {}).memo);
  };

  // 納品先マスタ(CSV objects) → { '599802': { keys:{key:code}, max:'000770', used:{code:1} } }
  EC.indexDeliveryMaster = function (objs, cfg) {
    var out = {}, reserved = {};
    cfg.reservedDeliveryCodes.forEach(function (c) { reserved[c] = 1; });
    objs.forEach(function (r) {
      var cc = r['得意先ｺｰﾄﾞ'] || r['得意先コード'];
      if (!cfg.customers[cc]) return;
      var code = r['納品先ｺｰﾄﾞ'] || r['納品先コード'];
      if (!/^\d+$/.test(code)) return;
      var x = out[cc] || (out[cc] = { keys: {}, max: '000000', used: {} });
      x.used[code] = 1;
      if (!reserved[code] && code <= cfg.deliveryCodeLimit && code > x.max) x.max = code;
      var nm = r['納品先名'], per = r['荷受け人名１'] || '';
      var key = EC.normName(nm) + '|' + EC.normZip(r['郵便番号']) + (per ? '|' + EC.normName(per) : '');
      if (!(key in x.keys)) x.keys[key] = code;
    });
    Object.keys(cfg.customers).forEach(function (cc) { if (!out[cc]) out[cc] = { keys: {}, max: '000000', used: {} }; });
    return out;
  };

  // OKにした伝票（受注日順）に納品先コードを割り当てる。既存と同じお客様（名前＋郵便番号）は既存コード、なければ新規。
  // opts.temp = { prefix:'N', digits:5 }（仮の番号モード）：新規の納品先には本当のコードを決めず、取込ファイルの中だけの仮の番号（N00001, N00002, …）を付ける。
  //   番号はバッチの中の通し番号（得意先をまたいでも重複しない）。同じお客様（名前＋郵便番号）は同じ仮の番号。受注日・注文番号の順に決めるので、同じ内容なら同じ番号になる
  //   （＝バッチ番号が変わらない）。本当のコードは、取込の直前に専用機が決めて result.json の assigned で返す。既存のお客様は今までどおり本当のコード。
  //   仮の番号モードでは master（納品先マスタの索引）は変えない。
  EC.planDeliveries = function (slips, master, cfg, opts) {
    opts = opts || {};
    var reuse = opts.reuse !== false, reserved = {}, next = {}, created = {}, fresh = [], tempN = 0, tmp = opts.temp || null;
    cfg.reservedDeliveryCodes.forEach(function (c) { reserved[c] = 1; });
    Object.keys(master).forEach(function (cc) { next[cc] = +master[cc].max; created[cc] = {}; });
    slips.slice().sort(function (a, b) { return a.orderDate === b.orderDate ? (+a.id - +b.id) : (a.orderDate < b.orderDate ? -1 : 1); }).forEach(function (s) {
      var d = EC.deliveryFromOrder(s.order, cfg), m = master[s.cust];
      s.delivery = d;
      if (reuse && m.keys[d.key]) { s.deliveryCode = m.keys[d.key]; s.deliveryNew = false; s.deliveryTemp = false; return; }
      if (reuse && created[s.cust][d.key]) { s.deliveryCode = created[s.cust][d.key]; s.deliveryNew = false; s.deliveryTemp = !!(tmp && s.deliveryCode.charAt(0) === String(tmp.prefix == null ? 'N' : tmp.prefix) && !/^\d+$/.test(s.deliveryCode)); return; }
      if (tmp) {
        tempN++;
        var tcode = String(tmp.prefix == null ? 'N' : tmp.prefix) + pad(tempN, tmp.digits || 5);
        created[s.cust][d.key] = tcode;
        s.deliveryCode = tcode; s.deliveryNew = true; s.deliveryTemp = true;
        fresh.push({ cust: s.cust, code: tcode, temp: true, d: d, orderId: s.id });
        return;
      }
      s.deliveryTemp = false;
      do { next[s.cust]++; } while (reserved[pad(next[s.cust], 6)] || m.used[pad(next[s.cust], 6)]);
      var code = pad(next[s.cust], 6);
      created[s.cust][d.key] = code; m.used[code] = 1;
      s.deliveryCode = code; s.deliveryNew = true;
      fresh.push({ cust: s.cust, code: code, d: d, orderId: s.id });
    });
    return fresh;
  };

  /* ============================================================ 取込ファイル */
  EC.toSmileText = function (header, rows) {
    return [header].concat(rows).map(function (r) { return r.join('\t'); }).join('\r\n') + '\r\n';
  };
  // UTF-16LE（BOMつき）のバイト列
  EC.encodeUtf16 = function (text) {
    var buf = new Uint8Array(2 + text.length * 2);
    buf[0] = 0xFF; buf[1] = 0xFE;
    for (var i = 0; i < text.length; i++) { var c = text.charCodeAt(i); buf[2 + i * 2] = c & 0xFF; buf[3 + i * 2] = c >> 8; }
    return buf;
  };

  EC.nouhinRows = function (fresh, header, cfg) {
    return fresh.map(function (f) {
      var o = new Array(header.length).fill('');
      var lim = (cfg && cfg.limits) || {}, cut = function (v) { return EC.cutBytes(v, lim.name); };
      o[0] = f.cust; o[1] = f.code; o[2] = cut(f.d.name); o[3] = ''; o[4] = cut([f.d.person, f.d.memo].filter(Boolean).join(' ')); o[5] = '';   // 荷受け人名１＝荷受け人＋配達員向けメモ
      o[6] = f.d.zip; o[7] = EC.cutBytes(f.d.addr1, lim.addr1); o[8] = EC.cutBytes(f.d.addr2, lim.addr2); o[9] = ''; o[10] = ''; o[11] = f.d.tel; o[12] = '';
      o[15] = '0'; o[38] = '0'; o[39] = '1'; o[40] = '1';
      return o;
    });
  };

  function q2(n) { return Number(n).toFixed(2); }
  /* 出荷予定日の自動の決め方（アプリ）：受注日付（SMILE の受注伝票の日付。base）から、品目ごとの日数（slip.leadDays）の営業日あと。
   * 商品名に「次回発送 ○/○」の案内があれば、その日以降。buildSlip の shipDate（Shopify の注文日から数える）は、アプリでは使わない */
  EC.shipDateAuto = function (slip, base, cal) {
    var d = cal.add(base, slip.leadDays);
    if (slip.stockDate) { var sd = cal.onOrAfter(slip.stockDate); if (sd > d) d = sd; }
    return d;
  };

  /* 日付の注意（受注日（SMILE）と出荷予定日の関係）。slip＝{ orderDate（元の受注日＝Shopify の注文日／サイネックスのCSVの日付）, leadDays（標準の営業日数）}。
   * 注意の配列 [{ k, short, text }] を返す（なければ空）。k：before＝受注日（SMILE）が元の受注日より前（ありえない）／neg＝出荷予定日が受注日（SMILE）より前／short＝標準の営業日数に満たない */
  EC.dateWarns = function (slip, slipDate, shipDate, cal) {
    var out = [], mdt = function (s) { return s ? (+s.slice(5, 7)) + '/' + (+s.slice(8, 10)) : ''; };
    if (!slipDate) return out;
    var lead = slip.leadDays == null ? 2 : slip.leadDays;
    if (slip.orderDate && slipDate < slip.orderDate) out.push({ k: 'before', short: '受注日が元の受注日より前', text: '受注日（SMILE）' + mdt(slipDate) + ' が、元の受注日 ' + mdt(slip.orderDate) + ' より前です（ありえません。日付を見直してください）' });
    if (shipDate) {
      if (shipDate < slipDate) out.push({ k: 'neg', short: '出荷予定日が受注日より前', text: '出荷予定日 ' + mdt(shipDate) + ' が、受注日（SMILE）' + mdt(slipDate) + ' より前です（ありえません）' });
      else if (shipDate < cal.add(slipDate, lead)) out.push({ k: 'short', short: '出荷予定日が' + lead + '営業日未満', text: '出荷予定日 ' + mdt(shipDate) + ' が、受注日（SMILE）から ' + lead + ' 営業日未満です（標準は ' + lead + ' 営業日）' });
    }
    return out;
  };

  /* 受注伝票の日付（SMILE の「受注日付」）の自動の決め方：取込ボタンを押した日（Shopify の注文日ではない）。
   * 入力の締め（設定の「締め時刻」cfg.cutoffTime・なければ 16:00。日本時間）以降は翌日、休みの日なら次の営業日。now は Date（なければ今）、cal は EC.makeCalendar の結果 */
  EC.slipDateAuto = function (now, cfg, cal) {
    // 日本時間（UTC+9。夏時間なし）で判定する。パソコンの時計の地域に関係なく、16:00 の線は日本時間
    var d = new Date((now || new Date()).getTime() + 9 * 3600 * 1000), p = function (n) { return String(n).padStart(2, '0'); };
    var day = d.getUTCFullYear() + '-' + p(d.getUTCMonth() + 1) + '-' + p(d.getUTCDate()), hm = p(d.getUTCHours()) + ':' + p(d.getUTCMinutes());
    if (hm >= ((cfg && cfg.cutoffTime) || '16:00')) day = EC.addDays(day, 1);
    return (cal || EC.makeCalendar(cfg)).onOrAfter(day);
  };

  // 受注伝票（新規）。受注№ は仮番（取込画面で「新規に採番する」）。slips は deliveryCode / shipDate（最終）が入っていること
  EC.juchuRows = function (slips, header, cfg, cal) {
    cal = cal || EC.makeCalendar(cfg);
    var rows = [], seq = 0;
    slips.slice().sort(function (a, b) { return a.orderDate === b.orderDate ? (+a.id - +b.id) : (a.orderDate < b.orderDate ? -1 : 1); }).forEach(function (s) {
      seq++;
      var ship = EC.ymd(s.shipDate), po = s.po || digits(s.id);   // テスト送信の注文だけ客先注番が TEST…（s.po）
      // 行摘要２は長さの上限がある（15文字の注番で「行摘要２不正」になった。上限は10文字前後と思われ、正確な桁数は未確認）ので、テスト送信の TEST… は入れず、数字の末尾8桁だけにする（本番の注文は今までどおり注文番号の数字）
      var memo2 = s.po ? digits(s.id).slice(-8) : po;
      var mfg = EC.ymd(cal.prev(s.shipDate)), lim = cfg.limits || {};
      s.lines.forEach(function (l, i) {
        var o = new Array(header.length).fill('');
        var made = String(l.teihai) === '1';
        var amt = Math.round(l.amountNet);
        var set = {
          0: EC.ymd(s.slipDate || s.orderDate), 1: String(seq), 2: String(i + 1), 3: s.cust, 4: EC.cutBytes(s.custName, lim.custName), 6: s.deliveryCode, 7: EC.cutBytes(s.delivery.name, lim.name),
          8: s.staff, 9: s.dept, 11: '0', 12: '1', 13: '1', 14: ship, 15: po, 16: cfg.warehouse, 17: l.code, 18: EC.cutBytes(l.name, lim.itemName),
          22: q2(l.qty), 23: l.unit, 24: q2(l.unitNet), 25: String(amt), 26: '0.00', 27: '0', 29: String(amt), 30: '0.0',
          31: '0', 33: '10.00', 34: '0', 35: '0', 36: '0', 37: '0', 38: '0', 39: '0', 40: '0', 41: '0', 42: '00000', 44: memo2,
          45: '00000', 49: '0', 50: '0', 52: '0', 54: EC.cutBytes(s.memo, lim.memo), 56: cfg.carrierUse == null ? '1' : String(cfg.carrierUse), 58: '0000000', 59: '0', 60: '0', 71: '0', 93: '0',
          94: ship, 95: '0', 96: '1', 101: EC.cutBytes(l.name, lim.itemName), 105: ship, 106: made ? mfg : '0', 107: ship, 108: po, 109: made ? mfg : '0',
          110: made ? q2(l.qty) : '0.00', 111: l.teihai || '1', 112: '0'
        };
        Object.keys(set).forEach(function (k) { o[+k] = set[k]; });
        rows.push(o);
      });
    });
    return rows;
  };

  /* ============================================================ 入金（Shopify の入金 → 入金伝票）
   * 入金1回 × 得意先ごとに1伝票。1行目 振込（取引区分2・属性2）＝純額（通帳の額）、2行目 支払手数料（取引区分13・属性6）＝手数料。 */
  // transactions: payment_transactions_export / payouts: payouts_export（どちらも objects）
  // custOf(orderName) → 得意先コード（SMILE に注文があればその得意先。なければ注文日のルール）
  EC.groupPayouts = function (transactions, payouts, custOf) {
    var pay = {}, g = {};
    (payouts || []).forEach(function (p) { if ((p['Status'] || '') !== 'failed') pay[p['Payout Date']] = p; });
    transactions.forEach(function (t) {
      if (t['Type'] === 'transfer_failure') return;
      var d = t['Payout Date']; if (!d) return;
      var c = custOf(t['Order'] || '');
      var x = (g[d] = g[d] || {}); x = (x[c] = x[c] || { amount: 0, fee: 0, net: 0, orders: [] });
      x.amount += num(t['Amount']); x.fee += num(t['Fee']); x.net += num(t['Net']);
      x.orders.push(t['Order']);
    });
    return Object.keys(g).sort().map(function (d) {
      var total = Object.keys(g[d]).reduce(function (a, c) { return a + g[d][c].net; }, 0);
      var p = pay[d];
      return { date: d, bank: p ? num(p['Total']) : null, status: p ? p['Status'] : '', total: total, match: p ? num(p['Total']) === total : false,
        parts: Object.keys(g[d]).sort().map(function (c) { var x = g[d][c]; return { cust: c, amount: x.amount, fee: x.fee, net: x.net, orders: x.orders }; }) };
    });
  };
  EC.nyukinRows = function (groups, header, cfg) {
    var rows = [], seq = 0, idx = function (n) { return header.indexOf(n); };
    groups.forEach(function (gr) {
      gr.parts.forEach(function (p) {
        seq++;
        var ymd = gr.date.replace(/-/g, '');
        [['2', '2', p.net, 'SHOPIFY ' + gr.date.slice(5).replace('-', '/') + '入金 ' + p.orders.length + '件'], ['13', '6', p.fee, 'SHOPIFY 手数料']].forEach(function (x, i) {
          var o = new Array(header.length).fill('');
          var vals = { '伝票日付': ymd, '伝票№': '0', '処理連番': String(seq), '行': String(i + 1), '得意先コード': p.cust, '得意先名１': cfg.customers[p.cust].name, '得意先名２': '',
            '部門コード': cfg.customers[p.cust].dept, '取引区分': x[0], '取引区分属性': x[1], '入金額': String(x[2]), '決済予定日': '0', '備考コード': '00000', '備考': x[3], 'データ発生区分': '0', '相手処理連番': '0' };
          Object.keys(vals).forEach(function (k) { if (idx(k) >= 0) o[idx(k)] = vals[k]; });
          rows.push(o);
        });
      });
    });
    return rows;
  };

  /* ============================================================ SMILE への取込（RPA専用機）と、取込後の突き合わせ
   * 取込ファイルを SharedMasters/_rpa_import/<バッチ番号>/ に置き、RPA専用機が SMILE に取り込む。
   * 取込のあと SMILE から出力した 受注明細出力.csv・納品先マスタ.csv を、客先注番（Shopify の注文番号）で
   * 「取り込むはずだった内容（expected）」と突き合わせる。約束事は scripts/rpa_setup/EC売上_RPA専用機への依頼内容.md */

  // SHA-256（16進）。バイト列（Uint8Array）を渡す。画面とテストで同じ結果になるよう自前で持つ
  var K256 = [0x428a2f98, 0x71374491, 0xb5c0fbcf, 0xe9b5dba5, 0x3956c25b, 0x59f111f1, 0x923f82a4, 0xab1c5ed5, 0xd807aa98, 0x12835b01, 0x243185be, 0x550c7dc3, 0x72be5d74, 0x80deb1fe, 0x9bdc06a7, 0xc19bf174,
    0xe49b69c1, 0xefbe4786, 0x0fc19dc6, 0x240ca1cc, 0x2de92c6f, 0x4a7484aa, 0x5cb0a9dc, 0x76f988da, 0x983e5152, 0xa831c66d, 0xb00327c8, 0xbf597fc7, 0xc6e00bf3, 0xd5a79147, 0x06ca6351, 0x14292967,
    0x27b70a85, 0x2e1b2138, 0x4d2c6dfc, 0x53380d13, 0x650a7354, 0x766a0abb, 0x81c2c92e, 0x92722c85, 0xa2bfe8a1, 0xa81a664b, 0xc24b8b70, 0xc76c51a3, 0xd192e819, 0xd6990624, 0xf40e3585, 0x106aa070,
    0x19a4c116, 0x1e376c08, 0x2748774c, 0x34b0bcb5, 0x391c0cb3, 0x4ed8aa4a, 0x5b9cca4f, 0x682e6ff3, 0x748f82ee, 0x78a5636f, 0x84c87814, 0x8cc70208, 0x90befffa, 0xa4506ceb, 0xbef9a3f7, 0xc67178f2];
  EC.sha256 = function (bytes) {
    var h = [0x6a09e667, 0xbb67ae85, 0x3c6ef372, 0xa54ff53a, 0x510e527f, 0x9b05688c, 0x1f83d9ab, 0x5be0cd19];
    var n = bytes.length, total = (((n + 8) >> 6) + 1) << 6, m = new Uint8Array(total), i, w = new Array(64);
    m.set(bytes); m[n] = 0x80;
    var bits = n * 8, hi = Math.floor(bits / 4294967296), lo = bits >>> 0;
    m[total - 8] = hi >>> 24; m[total - 7] = hi >>> 16; m[total - 6] = hi >>> 8; m[total - 5] = hi;
    m[total - 4] = lo >>> 24; m[total - 3] = lo >>> 16; m[total - 2] = lo >>> 8; m[total - 1] = lo;
    function rr(x, k) { return (x >>> k) | (x << (32 - k)); }
    for (var off = 0; off < total; off += 64) {
      for (i = 0; i < 16; i++) w[i] = (m[off + i * 4] << 24) | (m[off + i * 4 + 1] << 16) | (m[off + i * 4 + 2] << 8) | m[off + i * 4 + 3];
      for (i = 16; i < 64; i++) {
        var s0 = rr(w[i - 15], 7) ^ rr(w[i - 15], 18) ^ (w[i - 15] >>> 3), s1 = rr(w[i - 2], 17) ^ rr(w[i - 2], 19) ^ (w[i - 2] >>> 10);
        w[i] = (w[i - 16] + s0 + w[i - 7] + s1) | 0;
      }
      var a = h[0], b = h[1], c = h[2], d = h[3], e = h[4], f = h[5], g = h[6], hh = h[7];
      for (i = 0; i < 64; i++) {
        var t1 = (hh + (rr(e, 6) ^ rr(e, 11) ^ rr(e, 25)) + ((e & f) ^ (~e & g)) + K256[i] + w[i]) | 0;
        var t2 = ((rr(a, 2) ^ rr(a, 13) ^ rr(a, 22)) + ((a & b) ^ (a & c) ^ (b & c))) | 0;
        hh = g; g = f; f = e; e = (d + t1) | 0; d = c; c = b; b = a; a = (t1 + t2) | 0;
      }
      h[0] = (h[0] + a) | 0; h[1] = (h[1] + b) | 0; h[2] = (h[2] + c) | 0; h[3] = (h[3] + d) | 0;
      h[4] = (h[4] + e) | 0; h[5] = (h[5] + f) | 0; h[6] = (h[6] + g) | 0; h[7] = (h[7] + hh) | 0;
    }
    return h.map(function (x) { return ('00000000' + (x >>> 0).toString(16)).slice(-8); }).join('');
  };

  // 取込ファイル一式 → { batchId, files:[{name,rows,sha256,bytes}], manifest }。
  // files = [{ name:'nouhin.txt', bytes, rows }, { name:'juchu.txt', bytes, rows, slips }]（rows＝見出しを除いたデータ行数）。バッチ番号は中身から作る（同じ内容なら同じ番号）
  // 受注（juchu.txt）には slips（伝票の数＝取込ファイル内の仮の受注№の種類の数）も付ける。PAD が返す受注の取込件数は SMILE の「正常件数」＝伝票の数なので、
  // 件数の突き合わせは slips と行う（納品先は 1行＝1件なので rows）。slips は中身から決まるので、バッチ番号（名前＋sha256）には含めない（同じ内容は同じ番号のまま）
  EC.slipCount = function (rows, header) {
    var idx = header.indexOf('受注№'), seen = {}, n = 0;
    rows.forEach(function (r) { var k = r[idx]; if (!seen[k]) { seen[k] = 1; n++; } });
    return n;
  };
  // 仮の番号を使った新規の納品先の一覧（manifest の tempCodes）。[{ customer, temp }]。使っていなければ空
  EC.tempCodes = function (fresh) {
    return (fresh || []).filter(function (f) { return f.temp; }).map(function (f) { return { customer: f.cust, temp: f.code }; });
  };
  // extra（任意）＝manifest に足す項目（tempCodes など）。バッチ番号には含めない（番号は取込ファイルの中身だけから決まる＝同じ内容は同じ番号）
  EC.buildImportBatch = function (files, requestedBy, requestedAt, extra) {
    var list = files.map(function (f) { return { name: f.name, rows: f.rows, slips: f.slips, sha256: EC.sha256(f.bytes), bytes: f.bytes }; });
    var seed = list.map(function (f) { return f.name + ':' + f.sha256; }).join('|');
    var batchId = 'ec-' + EC.sha256(new TextEncoder().encode(seed)).slice(0, 16);
    return {
      batchId: batchId, files: list,
      manifest: Object.assign({ batchId: batchId, requestedBy: requestedBy || '', requestedAt: requestedAt || new Date().toISOString(),
        files: list.map(function (f) { var e = { name: f.name, rows: f.rows, sha256: f.sha256 }; if (f.slips != null) e.slips = f.slips; return e; }) },
        extra && extra.tempCodes && extra.tempCodes.length ? { tempCodes: extra.tempCodes } : {},
        // orders：取り込む注文（得意先コードと注文番号だけ）。専用機が「取り込んだ注文の台帳」と照らし合わせ、1件でも取込済みなら止める（注文単位の二重取込の防止）。
        // バッチ番号は files から作るので、orders を入れても番号は変わらない
        extra && Array.isArray(extra.orders) ? { orders: extra.orders.map(function (o) { return { cust: String(o.cust == null ? '' : o.cust), id: String(o.id) }; }) } : {})
    };
  };

  // 取り込むはずだった内容。slips＝OKの伝票（shipDate・memo・deliveryCode・delivery が入っていること）、fresh＝planDeliveries の戻り値
  EC.expectedImport = function (slips, fresh) {
    var orders = {};
    slips.forEach(function (s) {
      orders[s.id] = { id: s.id, name: s.name, cust: s.cust, deliveryCode: s.deliveryCode, deliveryNew: !!s.deliveryNew, deliveryTemp: !!s.deliveryTemp,
        shipDate: s.shipDate, memo: s.memo,
        lines: s.lines.map(function (l) { return { code: l.code, qty: l.qty, unitNet: l.unitNet, amountNet: Math.round(l.amountNet) }; }) };
    });
    var deliveries = fresh.map(function (f) { return { cust: f.cust, code: f.code, name: f.d.name, person: f.d.person, zip: f.d.zip, addr1: f.d.addr1, addr2: f.d.addr2, tel: f.d.tel, orderId: f.orderId, temp: !!f.temp }; });
    return { orders: orders, deliveries: deliveries };
  };
  // 新しい納品先のコードを、仮の番号（専用機が取込の直前に決める）にするか、本当のコード（アプリが決める）にするかの判定。
  //   tc＝設定 rpaImport.tempCodes（mode: 'auto'（既定）／'temp'／'real'、requiredFeature: 既定 'tempDeliveryCodes'）、health＝RpaQueue.health()（{ ok, features } か null）
  //   auto＝専用機の稼働の印（heartbeat.json）に features: ['tempDeliveryCodes'] があり、かつ印が新しい（応答なしでない）ときだけ temp。それ以外は real（今までどおり）。
  //   temp（明示）＝印に feature が無ければ blocked（送信を止める理由）。専用機が置き換えを実装する前に、仮の番号が SMILE にそのまま入らないようにする安全弁。
  //   real＝常に real。戻り値 { mode:'temp'|'real', blocked:'' | 理由, reason: 画面に出す説明 }
  EC.deliveryCodeMode = function (tc, health) {
    tc = tc || {};
    var cfgMode = tc.mode === 'temp' || tc.mode === 'real' ? tc.mode : 'auto', feat = tc.requiredFeature || 'tempDeliveryCodes';
    var supported = !!(health && health.ok && Array.isArray(health.features) && health.features.indexOf(feat) >= 0);
    var why = supported ? '' : !health ? '専用機の稼働を確認できません' : !health.ok ? '専用機が応答していません（稼働の印が古い）' : '専用機が仮の番号（置き換え）にまだ対応していません（稼働の印に ' + feat + ' がありません）';
    if (cfgMode === 'real') return { mode: 'real', blocked: '', reason: 'アプリが番号を決めます' };
    if (supported) return { mode: 'temp', blocked: '', reason: '取込時に専用機が番号を決めます' };
    if (cfgMode === 'temp') return { mode: 'temp', blocked: why + '。仮の番号のまま取り込むと SMILE に仮の番号が登録されるおそれがあるため、送信を止めました', reason: why };
    return { mode: 'real', blocked: '', reason: 'アプリが番号を決めます（' + why + '）' };
  };
  // 専用機が決めた本当の納品先コード（result.json の assigned: [{ customer, temp, code }]）を、期待値にあてはめる。
  // 仮の番号が assigned に無い・code が空の注文は unresolved（突合で「要確認（番号を確認できません）」）。assigned の無い旧形式でも、仮の番号を使っていなければ何も変わらない。
  // 戻り値 { expected（新しい期待値）, unresolved:[注文番号], codes:{ 仮の番号: 本当のコード } }
  EC.resolveAssigned = function (expected, assigned) {
    var map = {}, out = JSON.parse(JSON.stringify(expected)), unresolved = [], codes = {};
    (assigned || []).forEach(function (a) { if (a && a.temp && a.code) map[a.customer + '|' + a.temp] = String(a.code); });
    Object.keys(out.orders).forEach(function (id) {
      var o = out.orders[id];
      if (!o.deliveryTemp) return;
      var real = map[o.cust + '|' + o.deliveryCode];
      if (real) { codes[o.deliveryCode] = real; o.tempCode = o.deliveryCode; o.deliveryCode = real; o.deliveryTemp = false; }
      else { o.unresolved = true; unresolved.push(id); }
    });
    out.deliveries.forEach(function (d) {
      if (!d.temp) return;
      var real = map[d.cust + '|' + d.code];
      if (real) { d.tempCode = d.code; d.code = real; d.temp = false; } else d.unresolved = true;
    });
    return { expected: out, unresolved: unresolved, codes: codes };
  };

  // 取込結果（result.json）の見方。再実行してよいのは「failed かつ executed が false（SMILEの『実行』を押す前に止まった）」だけ。
  // executed が true・不明（旧形式で項目なし）のときは、一部が入っているかもしれないので要確認で止める
  //   戻り値 { kind:'done'|'retry'|'partial'|'check', message }
  EC.judgeImportResult = function (r) {
    if (!r) return { kind: 'check', message: '取込の結果ファイル（result.json）が見つかりません。SMILE を見て判断してください' };
    var files = r.files || [], imported = files.reduce(function (a, f) { return a + (+f.imported || 0); }, 0), errors = files.reduce(function (a, f) { return a + (+f.errors || 0); }, 0);
    var msg = r.message || '';
    if (r.state === 'done' && errors === 0) return { kind: 'done', message: '' };
    if (r.state === 'failed' && r.executed === false && imported === 0 && !/取込済み/.test(msg)) return { kind: 'retry', message: msg || '取り込めませんでした（SMILEの実行前に止まりました）' };
    if (r.state === 'partial' || r.state === 'failed' || imported > 0) return { kind: 'partial', message: msg || '一部だけ取り込まれました（取込 ' + imported + '件・エラー ' + errors + '件）。SMILE を見て判断してください' };
    return { kind: 'check', message: msg || '取込の状態が不明です。SMILE を見て判断してください' };
  };

  // ---- 突き合わせ
  function normHead(h) { return String(h == null ? '' : h).normalize('NFKC').replace(/\s+/g, ''); }
  // 見出しの半角カナ・全角の違い（ｺｰﾄﾞ／コード）を無視して列を引く
  function pick(r, names) {
    var want = names.map(normHead), found;
    Object.keys(r).some(function (k) { if (want.indexOf(normHead(k)) >= 0) { found = r[k]; return true; } return false; });
    return found == null ? '' : found;
  }
  function ymdOf(v) {
    var d = digits(v);
    return d.length === 6 ? '20' + d : d.length === 8 ? d : '';
  }
  function same(a, b) { return norm(a).replace(/\s/g, '') === norm(b).replace(/\s/g, ''); }

  // juchuObjs＝受注明細出力.csv（parseAuto）、nouhinObjs＝納品先マスタ.csv。
  // 戻り値 { orders:{注文番号:{status:'ok'|'ng'|'missing', juchuNo, diffs:[{field,label,expected,actual,line}], actualLines}}, deliveries:{コード:{status,diffs}} }
  // 比べない項目：製番・処理連番など SMILE が自動で付けるもの（受注№は紐づけにだけ使う）
  EC.verifyImport = function (expected, juchuObjs, nouhinObjs) {
    var byPo = {};
    (juchuObjs || []).forEach(function (r) {
      var po = digits(pick(r, ['客先注番']));
      if (po) (byPo[po] = byPo[po] || []).push(r);
    });
    var master = {};
    (nouhinObjs || []).forEach(function (r) {
      master[pick(r, ['得意先コード']) + '|' + pick(r, ['納品先コード'])] = r;
    });

    var out = { orders: {}, deliveries: {} };
    expected.deliveries.forEach(function (d) {
      if (d.unresolved) { out.deliveries[d.code] = { status: 'ng', diffs: [{ field: 'delivery', label: '納品先コード', expected: '専用機が決めた番号', actual: '番号を確認できません' }] }; return; }
      var r = master[d.cust + '|' + d.code], diffs = [];
      if (!r) diffs.push({ field: 'delivery', label: '納品先 ' + d.code, expected: '登録されている', actual: 'マスタに見つかりません' });
      else {
        var act = { name: pick(r, ['納品先名']), person: pick(r, ['荷受け人名１']), zip: pick(r, ['郵便番号']), addr1: pick(r, ['住所１']), addr2: pick(r, ['住所２']), tel: pick(r, ['電話番号']) };
        if (!same(act.name, d.name)) diffs.push({ field: 'delivery.name', label: '納品先名', expected: d.name, actual: act.name });
        if (d.person && !same(act.person, d.person)) diffs.push({ field: 'delivery.person', label: '荷受け人', expected: d.person, actual: act.person });
        if (digits(act.zip) !== digits(d.zip)) diffs.push({ field: 'delivery.zip', label: '郵便番号', expected: d.zip, actual: act.zip });
        if (!same(act.addr1, d.addr1)) diffs.push({ field: 'delivery.addr1', label: '住所１', expected: d.addr1, actual: act.addr1 });
        if (!same(act.addr2, d.addr2)) diffs.push({ field: 'delivery.addr2', label: '住所２', expected: d.addr2, actual: act.addr2 });
        if (digits(act.tel) !== digits(d.tel)) diffs.push({ field: 'delivery.tel', label: '電話', expected: d.tel, actual: act.tel });
      }
      out.deliveries[d.code] = { status: diffs.length ? 'ng' : 'ok', diffs: diffs };
    });

    Object.keys(expected.orders).forEach(function (id) {
      var e = expected.orders[id], rows = (byPo[digits(id)] || []).filter(function (r) { return pick(r, ['得意先コード']) === e.cust; });
      if (e.unresolved) { out.orders[id] = { status: 'ng', juchuNo: rows.length ? pick(rows[0], ['受注№', '受注No']) : '', diffs: [{ field: 'assigned', label: '納品先コード', expected: '専用機が決めた番号', actual: '番号を確認できません' }], actualLines: [] }; return; }
      if (!rows.length) { out.orders[id] = { status: 'missing', juchuNo: '', diffs: [{ field: 'order', label: '受注', expected: 'SMILEに入っている', actual: '見つかりません' }], actualLines: [] }; return; }
      rows.sort(function (a, b) { return num(pick(a, ['行'])) - num(pick(b, ['行'])); });
      var diffs = [], nos = {};
      rows.forEach(function (r) { var n = pick(r, ['受注№', '受注No']); if (n) nos[n] = 1; });
      var noList = Object.keys(nos);
      if (noList.length > 1) diffs.push({ field: 'juchuNo', label: '受注№', expected: '1つの伝票', actual: noList.join('、') + '（複数の伝票に分かれています）' });
      if (rows.length !== e.lines.length) diffs.push({ field: 'rows', label: '行数', expected: String(e.lines.length), actual: String(rows.length) });
      var actualLines = rows.map(function (r) {
        return { code: pick(r, ['品目コード']), qty: num(pick(r, ['数量'])), unit: num(pick(r, ['単価'])), amount: Math.round(num(pick(r, ['金額']))) };
      });
      var ship = e.shipDate ? EC.ymd(e.shipDate) : '';
      rows.forEach(function (r, i) {
        var l = e.lines[i], n = i + 1;
        if (!l) return;
        var a = actualLines[i];
        if (a.code !== l.code) diffs.push({ field: 'code', line: n, label: n + '行目 品目', expected: l.code, actual: a.code });
        if (Math.abs(a.qty - l.qty) > 0.004) diffs.push({ field: 'qty', line: n, label: n + '行目 数量', expected: String(l.qty), actual: String(a.qty) });
        if (Math.abs(a.unit - l.unitNet) > 0.004) diffs.push({ field: 'unit', line: n, label: n + '行目 単価', expected: String(l.unitNet), actual: String(a.unit) });
        if (a.amount !== l.amountNet) diffs.push({ field: 'amount', line: n, label: n + '行目 金額', expected: String(l.amountNet), actual: String(a.amount) });
        var due = ymdOf(pick(r, ['納期'])), ps = ymdOf(pick(r, ['出荷予定日']));
        if (due !== ship) diffs.push({ field: 'due', line: n, label: n + '行目 納期', expected: e.shipDate, actual: due || '（空）' });
        if (ps !== ship) diffs.push({ field: 'shipDate', line: n, label: n + '行目 出荷予定日', expected: e.shipDate, actual: ps || '（空）' });
        var dc = pick(r, ['納品先コード']);
        if (dc !== e.deliveryCode) diffs.push({ field: 'deliveryCode', line: n, label: n + '行目 納品先コード', expected: e.deliveryCode, actual: dc });
        var memo = pick(r, ['社内メモ']);
        if (!same(memo, e.memo)) diffs.push({ field: 'memo', line: n, label: n + '行目 社内メモ', expected: e.memo, actual: memo });
      });
      if (e.deliveryNew) {
        var dv = out.deliveries[e.deliveryCode];
        if (!dv) diffs.push({ field: 'delivery', label: '納品先 ' + e.deliveryCode, expected: '登録されている', actual: '確認できません' });
        else if (dv.status !== 'ok') diffs.push({ field: 'delivery', label: '納品先 ' + e.deliveryCode, expected: '登録内容が一致', actual: dv.diffs.map(function (x) { return x.label + '：' + x.actual; }).join('／') });
      }
      out.orders[id] = { status: diffs.length ? 'ng' : 'ok', juchuNo: noList.length === 1 ? noList[0] : '', diffs: diffs, actualLines: actualLines };
    });
    return out;
  };

  /* ============================================================ テスト送信（管理者メニュー）
   * EC売上の東京（599801）に、テストと分かる仮の注文を1件と、テスト用の納品先（999998）を送って、取込〜突き合わせを通しで試す。
   * 客先注番が TEST…、社内メモが『花岡EC（テスト送信）』、納品先名が『テスト納品先（削除予定）』で、本番の注文と見分けられる。
   * 納品先 999998 は連番の範囲の外（deliveryCodeLimit より大きい）なので、納品先コードの連番の計算には混ざらない。
   * SMILE に入っている間は、東京の売上・日報に載りうる（終わったら SMILE で受注伝票と納品先を削除する）。 */
  // 安全弁：テスト送信の設定に問題があれば、理由（文字）を返す。問題なければ ''
  //   ・得意先は EC売上の得意先の設定（config.customers。名前・担当者・部門はそこから引く）にあること
  //   ・納品先コードは、連番の範囲（deliveryCodeLimit 以下）の外であること（連番の計算に絶対に混ぜないため）
  //   ・客先注番の先頭の印（poPrefix）があること（本番の注文と見分け、本番の件数に混ぜないため）
  //   ・テスト行の品目は、製番・製造手配・在庫引当が起きないものだけ（手配区分 safeTeihai＝2:繰返(以外)・在庫管理 safeStock＝行わない）。
  //     品目マスタで確かめ（buildTestImport）、当たらなければ送らない
  //   ・テスト行の品目は、製番・製造手配・在庫引当が起きないものだけ（手配区分 safeTeihai＝2:繰返(以外)・在庫管理 safeStock＝行わない）。
  //     品目マスタで確かめ（buildTestImport）、当たらなければ送らない
  EC.testSendGuard = function (tc, cfg) {
    if (!tc || !tc.customerCode) return 'テスト送信の設定（testImport）がありません';
    var code = String(tc.customerCode);
    if (!cfg.customers || !cfg.customers[code]) return 'テスト送信の得意先（' + code + '）が、EC売上の得意先の設定（config.customers）にありません';
    var dc = String(tc.deliveryCode || '');
    // codeMode: 'temp'（既定。納品先の新しいコードは取込の直前に専用機が決める＝仮の番号を使う）／'fixed'（deliveryCode の固定のコード。連番の範囲の外にする）
    if (tc.codeMode === 'fixed' && !/^\d{6}$/.test(dc)) return 'テスト用の納品先コードが6桁の数字ではありません';
    if (tc.codeMode === 'fixed' && cfg.deliveryCodeLimit && dc <= String(cfg.deliveryCodeLimit)) return 'テスト用の納品先コード（' + dc + '）が、納品先コードの連番の範囲（' + cfg.deliveryCodeLimit + ' 以下）に入っています。連番の計算に混ざるため、テスト送信は行いません';
    if (!tc.poPrefix) return 'テスト用の客先注番の印（poPrefix）がありません。本番の注文と見分けられないため、テスト送信は行いません';
    if (!tc.safeTeihai || !tc.safeStock) return 'テスト用の品目の条件（safeTeihai・safeStock）がありません。製番・製造手配が作られる品目を使わないための条件なので、テスト送信は行いません';
    if (!tc.safeTeihai || !tc.safeStock) return 'テスト用の品目の条件（safeTeihai・safeStock）がありません。製番・製造手配が作られる品目を使わないための条件なので、テスト送信は行いません';
    if (!tc.lines || !tc.lines.length) return 'テスト用の明細がありません';
    return '';
  };
  // 客先注番がテスト送信のもの（先頭が印。大文字小文字は区別しない）か。本番の注文・件数・二重取込の確認には入れない
  EC.isTestPo = function (po, prefix) {
    return !!prefix && String(po == null ? '' : po).toUpperCase().indexOf(String(prefix).toUpperCase()) === 0;
  };
  // テスト用の納品先の見つけ方（納品先マスタの索引のキー。名前＋郵便番号）
  EC.testDeliveryKey = function (tc) { return EC.normName(tc.deliveryName) + '|' + EC.normZip(tc.zip); };
  // 仮の注文を1件。得意先の名前・担当者・部門は cfg.customers から、倉庫は cfg.warehouse から引く（testImport に重ねて書かない）。
  // opt = { items:{code:{name,unit,teihai}}, cal, today:'YYYY-MM-DD', stamp:'yymmddHHMM', deliveryCodes:{コード:true}（この得意先の納品先マスタにあるコード） }
  // 戻り値 { error } か { id, slips:[slip], fresh:[新規納品先], net, gross }。slip は juchuRows / expectedImport にそのまま渡せる
  EC.buildTestImport = function (tc, cfg, opt) {
    var err = EC.testSendGuard(tc, cfg);
    if (err) return { error: err };
    var cal = opt.cal || EC.makeCalendar(cfg), items = opt.items || {}, cinfo = cfg.customers[tc.customerCode];
    // 客先注番：TEST ＋ yymmddHHMM。数字部分（10桁）は毎回ユニークで、本番の注文番号とは衝突しない。突き合わせは数字で照合する
    var id = tc.poPrefix + opt.stamp;
    var lines = [], i, l, m;
    for (i = 0; i < tc.lines.length; i++) {
      l = tc.lines[i]; m = items[l.code];
      if (!m) return { error: '品目マスタにない品目コードです：' + l.code };
      // 製番・製造手配が SMILE に残らないよう、手配区分と在庫管理がテスト用の条件に当たる品目だけを使う（マスタが変わったときの安全弁）
      if (m.stock == null || m.stock === '') return { error: '品目 ' + l.code + ' の在庫管理区分をマスタで確認できません（専用機の build_ec_index が古い可能性）。製番・製造手配が作られないことを確かめられないため、テスト送信は行いません' };
      if (String(m.teihai) !== String(tc.safeTeihai) || m.stock !== tc.safeStock) return { error: '品目 ' + l.code + ' は、製番・製造手配が作られる可能性があります（手配区分 ' + m.teihai + '・在庫管理 ' + m.stock + '。テスト用は 手配区分 ' + tc.safeTeihai + '・在庫管理 ' + tc.safeStock + ' のみ）。テスト送信は行いません' };
      // 製番・製造手配が SMILE に残らないよう、手配区分と在庫管理がテスト用の条件に当たる品目だけを使う（マスタが変わったときの安全弁）
      if (m.stock == null || m.stock === '') return { error: '品目 ' + l.code + ' の在庫管理区分をマスタで確認できません（専用機の build_ec_index が古い可能性）。製番・製造手配が作られないことを確かめられないため、テスト送信は行いません' };
      if (String(m.teihai) !== String(tc.safeTeihai) || m.stock !== tc.safeStock) return { error: '品目 ' + l.code + ' は、製番・製造手配が作られる可能性があります（手配区分 ' + m.teihai + '・在庫管理 ' + m.stock + '。テスト用は 手配区分 ' + tc.safeTeihai + '・在庫管理 ' + tc.safeStock + ' のみ）。テスト送信は行いません' };
      lines.push({ code: l.code, name: m.name, unit: m.unit, teihai: m.teihai || '1', qty: l.qty, unitNet: l.unitNet, amountNet: l.qty * l.unitNet, kind: 'test', label: 'テスト' });
    }
    var fixed = tc.codeMode === 'fixed';
    var d = { name: tc.deliveryName, person: '', zip: tc.zip || '', addr1: tc.addr1 || '', addr2: tc.addr2 || '', tel: tc.tel || '' };
    var code = tc.deliveryCode, isTemp = false, exists;
    if (fixed) exists = !!(opt.deliveryCodes && opt.deliveryCodes[tc.deliveryCode]);
    else if (opt.existingCode) { code = opt.existingCode; exists = true; }    // 同じ名前・郵便番号のテスト用の納品先がマスタにあれば、それを使う（毎回増やさない）
    else { var tp = opt.temp || { prefix: 'N', digits: 5 }; code = String(tp.prefix == null ? 'N' : tp.prefix) + pad(1, tp.digits || 5); exists = false; isTemp = true; }
    var net = lines.reduce(function (a, x) { return a + x.amountNet; }, 0);
    var slip = { id: id, po: id, name: id, orderDate: opt.today, cust: tc.customerCode, custName: cinfo.name, staff: cinfo.staff, dept: cinfo.dept,
      lines: lines, flags: [], shipDate: cal.add(opt.today, tc.leadBusinessDays == null ? 1 : tc.leadBusinessDays), memo: tc.memo,
      deliveryCode: code, deliveryNew: !exists, deliveryTemp: isTemp, delivery: d, netTotal: net, grossTotal: Math.round(net * 1.1), isTest: true };
    var fresh = exists ? [] : [{ cust: tc.customerCode, code: code, temp: isTemp, d: d, orderId: id }];
    return { id: id, slips: [slip], fresh: fresh, net: net, gross: slip.grossTotal };
  };

  /* ============================================================ 取込後の流れ（確認待ち・確認OK）と、担当者への報告
   * 注文の状態：OK済 → 取込中（依頼中・取込中・突合待ち）→ 確認待ち（SMILEと突合が一致。担当者の最終確認待ち）→ 起票済み（担当者が確認OK）
   *                                                  └→ 要確認（突合が一致しない・一部だけ入った・結果不明） */

  // 突合の結果 → 注文の状態。一致したら「確認待ち」（自動で起票済みにはしない）、それ以外は「要確認」
  EC.matchToStatus = function (v) { return v && v.status === 'ok' ? 'confirm' : 'check'; };

  // 確認OK（起票済みにする）。管理者だけ・確認待ちの注文だけ。押した人と日時を記録する。戻り値 { ok, error }
  EC.confirmOk = function (rec, who, nowIso, isAdmin) {
    if (!isAdmin) return { ok: false, error: '確認OKは管理者だけが行えます' };
    if (!rec || rec.status !== 'confirm') return { ok: false, error: '確認待ちの注文ではありません' };
    rec.status = 'exported'; rec.confirmedBy = who; rec.confirmedAt = nowIso;
    rec.exportedBy = who; rec.exportedAt = nowIso;
    return { ok: true };
  };
  // まとめて確認OK。確認待ちの注文だけを対象にする。戻り値 { done:[id], error }
  EC.confirmAll = function (orderMap, ids, who, nowIso, isAdmin) {
    if (!isAdmin) return { done: [], error: '確認OKは管理者だけが行えます' };
    var done = [];
    ids.forEach(function (id) { if (EC.confirmOk(orderMap[id], who, nowIso, true).ok) done.push(id); });
    return { done: done };
  };
  // 取込1回分の表示上の段階（突合のあと）：確認待ちが残っていれば confirm、なければ要確認が残っていれば check、なければ done
  EC.importPhase = function (imp, orderMap) {
    var c = { confirm: 0, check: 0, exported: 0 };
    (imp.orderIds || []).forEach(function (id) { var r = orderMap[id]; if (r && c[r.status] != null) c[r.status]++; });
    return c.confirm > 0 ? 'confirm' : (c.check > 0 ? 'check' : 'done');
  };

  // 取込した人の画面が閉じて、突合待ちのまま止まった注文を、別の人の画面が引き継ぐための判定と簡易の照合。
  // 引き継ぐ注文＝状態が突合待ち（waiting）で、取込から minutes 分以上たち、この端末で取込の続きを見ている注文ではないもの
  EC.takeoverCandidates = function (orders, imports, nowMs, minutes) {
    var busy = {};
    Object.keys(imports || {}).forEach(function (k) {
      var i = imports[k]; if (!i || i.test || ['queued', 'importing', 'verify'].indexOf(i.phase) < 0) return;
      (i.orderIds || []).forEach(function (id) { busy[id] = 1; });
    });
    return Object.keys(orders || {}).filter(function (id) {
      var r = orders[id], t = r && r.importAt ? Date.parse(r.importAt) : NaN;
      return r && r.status === 'waiting' && !busy[id] && isFinite(t) && nowMs - t >= (minutes || 10) * 60000;
    });
  };
  // 簡易の照合：SMILE の受注（客先注番＝注文番号・得意先コード）に、1つの受注№で入っていて、税抜の合計が注文の金額と合うか。
  // 商品・数量・納品先などの細かい突き合わせは、期待値を持つ取込した人の画面でしかできない。見つからなければ missing（まだ待つ）
  EC.lightVerify = function (rec, id, orderObjs) {
    rec = rec || {};
    var rows = (orderObjs || []).filter(function (r) {
      if (digits(pick(r, ['客先注番'])) !== digits(id)) return false;
      return !rec.cust || String(pick(r, ['得意先コード'])).trim() === String(rec.cust).trim();
    });
    if (!rows.length) return { status: 'missing', juchuNo: '', shipDate: '', diffs: [] };
    var nos = {}, sum = 0, diffs = [];
    rows.forEach(function (r) { var n = pick(r, ['受注№', '受注No']); if (n) nos[n] = 1; sum += Math.round(num(pick(r, ['金額']))); });
    var list = Object.keys(nos);
    if (list.length > 1) diffs.push({ field: 'juchuNo', label: '受注№', expected: '1つの伝票', actual: list.join('、') + '（複数の伝票に分かれています）' });
    if (rec.net != null && Math.round(rec.net) !== sum) diffs.push({ field: 'amount', label: '税抜金額（合計）', expected: String(Math.round(rec.net)), actual: String(sum) });
    var sd = ymdOf(pick(rows[0], ['出荷予定日']));
    return { status: diffs.length ? 'ng' : 'ok', juchuNo: list[0] || '', shipDate: sd ? sd.slice(0, 4) + '-' + sd.slice(4, 6) + '-' + sd.slice(6) : '', diffs: diffs };
  };

  // 報告に値を書いてよい項目（お客様の名前・住所・電話・社内メモは入れない。項目名だけ書く）
  var REPORT_VALUE_FIELDS = { code: 1, qty: 1, unit: 1, amount: 1, due: 1, shipDate: 1, deliveryCode: 1, rows: 1, juchuNo: 1 };
  // 要確認の理由（文字）。ラベルだけ、または 期待値→SMILEの値（個人情報でない項目だけ）
  EC.reportReasons = function (o) {
    var out = [];
    if (o.message) out.push(String(o.message));
    (o.diffs || []).slice(0, 6).forEach(function (d) {
      out.push(REPORT_VALUE_FIELDS[d.field] ? d.label + '（期待 ' + d.expected + '／SMILE ' + d.actual + '）' : d.label + 'が違います');
    });
    if ((o.diffs || []).length > 6) out.push('ほか ' + (o.diffs.length - 6) + ' 項目');
    return out;
  };
  // 報告の依頼者へのメンション情報 { id: メール(UPN), name: 表示名 }。使えない形なら null（メンションなしで報告する）。
  // 社員の情報で、お客様の個人情報ではない。専用機の post_teams.py も同じ規則で確かめる（< > & や制御文字は取り除く）
  EC.reportMention = function (email, name) {
    var id = String(email == null ? '' : email).trim();
    var nm = Array.from(String(name == null ? '' : name)).filter(function (ch) { return ch.charCodeAt(0) >= 32 && ch.charCodeAt(0) !== 127 && '<>&'.indexOf(ch) < 0; }).join('').trim().slice(0, 100);
    if (!nm || id.length > 254 || !/^[^@\s<>"]+@[^@\s<>"]+\.[^@\s<>"]+$/.test(id)) return null;
    return { id: id, name: nm };
  };
  // ec_report の依頼の params。mention は使える形のときだけ載せる（無ければ載せない＝メンションなしで投稿される）
  EC.reportParams = function (o) {
    var p = { batchId: o.batchId, parts: o.parts }, m = EC.reportMention(o.requestedBy, o.requestedByName);
    if (m) p.mention = m;
    return p;
  };

  // 担当者への報告（Teams）の本文。件数・注文番号・受注№・出荷予定日・要確認とその理由・アプリのURLだけ（住所・電話・お客様名は入れない）。
  // opt = { title, batchId, counts:{slips, fresh}, orders:[{name, juchuNo, shipDate, status:'confirm'|'check'|'exported', diffs, message}], url, maxChars }
  // 戻り値＝文字列の配列（長いときは maxChars ごとに分ける）
  EC.buildReport = function (opt) {
    var orders = opt.orders || [], max = opt.maxChars || 3000;
    var okList = orders.filter(function (o) { return o.status !== 'check'; }), ngList = orders.filter(function (o) { return o.status === 'check'; });
    var wd = ['日', '月', '火', '水', '木', '金', '土'];
    var md = function (s) { return s ? s.slice(5).replace('-', '/') + '(' + wd[EC.weekday(s)] + ')' : '（未定）'; };
    var lines = ['【' + (opt.title || 'EC売上') + '】SMILEへの取込と突合の結果（' + opt.batchId + '）',   // title：アプリの名前（設定 rpaImport.reportTitle。ふるさと納税など）
      '取込 ' + ((opt.counts && opt.counts.slips) || orders.length) + '件／一致 ' + okList.length + '件／要確認 ' + ngList.length + '件／納品先の新規 ' + ((opt.counts && opt.counts.fresh) || 0) + '件', ''];
    if (okList.length) {
      lines.push('■ 一致（確認OKは、アプリの画面で行ってください）');
      okList.forEach(function (o) { lines.push('・' + o.name + '　受注№ ' + (o.juchuNo || '—') + '　出荷予定日 ' + md(o.shipDate) + (o.deliveryCode ? '　納品先 ' + o.deliveryCode : '')); });
      lines.push('');
    }
    if (ngList.length) {
      lines.push('■ 要確認（SMILEを見て判断してください）');
      ngList.forEach(function (o) { lines.push('・' + o.name + (o.juchuNo ? '　受注№ ' + o.juchuNo : '') + '：' + (EC.reportReasons(o).join('／') || '理由不明')); });
      lines.push('');
    }
    if (opt.url) lines.push('アプリ：' + opt.url);
    // maxChars ごとに、行の区切りで分ける（1行が長すぎるときだけ行の途中で切る）
    var parts = [], cur = '';
    lines.forEach(function (ln) {
      while (ln.length > max) { if (cur) { parts.push(cur); cur = ''; } parts.push(ln.slice(0, max)); ln = ln.slice(max); }
      if (cur && (cur + '\n' + ln).length > max) { parts.push(cur); cur = ln; } else cur = cur ? cur + '\n' + ln : ln;
    });
    if (cur) parts.push(cur);
    return parts.length > 1 ? parts.map(function (p, i) { return p + '\n（' + (i + 1) + '/' + parts.length + '）'; }) : parts;
  };

  /* ============================================================ 共有の履歴（SharePoint のリスト EC_Order・EC_Log）
   * 注文の状態・確認OK・受注№・変更の記録を、各自のブラウザではなくリストに持つ。リストが正で、localStorage はオフラインのときのキャッシュ。
   * お客様の名前・住所・電話は、リストに書かない（注文番号・状態・日時・人・件数・項目名だけ）。
   * 列の定義は scripts/create_ec_lists.ps1 が正。 */

  // アプリ内の状態 ↔ リストの Status（選択肢）。1か所の対応表
  var STATUS_PAIRS = [['new', '未確認'], ['ok', 'OK済'], ['importing', '取込中'], ['waiting', '突合待ち'], ['confirm', '確認待ち'], ['exported', '起票済み'], ['check', '要確認'], ['excluded', '対象外']];
  EC.STATUS_PAIRS = STATUS_PAIRS;
  EC.listStatus = function (app) { var p = STATUS_PAIRS.filter(function (x) { return x[0] === (app || 'new'); })[0]; return p ? p[1] : ''; };
  EC.appStatus = function (list) { var p = STATUS_PAIRS.filter(function (x) { return x[1] === list; })[0]; return p ? p[0] : ''; };
  // リストの操作（EC_Log.Action）の選択肢
  EC.LOG_ACTIONS = ['OK', 'OK取消', '出荷予定日変更', '社内メモ追記', '取込依頼', '取込結果', '突合結果', '確認OK', '報告送信', '報告失敗', 'テスト送信', 'Shopify登録完了', 'サイネックス報告完了', '領収証発行', '領収証再発行', '領収証取消', 'その他'];
  // 注文番号（Title）＝数字だけ（# なし）
  EC.orderNo = function (id) { return digits(id); };
  // 人の表示（メールの @ より前）
  EC.shortUser = function (u) { return String(u == null ? '' : u).split('@')[0]; };

  var DATE_ONLY = { OrderDate: 1, ShipDate: 1 };
  var DATE_TIME = { OkAt: 1, ImportAt: 1, ConfirmAt: 1, ReportedAt: 1, ShipReportedAt: 1 };
  function dOnly(s) { return s ? String(s).slice(0, 10) + 'T12:00:00Z' : null; }   // 正午(UTC)にして、日本時間でも同じ日になるようにする
  function nz(v) { return v == null ? null : v; }

  // 注文の記録（store.orders[id]）→ リストの行の項目。rec に cust・orderDate・net（注文の金額）を持たせておく
  EC.orderFields = function (id, rec) {
    rec = rec || {};
    var manual = !!rec.shipDate;
    var f = {
      Title: EC.orderNo(id), OrderDate: dOnly(rec.orderDate), CustomerCode: nz(rec.cust) || '', Status: EC.listStatus(rec.status || 'new'),
      BatchId: rec.batchId || '', SmileOrderNo: rec.juchuNo || '', ShipDate: dOnly(rec.shipDate || rec.matchedShip), ShipDateManual: manual,
      MemoNote: rec.memoNote || '', NetTotal: rec.net == null ? null : Math.round(rec.net),
      OkBy: rec.by || '', OkAt: nz(rec.at), ImportBy: rec.importBy || '', ImportAt: nz(rec.importAt),
      ConfirmBy: rec.confirmedBy || '', ConfirmAt: nz(rec.confirmedAt), ReportedAt: nz(rec.reportedAt),
      ShipReportedBy: rec.shipReportedBy || '', ShipReportedAt: nz(rec.shipReportedAt)   // 出荷チェックの「報告済み」（EC＝Shopify に送り状№を登録／ふるさと＝サイネックスに出荷報告）
    };
    return f;
  };
  // リストの行の項目 → 注文の記録（状態・OK・取込・確認OK・受注№・出荷予定日・社内メモ）
  EC.fieldsToRec = function (f) {
    f = f || {};
    var r = {}, st = EC.appStatus(f.Status);
    if (st && st !== 'new') r.status = st;   // 'excluded'＝人が手で対象外にした注文（キャンセル等の自動の対象外は記録しない）
    if (f.OrderDate) r.orderDate = String(f.OrderDate).slice(0, 10);
    if (f.CustomerCode) r.cust = f.CustomerCode;
    if (f.BatchId) r.batchId = f.BatchId;
    if (f.SmileOrderNo) r.juchuNo = f.SmileOrderNo;
    if (f.ShipDate) { if (f.ShipDateManual) r.shipDate = String(f.ShipDate).slice(0, 10); else r.matchedShip = String(f.ShipDate).slice(0, 10); }
    if (f.MemoNote) r.memoNote = f.MemoNote;
    if (f.NetTotal != null && f.NetTotal !== '') r.net = +f.NetTotal;
    if (f.OkBy) r.by = f.OkBy; if (f.OkAt) r.at = f.OkAt;
    if (f.ImportBy) r.importBy = f.ImportBy; if (f.ImportAt) r.importAt = f.ImportAt;
    if (f.ConfirmBy) { r.confirmedBy = f.ConfirmBy; r.exportedBy = f.ConfirmBy; }
    if (f.ConfirmAt) { r.confirmedAt = f.ConfirmAt; r.exportedAt = f.ConfirmAt; }
    if (f.ReportedAt) r.reportedAt = f.ReportedAt;
    if (f.ShipReportedBy) r.shipReportedBy = f.ShipReportedBy; if (f.ShipReportedAt) r.shipReportedAt = f.ShipReportedAt;
    if (f.Title) r.orderName = '#' + f.Title;
    return r;
  };
  function normVal(k, v) {
    if (v == null || v === '') return '';
    if (DATE_ONLY[k]) return String(v).slice(0, 10);
    if (DATE_TIME[k]) { var t = Date.parse(v); return isNaN(t) ? String(v) : String(Math.floor(t / 1000)); }
    if (k === 'NetTotal') return String(Math.round(+v));
    if (k === 'ShipDateManual') return v === true || v === 'true' ? 'true' : 'false';
    return String(v);
  }
  // 変わった項目だけ（PATCH するもの）。current＝リストにいまある項目、next＝書きたい項目。Title は含めない。
  // 値が空になったものは null（リストの項目を空にする）。Status が空（不明な状態）なら書かない
  EC.diffFields = function (current, next) {
    var out = {};
    Object.keys(next).forEach(function (k) {
      if (k === 'Title') return;
      if (k === 'Status' && !next[k]) return;
      if (normVal(k, current && current[k]) !== normVal(k, next[k])) out[k] = (next[k] === '' || next[k] == null) ? null : next[k];
    });
    return out;
  };
  // 個人情報（電話・メール・郵便番号）らしい文字を伏せる。リストに書く文章（Detail など）の最後の安全弁
  EC.scrubText = function (text) {
    return String(text == null ? '' : text)
      .replace(/[\w.+-]+@[\w-]+(\.[\w-]+)+/g, '（メール）')
      .replace(/\+?\d{2,4}-\d{2,4}-\d{3,4}/g, '（電話）')
      .replace(/〒\s*\d{3}-?\d{4}|(^|[^\d-])\d{3}-\d{4}(?![\d-])/g, function (m, pre) { return (pre || '') + '（郵便番号）'; })
      .replace(/(^|[^\d])0\d{9,10}(?!\d)/g, '$1（電話）');
  };
  // EC_Log の1行（追記のみ）。action が選択肢になければ「その他」
  EC.logRow = function (o) {
    var action = EC.LOG_ACTIONS.indexOf(o.action) >= 0 ? o.action : 'その他';
    var no = o.orderNo ? EC.orderNo(o.orderNo) : '';
    return { Title: (action + (no ? ' #' + no : '')).slice(0, 250), LogTime: o.now || new Date().toISOString(), Actor: o.actor || '', OrderNo: no, Action: action, BatchId: o.batchId || '', Detail: EC.scrubText(o.detail || '').slice(0, 1500) };
  };
  /* 履歴の「操作」の表示名。画面の流れの名前（受注伝票起票依頼→受注伝票登録→出荷伝票起票確認→送り状NO確認→Shopify登録完了）にそろえる。
   * 保存してある名前（Action）は変えない。リストの選択肢に無い新しい名前は、「その他」に詳細の頭に名前を付けて保存される（EcShared.appendLog）ので、ここで元の名前に戻して表示する。
   * row＝リストの行 { Action, Detail }、doneLabel＝この画面の「登録完了」の名前。戻り値 { Action, Detail } */
  EC.LOG_LABELS = { '取込依頼': '受注伝票起票依頼', '取込結果': '受注伝票登録' };
  EC.logLabel = function (row, doneLabel) {
    var a = String(row && row.Action || ''), d = String(row && row.Detail || '');
    if (a === 'その他') {
      var m = /^(Shopify登録完了|サイネックス報告完了)：([\s\S]*)$/.exec(d);
      if (m) return { Action: m[1], Detail: m[2] };
      if (d === '出荷報告済みにした') return { Action: doneLabel || 'Shopify登録完了', Detail: '（以前の記録：出荷報告済みにした）' };
    }
    return { Action: EC.LOG_LABELS[a] || a, Detail: d };
  };

  // リストから読んだ行（{注文番号: 項目}）を、この端末の記録にあてはめる。リストが正。
  // pending＝この端末でまだリストに書けていない注文（上書きしない）。戻り値 { orders, fromList, localOnly:[id], kept:[id] }
  EC.mergeFromList = function (local, rows, pending) {
    pending = pending || {};
    var out = {}, kept = [], fromList = 0, byNo = {};
    Object.keys(local || {}).forEach(function (id) { byNo[EC.orderNo(id)] = id; });
    Object.keys(local || {}).forEach(function (id) {
      var no = EC.orderNo(id);
      if (rows[no] && !pending[id]) return;          // リストにある：下で作り直す
      out[id] = local[id]; if (rows[no] && pending[id]) kept.push(id);
    });
    Object.keys(rows).forEach(function (no) {
      var id = byNo[no] || no;
      if (pending[id]) return;
      var old = local && local[id] || {}, rec = EC.fieldsToRec(rows[no]);
      // 状態が同じなら、リストに持たない補足（突合の差分・メッセージ）は残す。違うなら捨てる
      if (old.status === rec.status) ['diffs', 'checkMessage', 'manualConfirmed', 'matchedAt'].forEach(function (k) { if (old[k] != null) rec[k] = old[k]; });
      out[id] = rec; fromList++;
    });
    var localOnly = Object.keys(out).filter(function (id) { return !rows[EC.orderNo(id)] && out[id] && out[id].status; });
    return { orders: out, fromList: fromList, localOnly: localOnly, kept: kept };
  };
  // この端末の記録のうち、リストに無い注文（状態があるもの）。管理者の「この端末の記録をリストに移す」の対象。何度押しても同じ結果
  EC.migrationPlan = function (local, rows) {
    return Object.keys(local || {}).filter(function (id) { var r = local[id]; return r && ((r.status && r.status !== 'excluded') || r.shipReportedAt) && !rows[EC.orderNo(id)]; });
  };

  // 軽量ファイル（ec_smile_index.json）の表 { cols, rows } → 見出しをキーにしたオブジェクトの配列
  /* ============================================================ SMILE の伝票イメージ（注文の詳細）
   * 担当者が見慣れている SMILE の「受注伝票内容」画面に似せた並びで、取込後にどうなるかを見せるためのデータ。
   * 取込前（act が無い）：今アプリが作る取込内容そのまま。SMILE が付ける項目（受注No・製番）は pending にして「取込時に SMILE が付けます」と出す。
   * 取込後（act＝ec_smile_index.json の受注の行）：SMILE の実際の値。製番・原単価が index に無い古い形式のときは、無いものとして扱う（壊れない）。
   * s＝buildSlip の戻り値（lines に code/name/unit/teihai/qty/unitNet/amountNet）。o＝{ cfg, items, delivery:{code,name,isNew}, shipDate, cal, act }。 */
  var TEIHAI = { '1': '繰返(製作)', '2': '繰返(以外)' };
  EC.teihaiLabel = function (c) { c = String(c == null ? '' : c).trim(); return c ? (TEIHAI[c] || c) : ''; };
  EC.fmtDate = function (v) {
    var d = String(v == null ? '' : v).replace(/\D/g, '');
    if (d.length === 6) d = '20' + d;
    return d.length === 8 && d !== '00000000' ? d.slice(0, 4) + '/' + d.slice(4, 6) + '/' + d.slice(6) : '';
  };
  function fmtNum(v, dec) {
    var n = Number(String(v == null ? '' : v).replace(/,/g, ''));
    if (!isFinite(n) || v === '' || v == null) return '';
    return n.toLocaleString('ja-JP', { minimumFractionDigits: dec || 0, maximumFractionDigits: dec == null ? 2 : dec });
  }
  // 受注伝票の拡張項目の区分の名前。SMILE の受注明細出力に入っている名前と同じ（実データで確認：運送業者利用区分 1西濃・2トナミ・3第一貨物／配達指定区分 0当日中・1午前・2午後・3営業所止め）。設定（carrierUseNames・deliverySpecNames）で変えられる
  var CARRIER = { '0': '利用なし', '1': '西濃利用', '2': 'トナミ利用', '3': '第一貨物利用' };
  var DELIVERY_SPEC = { '0': '当日中', '1': '午前', '2': '午後', '3': '営業所止め' };
  var TONAMI_SPEC = { '1': '期日指定', '2': '迄に着', '3': '必着', '4': '朝一着指定', '5': '朝一必着', '6': '午前着指定', '7': '午前必着', '8': '午後着指定', '9': '午前', '10': '午後', '11': '10時以降着', '12': '配達指定', '13': '日曜配送' };
  // トナミ荷送人（SMILE のマスタの名前。トナミを使う注文のときだけ意味がある）。設定（tonamiShippers）で足せる。コードが 0000000 や空なら「なし」
  var TONAMI_SHIPPERS = { '1203430': '㈱ミスミ メーカー直送品', '3685839': 'DCM eくらしONLINE' };
  EC.tonamiShipper = function (c, cfg) { c = String(c == null ? '' : c).trim(); if (!c || /^0+$/.test(c)) return { code: '', name: '' }; return { code: c, name: Object.assign({}, TONAMI_SHIPPERS, (cfg || {}).tonamiShippers)[c] || '' }; };
  // 第一貨物用：必着指定（1指定・2必着）・時間区分（1午前・2午後）。0 や空は「なし」
  var DAIICHI_MUST = { '1': '指定', '2': '必着' }, DAIICHI_TIME = { '1': '午前', '2': '午後' };
  EC.daiichiLabel = function (kind, c, cfg) { c = String(c == null ? '' : c).trim(); if (!c || /^0+$/.test(c)) return ''; return kubunLabel(kind === 'time' ? Object.assign({}, DAIICHI_TIME, (cfg || {}).daiichiTimeNames) : Object.assign({}, DAIICHI_MUST, (cfg || {}).daiichiMustNames), c); };
  EC.tonamiSpecLabel = function (c, cfg) { return kubunLabel(Object.assign({}, TONAMI_SPEC, (cfg || {}).tonamiSpecNames), c); };
  function kubunLabel(map, c) { c = String(c == null ? '' : c).trim(); return c === '' ? '' : c + (map[c] ? ':' + map[c] : ''); }
  EC.carrierLabel = function (c, cfg) { return kubunLabel(Object.assign({}, CARRIER, (cfg || {}).carrierUseNames), c); };
  EC.deliverySpecLabel = function (c, cfg) { return kubunLabel(Object.assign({}, DELIVERY_SPEC, (cfg || {}).deliverySpecNames), c); };
  EC.slipImage = function (s, o) {
    var cfg = o.cfg || {}, items = o.items || {}, act = o.act || null, P = EC.pick;
    var cinfo = (cfg.customers || {})[s.cust] || {}, wh = cfg.warehouse || '';
    var po = s.po || digits(s.id), memo2 = s.po ? digits(s.id).slice(-8) : po;
    var ship = o.shipDate || s.shipDate || '', mfg = ship && o.cal ? o.cal.prev(ship) : '';
    var lines = [];
    if (act) {
      act.rows.forEach(function (r, i) {
        var code = P(r, ['品目コード']), mi = items[code] || {}, th = String(P(r, ['手配区分']) || mi.teihai || '').trim();
        var seiban = P(r, ['製番']), gen = P(r, ['原単価']), qty = P(r, ['数量']);
        lines.push({
          no: +P(r, ['行']) || i + 1, warehouse: wh, teihai: { code: th, label: EC.teihaiLabel(th) },
          seiban: th === '2' ? { value: '-' } : seiban ? { value: seiban } : { value: '', missing: true },
          qty: fmtNum(qty, 2), genUnit: gen !== '' ? { value: fmtNum(gen, 2) } : null, genAmount: gen !== '' ? fmtNum(Math.round(Number(gen) * Number(qty || 0))) : '',
          nouki: EC.fmtDate(P(r, ['納期', '受注納期'])), code: code, tax: '抜', unit: mi.unit || '', name: P(r, ['品目名', '品名']) || mi.name || '',
          mfgQty: fmtNum(P(r, ['製造数量']) || 0, 2), price: fmtNum(P(r, ['単価']), 2), amount: fmtNum(Math.round(Number(P(r, ['金額'])) || 0)),
          shipDate: EC.fmtDate(P(r, ['出荷予定日'])), mfgDate: '', po: P(r, ['客先注番']), memo: ''
        });
      });
    } else {
      s.lines.forEach(function (l, i) {
        var th = String(l.teihai || '1'), mi = items[l.code] || {}, cost = mi.cost !== undefined && mi.cost !== '' ? Number(mi.cost) : NaN;
        lines.push({
          no: i + 1, warehouse: wh, teihai: { code: th, label: EC.teihaiLabel(th) },
          seiban: th === '1' ? { value: '', pending: true, text: '自動で付与（手配区分1）' } : { value: '-' },
          qty: fmtNum(l.qty, 2), genUnit: isFinite(cost) ? { value: fmtNum(cost, 2), master: true } : null, genAmount: isFinite(cost) ? fmtNum(Math.round(cost * l.qty)) : '',
          nouki: EC.fmtDate(ship), code: l.code, tax: '抜', unit: l.unit || '', name: l.name || '',
          mfgQty: th === '1' ? fmtNum(l.qty, 2) : '0.00', price: fmtNum(l.unitNet, 2), amount: fmtNum(Math.round(l.amountNet)),
          shipDate: EC.fmtDate(ship), mfgDate: th === '1' ? EC.fmtDate(mfg) : '', po: po, memo: memo2, label: l.label || ''
        });
      });
    }
    var qtySum = 0, amtSum = 0;
    if (act) act.rows.forEach(function (r) { qtySum += Number(P(r, ['数量'])) || 0; amtSum += Math.round(Number(P(r, ['金額'])) || 0); });
    else s.lines.forEach(function (l) { qtySum += l.qty; amtSum += Math.round(l.amountNet); });
    var r0 = act ? act.rows[0] : null, d = o.delivery || {};
    var head = {
      juchuNo: act ? { value: act.juchuNo || '' } : { value: '', pending: true, text: '取込時に付与' },
      orderDate: act ? EC.fmtDate(P(r0, ['受注日付'])) : EC.fmtDate(s.slipDate || s.orderDate), taxRate: '10.00', juchuKubun: '確定', torihiki: '売掛',
      customer: { code: s.cust, name: cinfo.name || '' }, staff: { code: cinfo.staff || '', name: cinfo.staffName || '' }, dept: { code: cinfo.dept || '', name: cinfo.deptName || '' },
      warehouse: { code: wh, name: cfg.warehouseName || '' },
      delivery: act ? { code: act.deliveryCode || '', name: P(r0, ['納品先名']) || d.name || '' } : (d.isNew ? { code: '', name: d.name || '', pending: true, text: '取込時に決定' } : { code: d.code || '', name: d.name || '' }),
      po: act ? P(r0, ['客先注番']) : po,
      nouki: act ? EC.fmtDate(P(r0, ['納期', '受注納期'])) : EC.fmtDate(ship), shipDate: act ? EC.fmtDate(P(r0, ['出荷予定日'])) : EC.fmtDate(ship),
      mfgDate: act ? '' : (lines.some(function (l) { return l.teihai.code === '1'; }) ? EC.fmtDate(mfg) : '')
    };
    // 拡張項目：取込前はアプリが作る値（運送業者＝設定、配送指定日などは指定なし）。取込後は SMILE の実際の値（古い形式の index に無いときは missing）
    var carrierCode = act ? String(P(r0, ['運送業者利用区分'])).trim() : (cfg.carrierUse == null ? '1' : String(cfg.carrierUse));
    var specCode = act ? String(P(r0, ['配達指定区分'])).trim() : '';
    var ext = {
      deliveryKubun: { code: specCode, label: EC.deliverySpecLabel(specCode, cfg) },
      tonami: { code: act ? String(P(r0, ['配送指定（トナミ用）'])).trim() : '', label: act ? EC.tonamiSpecLabel(String(P(r0, ['配送指定（トナミ用）'])).trim(), cfg) : '' },
      tonamiShipper: act ? EC.tonamiShipper(P(r0, ['トナミ荷送人コード']), cfg) : { code: '', name: '' },
      daiichiMust: act ? EC.daiichiLabel('must', P(r0, ['必着指定(第一貨物用)']), cfg) : '', daiichiTime: act ? EC.daiichiLabel('time', P(r0, ['時間区分(第一貨物用)']), cfg) : '',
      carrier: { code: carrierCode, label: EC.carrierLabel(carrierCode, cfg), missing: !!(act && carrierCode === '') },
      deliveryDate: act ? EC.fmtDate(P(r0, ['配送指定日'])) : '', officeName: act ? String(P(r0, ['営業所止め名'])).trim() : ''
    };
    return { mode: act ? 'actual' : 'plan', head: head, ext: ext, lines: lines, total: { qty: fmtNum(qtySum, 2), amount: fmtNum(amtSum) }, biko: act ? P(r0, ['備考']) : (o.biko || ''), memo: act ? P(r0, ['社内メモ']) : (s.memo || '') };
  };

  /* ============================================================ 業務フロー（画面の見せ方）
   * 内部の状態（new/ok/importing/confirm/check/exported/smile/excluded。importing は record の status が waiting なら照合中）を、
   * 利用者向けの5工程に読み替える。内部の状態は変えない。
   *   ① 注文を確認（人：内容確認 → OK → 「SMILEに取り込む」で起票を依頼）→ ② SMILE起票中（専用機：起票と、起票結果の照合）→ ③ 結果を確認（人：確認OK）→ ④ 完了
   *   要対応（要確認）と対象外は、フローの外。
   * role：{ canImport（取込を依頼できる＝管理者＋取込担当者）, canConfirm（確認OKを押せる＝管理者） } */
  /* 注文の状態（画面のどの段階か）。s＝buildSlip の戻り値、r＝この注文の記録（なければ null）。
   * 人が手で「対象外」にした注文でも、SMILE に同じ注文番号の伝票が入った（手入力など）ら、SMILE取込済（smile）として扱う。
   * そうしないと、手入力した注文が、出荷チェック（送り状番号の確認・Shopify への登録）に回らない。
   * キャンセル等の自動の対象外は、そのまま対象外 */
  EC.stateOf = function (s, r) {
    if (s.excluded) return 'excluded';
    if (r && r.status === 'excluded') return s.inSmile ? 'smile' : 'excluded';   // 人が手で対象外にした
    if (r && r.status === 'exported') return 'exported';
    if (r && r.status === 'waiting') return 'importing';   // 突合待ち（取込中の仲間）
    if (r && (r.status === 'importing' || r.status === 'confirm' || r.status === 'check')) return r.status;   // 取込の途中・要確認は、SMILEに伝票があっても取込済み扱いにしない
    if (s.inSmile) return 'smile';
    return r && r.status === 'ok' ? 'ok' : 'new';
  };

  EC.FLOW = [
    { key: 'p1', num: '①', label: '受注伝票起票依頼', kind: 'human' }, { key: 'p2', num: '②', label: '受注伝票登録', kind: 'robot' },
    { key: 'p3', num: '③', label: '結果を確認', kind: 'human' }, { key: 'p4', num: '④', label: '完了', kind: 'none' }
  ];
  EC.flowOf = function (st, rec, role) {
    role = role || {};
    var f = function (key, sub, who, next) { var p = EC.FLOW.filter(function (x) { return x.key === key; })[0]; return { key: key, num: p ? p.num : '', label: p ? p.label : '', kind: p ? p.kind : 'none', sub: sub, who: who, next: next }; };
    var robot = '専用機が処理しています。現在行う操作はありません。';
    if (st === 'new') return f('p1', '確認前', role.canImport ? 'あなた' : 'あなた（取込は取込担当者）', role.canImport ? 'SMILEに起票する内容を確認してください。問題がなければ「OK」を押し、まとめて「SMILEに取り込む」で起票を依頼します。' : 'SMILEに起票する内容を確認してください。問題がなければ「OK」を押してください（取込は取込担当者が行います）。');
    if (st === 'ok') return f('p1', 'OK済・起票依頼待ち', role.canImport ? 'あなた' : '取込担当者', role.canImport ? '「SMILEに取り込む」を押して、起票を依頼してください。' : '取込担当者が「SMILEに取り込む」を押すのを待っています。');
    if (st === 'importing') return f('p2', rec && rec.status === 'waiting' ? '照合中' : '起票中', '専用機', robot);   // 起票も照合も専用機の番。上では ② にまとめ、内部の区別は小さく出す
    if (st === 'confirm') return f('p3', '確認待ち', role.canConfirm ? 'あなた' : '管理者', role.canConfirm ? '起票結果を確認して、「確認OK」を押してください。' : '管理者が「確認OK」を押すのを待っています。');
    if (st === 'exported') return f('p4', '起票済み', '', '');
    if (st === 'smile') return f('p4', 'SMILE取込済', '', '');
    if (st === 'check') return { key: 'attn', num: '', label: '要対応', kind: 'attn', sub: '要確認', who: role.canConfirm ? 'あなた' : '管理者', next: '取込の途中で止まっている可能性があります。SMILE で伝票を確認してから、「SMILEを見て問題なし」か「未確認に戻す」を選んでください。' };
    if (st === 'excluded') return { key: 'other', num: '', label: '対象外', kind: 'none', sub: '', who: '', next: '' };
    return { key: 'other', num: '', label: '', kind: 'none', sub: '', who: '', next: '' };
  };

  /* ============================================================ システムの判定結果（注文の詳細の「確認サマリー」）
   * 注文に付いた確認事項（flags）と、取込内容から、「何が問題なく、何を確認すべきか」を意味つきで並べる。
   * items：{ level: ok / warn / err / info, text, detail }。risky＝確認すべきこと（warn・err）か、新規の納品先がある。
   * s＝buildSlip の戻り値。o＝{ cfg, delivery:{code,name,isNew}, shipLabel（出荷予定日の表示文）} */
  EC.judgeSlip = function (s, o) {
    o = o || {};
    var cfg = o.cfg || {}, flags = s.flags || [], ord = s.order || {}, d = o.delivery || {}, items = [], used = [];
    function take(re) { return flags.filter(function (f) { if (re.test(f.text) && used.indexOf(f) < 0) { used.push(f); return true; } return false; }); }
    var texts = function (a) { return a.map(function (f) { return f.text; }).join('／'); };
    var add = function (level, text, detail) { items.push({ level: level, text: text, detail: detail || '' }); };

    var bad = take(/^対応表にない商品|^商品行がありません|^品目マスタにない品目コード/);
    if (bad.length) add('err', '商品コードを特定できません', texts(bad));
    else add('ok', '商品コードを特定できました（' + (s.lines || []).length + '行）');

    var amt = take(/^合計と明細が|^Shopify合計|^本体の単価が割り切れません|^本体が0円以下/);
    if (amt.length) add('warn', '金額を確認してください', texts(amt));
    else add('ok', '税込金額は一致しています');

    var cust = (cfg.customers || {})[s.cust];
    add('ok', '得意先を特定できました：' + s.cust + (cust ? ' ' + cust.name : ''));

    var lack = take(/^配送先の名前がありません|^配送先の住所が足りません|^電話番号がありません|^郵便番号が7桁/);
    var lackErr = lack.some(function (f) { return f.level === 'error'; });
    if (lack.length) add(lackErr ? 'err' : 'warn', '配送先の情報を確認してください', texts(lack));
    if (d.isNew) add('warn', '新規の納品先として登録します', '取込時に番号を決めます。名前・住所・電話を確認してください。');
    else if (d.code) add('ok', '既存の納品先に取り込みます（' + d.code + '）');

    var shipInfo = take(/^休日の受注|以降の受注|^商品名の案内/);
    add('ok', '出荷予定日を計算しました' + (o.shipLabel ? '：' + o.shipLabel : ''), texts(shipInfo));

    var pay = take(/^入金待ち|^返金あり|^支払方法：/), method = ord.paymentMethod || '', fin = ord.financial || '';
    if (fin === 'pending') add('warn', '入金待ちです', (method ? method + '。' : '') + 'SMILEに起票する前に、入金の状況を確認してください。');
    else if (fin === 'refunded' || fin === 'partially_refunded') add('warn', '返金があります', texts(pay));
    else if (/^shopify[ _]?payments$/i.test(method)) add('ok', '支払方法：Shopify Payments（支払済み）', 'この注文は、SMILE起票後に総務の入金確認対象になります。');
    else if (method) add('warn', '支払方法を確認してください：' + method, 'Shopify Payments 以外です。入金の確認が必要かどうかを確認してください。');

    var dup = take(/^SMILE に同じ注文番号/);
    // 取込のあと（取込中・確認待ち・要確認・起票済み・SMILE取込済）は、SMILE に伝票があるのが当然。警告にしない（二重起票の確認は、取込のあとの照合で、受注№が1つかを見ている）
    if (dup.length) {
      if (/^(importing|confirm|check|exported|smile)$/.test(o.state || '')) add('ok', 'この注文の伝票が SMILE に入っています（取込済み）');
      else add('warn', '同じ注文番号の伝票がSMILEにあります', '二重起票になっていないか確認してください。');
    }

    flags.forEach(function (f) { if (used.indexOf(f) < 0) add(f.level === 'error' ? 'err' : f.level === 'warn' ? 'warn' : 'info', f.text); });
    var risky = items.some(function (x) { return x.level === 'err' || x.level === 'warn'; });
    return {
      items: items, risky: risky,
      summary: { customer: s.cust + (cust ? ' ' + cust.name : ''), delivery: d, lines: (s.lines || []).map(function (l) { return l.code + ' ×' + l.qty; }).join('、'), count: (s.lines || []).length, net: s.netTotal, gross: s.grossTotal, ship: o.shipLabel || '' }
    };
  };

  /* ============================================================ 出荷チェック（出荷・送り状番号の引き当て）
   * 専用機が毎時作る ship_index.json（出荷ごとに 客先注番・受注№・出荷№・出荷日・送り状（運送会社・番号））を、注文の客先注番（数字だけ）で引く。
   * 状態：none＝出荷が見つからない（出荷待ち）／noslip＝出荷伝票はあるが送り状番号がまだ（出荷待ち）／done＝送り状番号あり */
  EC.shipLookup = function (idx) {
    var byPo = {};
    ((idx && idx.ships) || []).forEach(function (sh) {
      (sh.po || []).forEach(function (p) { var k = digits(p); if (k) (byPo[k] = byPo[k] || []).push(sh); });
    });
    return { byPo: byPo, carriers: (idx && idx.carriers) || {}, generatedAt: (idx && idx.generatedAt) || '' };
  };
  // 西濃の問合せ番号は 3-3-4 桁に区切って見せる（サイネックスへの出荷報告と同じ形）。そのほかの運送会社は、そのまま
  EC.fmtSlipNo = function (carrier, no) {
    var d = digits(no);
    return carrier === 'seino' && d.length === 10 ? d.slice(0, 3) + '-' + d.slice(3, 6) + '-' + d.slice(6) : String(no == null ? '' : no);
  };
  EC.shipOf = function (lookup, po, cust) {
    var ships = ((lookup && lookup.byPo[digits(po)]) || []).filter(function (sh) { return !cust || !sh.cust || sh.cust === cust; });
    var slips = [], seen = {};
    ships.forEach(function (sh) {
      (sh.slips || []).forEach(function (sl) {
        var key = sl.c + '|' + sl.no; if (seen[key]) return; seen[key] = 1;
        var car = lookup.carriers[sl.c] || {};
        slips.push({ c: sl.c, carrier: car.name || sl.c, no: sl.no, fmt: EC.fmtSlipNo(sl.c, sl.no), date: sl.date || '' });
      });
    });
    var dates = ships.map(function (sh) { return sh.date; }).filter(Boolean).sort();
    return {
      state: slips.length ? 'done' : ships.length ? 'noslip' : 'none', ships: ships, slips: slips,
      shipNos: ships.map(function (sh) { return sh.no; }), shipDate: dates.length ? dates[0] : '', juchu: ships.reduce(function (a, sh) { return a.concat(sh.juchu || []); }, [])
    };
  };

  /* 出荷チェックの「Shopify に登録する」：専用機に頼む中身（ec_shopify_fulfill の params.orders）を作る。
   * items＝[{ id（注文番号）, ship（EC.shipOf の結果） }]、fconf＝設定の shipReport.fulfill（company＝運送会社キー→Shopify の運送会社名、tracking＝追跡URLの型 {no}）
   * 番号が1つだけの注文を自動の対象にする。送り状が複数（分納）・まだ無い・運送会社が対象外は、skipped に理由を入れる（管理画面で人が登録する） */
  EC.fulfillPlan = function (items, fconf) {
    fconf = fconf || {};
    var orders = [], skipped = [], company = fconf.company || {}, tracking = fconf.tracking || {};
    (items || []).forEach(function (it) {
      var id = String(it.id == null ? '' : it.id).replace(/\D/g, ''), slips = (it.ship && it.ship.slips) || [];
      if (!id) return;
      if (!slips.length) { skipped.push({ id: id, reason: 'まだ送り状番号がありません' }); return; }
      if (slips.length > 1) { skipped.push({ id: id, reason: '送り状が複数（分納）です。管理画面で、手作業で登録してください' }); return; }
      var sl = slips[0], name = company[sl.c], no = String(sl.no || '').replace(/\D/g, '');
      if (!name) { skipped.push({ id: id, reason: '運送会社「' + (sl.carrier || sl.c) + '」は、自動登録の対象外です' }); return; }
      if (!no) { skipped.push({ id: id, reason: '送り状番号が読めません' }); return; }
      var o = { id: id, key: it.id, company: name, number: no, carrier: sl.carrier || sl.c, fmt: sl.fmt || no };   // key＝アプリの中の注文の印（記録のキー）。専用機には、数字だけの id を渡す
      var u = tracking[sl.c]; if (u) o.url = String(u).replace('{no}', encodeURIComponent(no));
      orders.push(o);
    });
    return { orders: orders, skipped: skipped };
  };
  // 依頼の batchId（英数字・_・- だけ）。同じ batchId の依頼は、まとめられる（二重に頼まない）
  EC.fulfillBatchId = function (now, rand) {
    var d = now || new Date(), p = function (n) { return String(n).padStart(2, '0'); };
    var s = d.getFullYear() + p(d.getMonth() + 1) + p(d.getDate()) + 'T' + p(d.getHours()) + p(d.getMinutes()) + p(d.getSeconds());
    return 'ful-' + s + '-' + String(rand == null ? Math.random().toString(36).slice(2, 6) : rand).replace(/[^A-Za-z0-9]/g, '').slice(0, 6);
  };

  EC.indexObjects = function (tbl) {
    if (!tbl || !tbl.cols || !tbl.rows) return [];
    return tbl.rows.map(function (r) { var o = {}; tbl.cols.forEach(function (c, i) { o[c] = r[i] == null ? '' : r[i]; }); return o; });
  };
  EC.pick = pick;   // 見出しの揺れ（ｺｰﾄﾞ／コード）を無視して列を取る

  root.EcSales = EC;
  if (typeof module !== 'undefined' && module.exports) module.exports = EC;
})(typeof window !== 'undefined' ? window : globalThis);
