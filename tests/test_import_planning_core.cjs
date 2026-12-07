// 輸入品の発注計画（import_planning_core.js）の計算ルールの確認。
// 実データはリポジトリに置けないので、ルールごとに架空の小さなデータを作って確かめる。
//   node tests/test_import_planning_core.cjs
const assert = require('node:assert/strict');
const path = require('node:path');
const IP = require(path.join(__dirname, '../import_planning_core.js'));

// ---- 日付・月 ----
assert.deepEqual(IP.parseDate('20261201'), { y: 2026, m: 12, d: 1 });
assert.deepEqual(IP.parseDate('2026/2/3'), { y: 2026, m: 2, d: 3 });
assert.deepEqual(IP.parseDate('2026-12-31 00:00:00'), { y: 2026, m: 12, d: 31 });
assert.equal(IP.parseDate(''), null);
assert.equal(IP.parseDate('abc'), null);
assert.equal(IP.addMonths(202612, 1), 202701);
assert.equal(IP.addMonths(202601, -1), 202512);
assert.equal(IP.addMonths(202606, -18), 202412);
assert.deepEqual(IP.todayJst(new Date('2026-12-06T16:00:00Z')), { y: 2026, m: 12, d: 7 });   // UTC 16時は日本では翌日
assert.equal(IP.daysBetween({ y: 2026, m: 12, d: 1 }, { y: 2026, m: 12, d: 11 }), 10);

// ---- CSV ----
const csv = IP.parseCsv('﻿品目名,現在庫数\r\n"フラット,カート",1 234\r\n"引用""符""",5\r\n');
assert.equal(csv.length, 3);
assert.equal(csv[1][0], 'フラット,カート');
assert.equal(csv[2][0], '引用"符"');
const tsv = IP.parseCsv('A\tB\n1\t2\n');
assert.deepEqual(tsv[1], ['1', '2']);
// 見出し行が途中にある CSV（有効在庫一覧表）
const stockCsv = IP.parseCsv('有効在庫一覧表,,\n出力日,2026/12/06,\n品目名,現在庫数,単位\nｱｲﾃﾑA,"1,200",台\nｱｲﾃﾑB,30,台\n');
const stockObjs = IP.toObjects(stockCsv, '品目名');
assert.equal(stockObjs.length, 2);
assert.equal(IP.stockByName(stockObjs)['アイテムA'], 1200);   // 半角カナも全角に揃えて突き合わせる
assert.deepEqual(IP.currentStock(IP.stockByName(stockObjs), { X1: 'ｱｲﾃﾑA', X2: 'ｱｲﾃﾑC' }).miss, ['X2']);
assert.equal(IP.currentStock({}, { X1: 'なし' }).value, null);

// ---- 売上（月ごと） ----
const row = (ym, code, qty, name) => { const r = new Array(30).fill(''); r[0] = ym; r[18] = code; r[19] = name || ''; r[20] = qty; return r; };
const codes = IP.codeSet({ codes: ['ITEM1', 'ＩＴＥＭ２'] });
const sales = IP.salesByMonth([row(202611, 'ITEM1', 10), row(202611, 'ITEM2', 5), row(202611, 'OTHER', 99), row(202612, 'ITEM1', -2)], codes);
assert.deepEqual(sales, { 202611: 15, 202612: -2 });   // 全角のコードも同じ品目。返品（マイナス）は引く
assert.deepEqual(IP.itemNames([row(202611, 'ITEM1', 1, 'ｱｲﾃﾑ１')], codes), { ITEM1: 'アイテム1' });
assert.equal(IP.avgMonthly({ 202606: 60, 202607: 0, 202608: 30, 202609: 30, 202610: 0, 202611: 60 }, 202612, 6), 30);
assert.equal(IP.avgMonthly({ 202611: -50 }, 202612, 6), 0);   // 返品でマイナスの月は0として扱う

// ---- 注残 ----
const ord = (code, qty, due, st, no) => { const r = new Array(30).fill(''); r[18] = code; r[20] = qty; r[27] = due; r[28] = no || ''; r[29] = st; return r; };
let o = IP.openOrders([ord('ITEM1', 5, '20261220', '', 'N1'), ord('ITEM1', 7, '20270115', '完納', 'N2'), ord('ITEM1', 3, '20261120', '取消', 'N3'), ord('OTHER', 9, '20261220', '')], codes, { kind: 'flag' });
assert.equal(o.usable, true); assert.equal(o.total, 5); assert.equal(o.list.length, 1); assert.deepEqual(o.byYm, { 202612: 5 });
o = IP.openOrders([ord('ITEM1', 10, '20261220', '4'), ord('ITEM1', 10, '20261220', '0'), ord('ITEM1', 10, '20261220', '')], codes, { kind: 'remain' });
assert.equal(o.total, 4);   // 受注残数があるものだけ。分納は残りの数
o = IP.openOrders([ord('ITEM1', 5, '20261220', '')], codes, null);
assert.equal(o.usable, false); assert.ok(o.reason);   // 判定できる列がなければ、注残0件と偽らない

// ---- 発注済み・未入荷 ----
const today = { y: 2026, m: 12, d: 6 };
const po = (o2) => Object.assign({ '入出庫区分': '1:入庫', '発注区分': '1:購買発注', '強制完納区分': '', '商品コード': 'ITEM1', '発注数量': '100', '納期日': '20270115', '発注日': '20261001', '入出荷予定日': '20261201', '発注番号': 'P1', '仕入先略称': 'ｻﾌﾟﾗｲﾔ' }, o2);
const pos = IP.openPurchases([po({}), po({ '入出庫区分': '2:出庫' }), po({ '強制完納区分': '1:強制完納' }), po({ '発注数量': '0' }), po({ '納期日': '20250101' }), po({ '商品コード': 'OTHER' }), po({ '発注番号': 'P2', '納期日': '20261125' })], codes, today);
assert.deepEqual(pos.map(x => x.no).sort(), ['P1', 'P2']);   // 出庫・強制完納・0個・古い残骸・別品目は除く
assert.equal(pos.find(x => x.no === 'P2').due.d, 25);        // 納期が過ぎた未入荷は残す（遅れとして見せる）

// ---- 入荷 ----
const rec = IP.receipts([{ '品目コード': 'ITEM1', '伝票日付': '20261110', '受入数量': '50', '発注№': 'P0' }, { '品目コード': 'ITEM1', '伝票日付': '20261120', '受入数量': '30' }, { '品目コード': 'OTHER', '伝票日付': '20261120', '受入数量': '9' }], codes, 202601);
assert.deepEqual(rec.byYm, { 202611: 80 });

// ---- 在庫の推移 ----
// 今 2026/12。今の在庫 500、今月の出荷済み 40・入荷 0。先月は出荷 100・入荷 200、先々月は出荷 60・入荷 0。
const fcFlat = () => 100;
let pr = IP.project({
  curYm: 202612, stockNow: 500, sales: { 202610: 60, 202611: 100, 202612: 40 }, receipts: { 202611: 200 },
  poByYm: { 202701: 300 }, ordersByYm: { 202612: 30 }, ordersTotal: 80, forecast: fcFlat, back: 2, fwd: 3
});
const by = {}; pr.rows.forEach(r => by[r.ym] = r);
// 先月末 = 今の在庫 − 今月入荷 + 今月出荷 = 500 − 0 + 40 = 540。先々月末 = 540 − 200 + 100 = 440
assert.equal(by[202611].end, 540); assert.equal(by[202610].end, 440);
// 今月末 = 500 + 0 − (予測100 − 出荷済み40) = 440
assert.equal(by[202612].end, 440);
// 来月 = 440 + 300(入荷) − 100 = 640、さらに翌月 540
assert.equal(by[202701].end, 640); assert.equal(by[202702].end, 540);
// 注残控除後：今 500 − 80 = 420 から。今月は予測の残り60のうち、すでに注残の30は二重に引かない → 420 − 30 = 390
assert.equal(pr.free0, 420); assert.equal(by[202612].free, 390);
assert.equal(by[202701].free, 390 + 300 - 100);   // 来月：入荷予定を足し、予測を引く
// 期限切れの入荷予定・注残は今月に寄せる
pr = IP.project({ curYm: 202612, stockNow: 0, sales: {}, receipts: {}, poByYm: { 202611: 50 }, ordersByYm: { 202610: 20 }, ordersTotal: 20, forecast: () => 0, back: 0, fwd: 0 });
assert.equal(pr.rows[0].arrival, 50); assert.equal(pr.rows[0].orders, 20);
// 現在庫が取れないときは、在庫を作らない（0と偽らない）
pr = IP.project({ curYm: 202612, stockNow: null, sales: {}, receipts: {}, forecast: () => 0, back: 1, fwd: 1 });
assert.equal(pr.hasStock, false); assert.equal(pr.rows[0].end, null);

// ---- 発注点 ----
pr = IP.project({ curYm: 202612, stockNow: 500, sales: {}, receipts: {}, poByYm: {}, ordersByYm: {}, ordersTotal: 0, forecast: () => 100, back: 0, fwd: 6 });
// 注残控除後：今月 500−100=400、以降 300,200,100,0 …。発注点250を切るのは 2027/02（200）
let tr = IP.orderTrigger(pr, 250);
assert.deepEqual(tr, { ym: 202702, now: false });
assert.deepEqual(IP.orderTrigger(pr, 450), { ym: 202612, now: true });
assert.equal(IP.orderTrigger(pr, -1000), null);   // 先の6か月は発注点（-1000）を切らない
assert.equal(IP.orderTrigger({ hasStock: false, rows: [] }, 100), null);

// ---- 予測 ----
assert.equal(IP.forecastFor({ plan: { '2027-01': 250 } }, 202701, 100), 250);
assert.equal(IP.forecastFor({ plan: {} }, 202701, 100), 100);
assert.equal(IP.forecastFor({ monthly: 80 }, 202701, 100), 80);

// ---- 原価 ----
const freight = { items: [{ label: '海上', usd: 850 }, { label: '通関', jpy: 10000 }] };
assert.equal(IP.freightTotal(freight, 160), 850 * 160 + 10000);
assert.equal(IP.landed({ fob: 29.6, rate: 148, freightPerUnit: 155.03 }), 4535.83);
const p = { currency: 'USD', freight: true, containerQty: 1000, costVersions: [{ fob: 30 }, { fob: 32.6 }] };
const cc = IP.currentCost(p, { rate: 160 }, freight);
assert.equal(cc.freightPerUnit, 146);   // (136000+10000)/1000
assert.equal(cc.landed, 32.6 * 160 + 146);
assert.equal(IP.currentCost({ currency: 'JPY', costVersions: [{ fob: 184000 }] }, { rate: 160 }, freight).landed, 184000);   // 円の仕入れは為替を掛けない
assert.equal(IP.currentCost({ costVersions: [] }, { rate: 160 }, freight), null);
assert.ok(Math.abs(IP.margin(5428, 6650) - 0.1838) < 0.001);
assert.equal(IP.margin(5000, 0), null);

// ---- 発注状況 ----
const lines = IP.orderStatusLines([{ no: 'P1' }], [{ no: 'R1', date: { y: 2026, m: 11, d: 20 } }, { no: 'R2', date: { y: 2025, m: 1, d: 1 } }, { no: '', date: { y: 2026, m: 11, d: 21 } }], today, 120);
assert.deepEqual(lines.map(x => x.no), ['P1', 'R1']);   // 古い入荷・発注番号のない入荷は出さない

// ---- 月次の仕入（入荷月・商品のみ） ----
const sm = IP.shiireMonthly([
  { ledger: '仕入先A', rcv: [{ date: { y: 2026, m: 12, d: 1 }, qty: 10, amount: 1000 }, { date: { y: 2026, m: 10, d: 1 }, qty: 1, amount: 5 }],
    pos: [{ due: { y: 2026, m: 12, d: 20 }, qty: 100, amount: 0 }, { due: { y: 2027, m: 1, d: 10 }, qty: 50, amount: 7000 }, { due: { y: 2026, m: 9, d: 5 }, qty: 2, amount: 20 }, { due: { y: 2027, m: 6, d: 1 }, qty: 9, amount: 9 }], unit: 30 },
  { ledger: '仕入先B', rcv: [], pos: [{ due: { y: 2027, m: 2, d: 1 }, qty: 5, amount: 0 }], unit: 100000 }
], 202612, 1, 2);
assert.equal(sm['仕入先A'][202612].actual, 1000);
assert.equal(sm['仕入先A'][202612].plan, 3000 + 20);   // 単価で補った分＋納期超過の未入荷は当月へ
assert.equal(sm['仕入先A'][202701].plan, 7000);
assert.equal(sm['仕入先A'][202610], undefined);          // 範囲外（2か月前）は数えない
assert.equal(sm['仕入先A'][202706], undefined);
assert.equal(sm['仕入先B'][202702].total, 500000);

// ---- 実棚と帳簿 ----
const cs = IP.codeSet({ codes: ['TC'] });
const tp = IP.tanaByPeriod([
  { period: '2026-09', code: 'TC', wh: '000010', whName: '本社', qty: 300, at: '2026-09-30T05:00:00Z' },
  { period: '2026-09', code: 'TC', wh: '000010', whName: '本社', qty: 20, at: '2026-09-30T06:00:00Z' },
  { period: '2026-09', code: 'TC', wh: '000020', qty: 99, canceled: true },
  { period: '2026-09', code: 'XX', wh: '000010', qty: 5 },
  { period: '2026-10', code: 'TC', wh: '10', qty: 100, at: '2026-10-31T00:00:00Z' }
], [
  { period: '2026-09', ts: '20260930', wh: '000010', code: 'TC', qty: 1 },
  { period: '2026-09', ts: '20260930100000', wh: '000010', code: 'TC', qty: 330 },
  { period: '2026-09', ts: '20260930100000', wh: '000030', code: 'TC', qty: 10 }
], cs);
assert.equal(tp.length, 2);
assert.equal(tp[0].jisseki, 320);
assert.equal(tp[0].book, 340);          // 最新の取り込み分だけ
assert.equal(tp[0].diff, -20);
assert.equal(tp[1].book, null);          // 帳簿のない期間
assert.equal(tp[0].whList.length, 2);
assert.equal(IP.adjustedStock(500, tp[0]), 320 + (500 - 340));
assert.equal(IP.adjustedStock(500, tp[1]), null);

// ---- 実棚起点の予想在庫 ----
const ex = IP.expectedFromAnchor(202609, 1000, { 202610: 100, 202611: 50, 202609: 999 }, { 202610: 30, 202612: 20 }, 202612);
assert.equal(ex.expected, 1000 + 30 - 100 - 50 + 20);
assert.equal(ex.months, 3);
assert.equal(IP.driftFlag(900, 905).level, 'ok');
assert.equal(IP.driftFlag(900, 930).level, 'warn');
assert.equal(IP.driftFlag(900, 990).level, 'big');
assert.equal(IP.driftFlag(900, null), null);

console.log('OK: import_planning_core');
// --- オーダーNoのまとめ・出荷日メモ ---
(function () {
  const IPx = require('../import_planning_core.js');
  const eq = (a, b, m) => { if (JSON.stringify(a) !== JSON.stringify(b)) { console.error('NG', m, JSON.stringify(a), JSON.stringify(b)); process.exit(1); } };
  eq(IPx.parseShipMemo('SHIPPING DATE:1.12.2026'), { y: 2026, m: 12, d: 1 }, 'ship1');
  eq(IPx.parseShipMemo('Shipment date: December 25, 2026'), { y: 2026, m: 12, d: 25 }, 'ship2');
  eq(IPx.parseShipMemo('shippingdate:1st April,2027'), { y: 2027, m: 4, d: 1 }, 'ship3');
  eq(IPx.parseShipMemo('SHIPPING DATE:20TH November 20, 2026'), { y: 2026, m: 11, d: 20 }, 'ship4');
  eq(IPx.parseShipMemo(''), null, 'ship5');
  const g = IPx.groupOrders([
    { no: '1', orderNo: 'A-1', product: 'X', qty: 10, due: { y: 2027, m: 1, d: 5 }, status: '発注済' },
    { no: '2', orderNo: 'A-1', product: 'Y', qty: 5, due: { y: 2027, m: 1, d: 15 }, status: '発注済' },
    { no: '3', orderNo: '', product: 'Z', qty: 7, due: { y: 2026, m: 11, d: 1 }, status: '入荷済' }]);
  eq(g.length, 2, 'grp n'); eq(g[0].qty, 15, 'grp qty'); eq(g[0].pos, ['1', '2'], 'grp pos'); eq(g[0].due.d, 5, 'due min'); eq(g[0].dueMax.d, 15, 'due max'); eq(g[1].status, '入荷済', 'st');
  console.log('OK: orders');
})();
