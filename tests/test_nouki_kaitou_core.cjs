// 納期回答（試作）の計算（nouki_kaitou_core.js）の確認。
// 実データ（Excel・FUJIN のデータ）はリポジトリに置けないので、小さな表を作って確かめる。
//   node tests/test_nouki_kaitou_core.cjs
const assert = require('node:assert/strict');
const path = require('node:path');
const C = require(path.join(__dirname, '../nouki_kaitou_core.js'));

// ---- Excel の日付 ----
assert.equal(C.isoDay(C.xlDate(46357)), '2026-12-01');
assert.equal(C.isoDay(C.xlDate('2026/12/1')), '2026-12-01');
assert.equal(C.xlDate('4月以降'), null);

// ---- Excel の表（引き当て・注残）を、行・列の配列で作る ----
// 日付は 12/1〜12/5 の5日分。G 列（c=6）から。
function makeSheets() {
  const H = {}, O = {};
  const put = (S, r, c, v) => { (S[r] = S[r] || {})[c] = v; };
  put(H, 1, 3, '注残：見本');
  const d0 = 46357; // 2026/12/1
  for (let j = 0; j < 5; j++) put(H, 2, 6 + j, d0 + j);
  put(H, 2, 11, '4月以降');
  // フレーム X：起点在庫 10、毎日 5 作る、12/3 に 30 出る
  const blk = (r, name, stock0, make, order) => {
    put(H, r, 0, name); put(H, r, 1, '＋完成（全周ゴム）'); put(H, r, 2, d0); if (stock0 != null) put(H, r, 3, stock0);
    let s = stock0 || 0; const st = [];
    for (let j = 0; j < 5; j++) { put(H, r, 6 + j, make[j]); put(H, r + 2, 6 + j, order[j]); s += make[j] - order[j]; st.push(s); put(H, r + 3, 6 + j, s); }
    put(H, r + 2, 11, 2); put(H, r + 3, 11, s - 2);
    for (let j = 0; j < 5; j++) put(H, r + 4, 6 + j, Math.min(...st.slice(j), s - 2));
    put(H, r + 4, 11, s - 2);
  };
  blk(4, 'X', 10, [5, 5, 5, 5, 5], [0, 0, 30, 0, 0]);   // 在庫 15,20,-5,0,5 → 4月以降 3
  blk(10, 'Y', null, [0, 0, 0, 0, 0], [0, 0, 0, 0, 0]); // 起点在庫が空
  put(O, 4, 0, 'X'); put(O, 4, 1, d0 + 2); put(O, 4, 2, 'MODEL-A'); put(O, 4, 3, '見本商事'); put(O, 4, 4, 1001); put(O, 4, 5, 15); put(O, 4, 6, 2); put(O, 4, 7, 30);
  const fn = S => (r, c) => (S[r] && S[r][c] != null ? S[r][c] : null);
  return name => (name === '引き当て' ? fn(H) : name === '注残・出荷明細' ? fn(O) : null);
}
const FR = C.parseWorkbook(makeSheets());
assert.equal(FR.dates.length, 5);
assert.deepEqual(FR.frameOrder, ['X', 'Y']);
assert.equal(FR.frames.X.stock0, 10);
assert.equal(FR.frames.Y.stock0, null);
assert.equal(FR.frames.X.after.label, '4月以降');
assert.equal(FR.orders.length, 1);
assert.equal(FR.orders[0].no, '1001');
assert.equal(FR.models['MODEL-A'].frame, 'X');
assert.equal(FR.note, '注残：見本');

// 12/1 時点：見込み在庫の最小は -5（12/3）→ あと 0 枚
const t1 = new Date(2026, 11, 1);
assert.equal(C.frameInfo(FR, 'X', t1).avail, -5);
// 12/4 時点：この先の最小は 0 → 12/5 には 5 → 4月以降は 3
const t4 = new Date(2026, 11, 4);
assert.equal(C.frameInfo(FR, 'X', t4).avail, 0);
assert.equal(C.isoDay(C.frameEarliest(FR, 'X', 3, t4).date), '2026-12-05');
assert.equal(C.frameEarliest(FR, 'X', 6, t4), null);
assert.ok(C.frameInfo(FR, 'Y', t1).noStock);
// 足りないところ：12/1 から見ると 12/3 に −5 → 5 枚足りない
const sh1 = C.frameShort(FR, 'X', t1);
assert.equal(C.isoDay(sh1.first.date), '2026-12-03'); assert.equal(sh1.short, 5);
assert.equal(C.frameShort(FR, 'X', t4).short, 0);
// 工場の要確認は「全注残＞在庫＋全計画」だけ。日ごとに足りない日があっても（12/3 が −5）、全部で足りていれば不足にしない
assert.equal(sh1.totalShort, 0); assert.equal(sh1.total, 3);
{ const keep = FR.frames.X.after.stock; FR.frames.X.after.stock = -4; assert.equal(C.frameShort(FR, 'X', t1).totalShort, 4); FR.frames.X.after.stock = keep; }
// 起点日より前（Excel が空欄）は、起点日からの数字を使う
FR.frames.X.atp[0] = null; FR.frames.X.atp[1] = null;
assert.equal(C.frameInfo(FR, 'X', t1).avail, -5);

// ---- FUJIN のデータ（ハンドル・キャスター） ----
const PL = {
  dates: ['2026-11-30', '2026-12-01', '2026-12-02', '2026-12-03', '2026-12-04'], today: 1,
  items: {
    H1: { name: 'ハンドルH', stock: 4, ev: [[2, 'plan', 10, { done: 0 }], [3, 'req', 6, {}], [0, 'req', 2, { late: true }]] },
    C1: { name: 'キャスターC', stock: 100, ev: [[2, 'ord', 8, { p: 'MODEL-A', c: '見本商事', no: '1001', q: 2, per: 4 }]] }
  },
  models: { 'MODEL-A': { name: '見本', lt: 2, parts: [['F1', 2, 'frame'], ['H1', 1, 'handle'], ['C1', 4, 'caster']] } }
};
PL.items.F1 = { name: 'ﾌﾚｰﾑ X FULL ASSY', stock: 0, ev: [] };
// 遅れの出（2）は本日に出す：4-2=2, +10=12, -6=6, 6 → 最小は本日の 2
const c = C.plCalc(PL, 'H1');
assert.deepEqual(c.bal.slice(1), [2, 12, 6, 6]);
assert.equal(c.atp[1], 2);
assert.equal(C.isoDay(C.plEarliest(PL, 'H1', 5).date), '2026-12-02');
assert.equal(C.plOrders(PL, 'C1')[0].cust, '見本商事');

// ---- 型式の回答 ----
// フレーム F1 は名前に「X」を含むので Excel の X を使う（取数 2）
const a = C.answer(FR, PL, 'model-a', 1, t4);
assert.equal(a.model, 'MODEL-A');
assert.equal(a.parts.length, 3);
const fp = a.parts.find(p => p.kind === 'frame');
assert.equal(fp.frame, 'X'); assert.equal(fp.src, 'Excel'); assert.equal(fp.units, 0);
assert.equal(C.isoDay(fp.when.date), '2026-12-05');           // 2枚 → 12/5
assert.equal(a.neck.kind, 'frame');
assert.equal(C.isoDay(a.ready), '2026-12-05');               // 部品がそろう日（ハンドル 12/1、キャスター 12/1）
assert.equal(C.isoDay(a.ship), '2026-12-08');                // 12/5 は土曜。組立2営業日で 12/7(月)・12/8(火)

// 1つの型式が2つのフレームを使う（トレー付き）：注残に同じ型式が X と Y の両方で出る → 両方を部品に入れる
const sh2 = makeSheets();
const base = sh2('注残・出荷明細');
const O2 = (r, c) => { const m = { 5: { 0: 'X', 1: 46359, 2: 'MODEL-B', 3: '見本商事', 4: 1002, 5: 2, 6: 1, 7: 2 }, 6: { 0: 'Y', 1: 46359, 2: 'MODEL-B', 3: '見本商事', 4: 1002, 5: 2, 6: 2, 7: 4 } }; return m[r] && m[r][c] != null ? m[r][c] : base(r, c); };
const FR2 = C.parseWorkbook(n => (n === '注残・出荷明細' ? O2 : sh2(n)));
assert.deepEqual(FR2.models['MODEL-B'].frames, [{ frame: 'X', per: 1 }, { frame: 'Y', per: 2 }]);
assert.equal(FR2.models['MODEL-B'].frame, 'X');
const a2 = C.answer(FR2, null, 'MODEL-B', 1, t4);
assert.deepEqual(a2.parts.map(p => p.frame).sort(), ['X', 'Y']);
assert.equal(a2.parts.find(p => p.frame === 'Y').per, 2);

// 見本データでも答えが出る
const S = C.sample(new Date(2026, 10, 27));
const b = C.answer(S.FR, S.PL, 'SAMPLE-200', 5, new Date(2026, 10, 27));
assert.ok(b && b.parts.length === 4);
assert.equal(C.modelList(S.FR, S.PL).length, 3);
// ---- 管理表（工程ごとの計画・実績） ----
// 3行目：D〜L は月別などの列、M 列（c=12）から 11/1〜12/31 の日付。6行目が見出し。7行目から 計画・実績 の 2 行ずつ
function makeKanri() {
  const K = {}, put = (r, c, v) => { (K[r] = K[r] || {})[c] = v; };
  const d0 = 46327; // 2026/11/1
  put(2, 7, '11月'); for (let j = 0; j < 61; j++) put(2, 12 + j, d0 + j);
  put(5, 0, '品目'); put(5, 1, '工程'); put(5, 2, '区分');
  const day = n => 12 + n - 1;               // 11月 n 日の列
  // 実際の DA 全周ゴムの形：計画 11/7 57・11/27 69・11/30 68・12/2 69、実績 11/7 57・11/26 21・11/27 92
  put(6, 0, 'DA'); put(6, 1, '全周ゴム'); put(6, 2, '計画'); put(7, 0, 'DA'); put(7, 1, '全周ゴム'); put(7, 2, '実績');
  put(6, day(7), 57); put(6, day(27), 69); put(6, day(30), 68); put(6, day(32), 69);
  put(7, day(7), 57); put(7, day(26), 21); put(7, day(27), 92);
  // 空き枠（品目が空）は読まない
  put(8, 1, '絞り(入荷)'); put(8, 2, '計画'); put(9, 1, '絞り(入荷)'); put(9, 2, '実績');
  put(10, 0, 'DG8'); put(10, 1, '袖穴'); put(10, 2, '計画'); put(11, 0, 'DG8'); put(11, 1, '袖穴'); put(11, 2, '実績');
  const Hl = {}; const hp = (r, c, v) => { (Hl[r] = Hl[r] || {})[c] = v; };
  hp(0, 0, '日付'); hp(1, 0, '2026/11/1'); hp(1, 2, '休業'); hp(2, 0, '2026/11/2'); hp(2, 2, '出勤'); hp(3, 0, '2026/11/7'); hp(3, 2, '出勤');
  const fn = S => (r, c) => (S[r] && S[r][c] != null ? S[r][c] : null);
  return { K: fn(K), H: fn(Hl) };
}
const KS = makeKanri();
const KR = C.parseKanri(n => (n === '管理表' ? KS.K : null));
assert.equal(KR.dates.length, 61);
assert.equal(C.isoDay(KR.dates[0]), '2026-11-01');
assert.deepEqual(KR.items, ['DA', 'DG8']);
assert.equal(KR.rows.length, 2);
const k30 = C.kanriCalc(KR.dates, KR.rows[0].plan, KR.rows[0].act, new Date(2026, 10, 30));
assert.equal(k30.land, 238);      // 実績 170 ＋ 今日の計画 68
{ const a2 = KR.rows[0].act.slice(); a2[29] = 20;    // 今日（11/30）の実績を入れても着地は変わらない（今日は計画で数える）
  assert.equal(C.kanriCalc(KR.dates, KR.rows[0].plan, a2, new Date(2026, 10, 30)).land, 238); }
assert.equal(k30.delay, 44);      // 昨日までの 実績 170 − 計画 126
assert.equal(k30.next, 69);       // 12月の計画
// 挽回分：11/27 計画 94・実績 33（遅れ 61）→ 12/1 に「0+61」を入れて 61 作れば遅延 0。作る前は遅れ 61・挽回予定 61
{
  const dd = []; for (let i = 0; i < 10; i++) dd.push(new Date(2026, 10, 25 + i));
  const p = new Array(10).fill(null), a = new Array(10).fill(null), rc = new Array(10).fill(null);
  p[2] = 94; a[2] = 33;                          // 11/27
  const c1 = C.kanriCalc(dd, p, a, new Date(2026, 10, 30), null, rc);
  assert.equal(c1.delay, -61);
  p[6] = 61; rc[6] = 61;                          // 12/1 に挽回 61（計画のマス「+61」）
  const c2 = C.kanriCalc(dd, p, a, new Date(2026, 10, 30), null, rc);
  assert.equal(c2.delay, -61); assert.equal(c2.recPlan, 61);
  a[6] = 61;
  const c3 = C.kanriCalc(dd, p, a, new Date(2026, 11, 2), null, rc);
  assert.equal(c3.delay, 0); assert.equal(c3.recPlan, 0);
  // 挽回を入れない（普通の計画 61）なら遅れ 61 のまま
  assert.equal(C.kanriCalc(dd, p, a, new Date(2026, 11, 2)).delay, -61);
}
// 今日の実績を入れたら、今日の分も遅延に入る（入れるまでは昨日まで）
{
  const dd = []; for (let i = 0; i < 5; i++) dd.push(new Date(2026, 11, 1 + i));
  const p = [10, 20, 20, null, null], a = [10, null, null, null, null];
  const t = new Date(2026, 11, 2);
  let c = C.kanriCalc(dd, p, a, t); assert.equal(c.delay, 0); assert.equal(c.withToday, false);
  a[1] = 12; c = C.kanriCalc(dd, p, a, t); assert.equal(c.delay, -8); assert.equal(c.withToday, true);   // 今日 計画 20・実績 12 → 遅れ 8
}
assert.deepEqual(C.parsePlanCell('94+61'), { total: 155, rec: 61 });
assert.deepEqual(C.parsePlanCell('+61'), { total: 61, rec: 61 });
assert.deepEqual(C.parsePlanCell('４２－４２'), { total: 0, rec: -42 });
assert.deepEqual(C.parsePlanCell('94'), { total: 94, rec: null });
assert.equal(C.parsePlanCell(''), null); assert.equal(C.parsePlanCell('abc'), undefined); assert.equal(C.parsePlanCell('5-9'), undefined);
assert.equal(C.planText(155, 61), '94+61'); assert.equal(C.planText(0, -42), '42-42'); assert.equal(C.planText(94, null), '94');
// 保存形式（frame_kanri.json）の行き来
{
  const js = C.kanriToJson({ dates: KR.dates, rows: [{ item: 'DA', proc: '全周ゴム', note: '', plan: KR.rows[0].plan, rec: [], act: KR.rows[0].act }] }, { savedAt: 'x' });
  assert.equal(js.from, '2026-11-01'); assert.equal(js.rows[0].plan['2026-11-27'], 69);
  const back = C.kanriFromJson(js);
  assert.deepEqual(C.kanriFromJson(Object.assign({}, js, { caps: { スポット: 100 } })).caps, { スポット: 100 });
  assert.deepEqual(C.kanriFromJson(Object.assign({}, js, { counts: { DA: { "2026-12-02": 90 } } })).counts, { DA: { "2026-12-02": 90 } });   // 実棚も読み書きで残る
  assert.deepEqual(C.kanriToJson({ dates: back.dates, rows: back.rows, counts: { DA: { "2026-12-02": 90 } } }).counts, { DA: { "2026-12-02": 90 } });
  assert.equal(back.dates.length, 61); assert.equal(back.rows[0].plan[26], 69); assert.equal(back.rows[0].act[26], 92); assert.deepEqual(back.items, ['DA']);
}
assert.deepEqual(k30.months[0], { y: 2026, m: 11, plan: 194, act: 170 });
assert.equal(C.actState(KR.dates[26], 69, 92, new Date(2026, 10, 30)), '');
assert.equal(C.actState(KR.dates[29], 68, null, new Date(2026, 10, 30)), '');      // 今日はまだ未入力でよい
assert.equal(C.actState(KR.dates[26], 69, null, new Date(2026, 10, 30)), 'miss');
const HOL = C.parseHolidays(n => (n === '休日' ? KS.H : null));
assert.ok(C.isOff(HOL, new Date(2026, 10, 1)));
assert.ok(!C.isOff(HOL, new Date(2026, 10, 7)));   // 土曜でも出勤日
assert.equal(C.itemGroup('DG8'), 'DG');
assert.ok(C.frameInGroup('DL', 'DX・DMトレー') && C.frameInGroup('DMトレー', 'DX・DMトレー') && C.frameInGroup('SMトレー', 'SL・SMトレー') && C.frameInGroup('DG6', 'DG') && !C.frameInGroup('DA', 'DG'));
// 管理表が無くても引き当ては読める
assert.equal(FR.kanri, null);

// 注残の下の「■出荷実績」のまとまりは注残に入れない
const sh3 = makeSheets(), base3 = sh3('注残・出荷明細');
const O3 = (r, c) => { const m = { 6: { 0: '■出荷実績' }, 7: { 0: 'フレーム' }, 8: { 0: 'X', 1: 46350, 2: 'MODEL-Z', 5: 9 } }; return m[r] && m[r][c] != null ? m[r][c] : base3(r, c); };
const FR3 = C.parseWorkbook(n => (n === '注残・出荷明細' ? O3 : sh3(n)));
assert.equal(FR3.orders.length, 1);
// 出荷実績は見出しの名前で列を探して読む
const O4 = (r, c) => { const m = { 6: { 0: '■出荷実績（売上）' }, 7: { 0: 'フレーム', 1: '出荷日', 2: '型式', 3: '客先', 4: '伝票No', 5: '台数', 6: '取数', 7: 'フレーム枚数' }, 8: { 0: 'X', 1: 46350, 2: 'MODEL-Z', 3: '見本商事', 4: 77, 5: 3, 6: 2, 7: 6 } }; return m[r] && m[r][c] != null ? m[r][c] : base3(r, c); };
const FR4 = C.parseWorkbook(n => (n === '注残・出荷明細' ? O4 : sh3(n)));
assert.equal(FR4.orders.length, 1);
assert.equal(FR4.ships.length, 1);
assert.deepEqual([FR4.ships[0].frame, C.isoDay(FR4.ships[0].ship), FR4.ships[0].no, FR4.ships[0].need], ['X', '2026-11-24', '77', 6]);
// 今の Excel の形：出荷実績は注残の右（K 列＝c10 から）。見出しは 4 行目（r=3）
const O5 = (r, c) => { const m = { 3: { 10: 'フレーム', 11: '売上日', 12: '型式', 13: '客先', 14: '受注No', 15: '台数', 16: '取数', 17: 'フレーム枚数' }, 4: { 10: 'X', 11: 46328, 12: 'MODEL-Z', 13: '見本商事', 14: 25728, 15: 2, 16: 2, 17: 4 }, 5: { 10: 'Y', 11: 46329, 12: 'MODEL-Q', 15: 1, 16: 1, 17: 1 } }; return m[r] && m[r][c] != null ? m[r][c] : base3(r, c); };
const FR5 = C.parseWorkbook(n => (n === '注残・出荷明細' ? O5 : sh3(n)));
assert.equal(FR5.orders.length, 1);
assert.equal(FR5.ships.length, 2);
assert.deepEqual([FR5.ships[0].frame, C.isoDay(FR5.ships[0].ship), FR5.ships[0].no, FR5.ships[0].need], ['X', '2026-11-02', '25728', 4]);

// ---- 注残・出荷実績・見込み在庫を SMILE のデータから計算する ----
const bomCsv = '\uFEFF親品目ｺｰﾄﾞ\t子品目ｺｰﾄﾞ\tﾀﾞﾐｰ構成区分\t展開ｽﾄｯﾌﾟ区分\t製番\t使用禁止日\t失効日\t取数(分子)\t取数(分母)\n' +
  'UDALS\tSUBDA\t0\t0\t\t\t\t1\t1\n' +          // UDALS → 中間品 → DA フレーム 1 枚
  'SUBDA\t21061401000V\t0\t0\t\t\t\t1\t1\n' +
  'DAT2\t21061401000\t0\t0\t\t\t\t2\t1\n' +    // DA-T2 は DA 2 枚
  'DAT2\tOLD\t0\t0\t\t20200101\t\t1\t1\n' +      // 使用禁止は読まない
  'DMBT3DX\t21062001000\t0\t0\t\t\t\t1\t1\n' +
  'DMBT3DX\t21062002000\t0\t0\t\t\t\t2\t1\n' +   // トレーは構成マスタの取数で（BT3 は 2 枚）
  'SMBT2\t21125001000\t0\t0\t\t\t\t1\t1\n' +
  'SMBT2\t21114502000\t0\t0\t\t\t\t1\t1\n';
const BOM = C.parseBom(bomCsv, new Date(2026, 10, 30));
assert.deepEqual(BOM.UDALS, { SUBDA: 1 }); assert.equal(BOM.DAT2.OLD, undefined);
assert.deepEqual(C.framesOf('UDALS', BOM), { DA: 1 });
assert.deepEqual(C.framesOf('DAT2', BOM), { DA: 2 });
assert.deepEqual(C.framesOf('DAT2/T', BOM), { DA: 2 });            // 末尾の /T は元の型式で
assert.deepEqual(C.framesOf('DMBT3DX', BOM), { DL: 1, 'DMトレー': 2 });
assert.deepEqual(C.framesOf('SMBT2', BOM), { SL: 1, 'SMトレー': 1 });
assert.deepEqual(C.framesOf('DMBT2NOBOM', BOM), {});                // 構成に無ければ名前では数えない
const hist = {
  sales_order_details: {
    '27001': { header: { shipment_date: '2026/11/27', due_date: '2026/11/27', order_date: '2026/11/10', customer_alias: '見本商事' }, lines: [{ code: 'UDALS', qty: 5, sold_qty: 2, remaining_qty: 3 }] },  // 期限切れ 3
    '27002': { header: { shipment_date: '2026/12/02', customer_alias: '例示物流' }, lines: [{ code: 'DAT2', qty: 10, sold_qty: 0, remaining_qty: 10 }, { code: 'XYZ', remaining_qty: 4 }] },
    '27003': { header: { shipment_date: '2027/01/15' }, lines: [{ code: 'UDALS', remaining_qty: 7 }] }   // 表の期間の後
  },
  items: { UDALS: { sales: [{ date: '2026/11/28', qty: 4, sales_no: 'S1' }, { date: '2026/11/30', qty: 1 }] } }
};
const D = C.ordersFromHistory(hist, BOM);
assert.equal(D.orders.length, 3); assert.equal(D.orders[1].need, 20);
assert.equal(D.ships.length, 2);
// 管理表：11/28〜12/5、DA 全周ゴム 計画 12/1 に 30、実績 11/28 に 2
const kd = []; for (let i = 0; i < 8; i++) kd.push(new Date(2026, 10, 28 + i));
const nul = () => new Array(8).fill(null);
const kp = nul(), ka = nul(); kp[3] = 30; ka[0] = 2;
const KAN = { dates: kd, rows: [{ item: 'DA', proc: '全周ゴム', plan: kp, act: ka }], items: ['DA'] };
const AL = C.buildAlloc(KAN, [{ name: 'DA', start: new Date(2026, 10, 28), stock: 10 }], D, new Date(2026, 10, 30));
const fa = AL.frames.DA;
// 全周ゴムが終わった日の翌日から使える。
// 11/28：10−4＝6、11/29：11/28 の完成2 を足して 8、11/30（今日）：今日出た1と期限切れ3を引く 8−1−3＝4、
// 12/1：計画30 から先に作った2を引いた 28 はまだ使えない 4、12/2：＋28−20＝12 … 1月以降 −7 → 5
assert.deepEqual(fa.stock.slice(0, 5), [6, 8, 4, 4, 12]);
assert.equal(fa.avail[4], 28);
assert.equal(fa.ahead, 2); assert.equal(fa.make[3], 28);
assert.equal(fa.order[0], 3);                          // 期限切れは元の出荷予定日（表の最初の日）に出す
assert.equal(fa.after.order, 7); assert.equal(fa.after.stock, 5);
assert.equal(fa.atp[2], 4); assert.equal(fa.atp[4], 5);
assert.equal(AL.models.DAT2.frames[0].per, 2);
assert.deepEqual(C.parseStockCfg({ frames: [{ name: 'DA', start: '2026-11-28', stock: 139 }] })[0].stock, 139);
// 出荷実績は ship_index.json（毎時）から。注残を作った日以降に出た分は注残からも引く（二重に引かない）
const hist2 = Object.assign({}, hist, { as_of: '2026/11/30' });
const SI = { ships: [{ date: '2026-11-30', juchu: '27002', custName: '例示物流', lines: [['DAT2', 'DA-T2', '4', '27002']] }, { date: '2026-11-29', lines: [['UDALS', 'x', '2', '26000']] }] };
const D2 = C.ordersFromHistory(hist2, BOM, SI);
assert.equal(D2.ships.length, 2);
assert.equal(D2.orders.find(o => o.no === '27002' && o.model === 'DAT2').qty, 6);   // 10 − 今日出た 4
assert.equal(D2.ships.find(x => x.model === 'DAT2').need, 8);

// ---- 受注入力日・納期（受注明細出力.csv を後ろから読む） ----
(async () => {
  const csv = '\uFEFF受注日付\t受注№\t品目\t納期\n20261101\t000123\tA\t20261215\n20261105\t124\tB\t2026/12/20\n';
  const buf = new TextEncoder().encode(csv);
  const bytes = async (a, b) => buf.slice(a, b + 1);
  const m = await C.juchuDates(bytes, buf.length, ['123', '124', '999'], {});
  assert.equal(C.isoDay(m['123'].od), '2026-11-01');
  assert.equal(C.isoDay(m['124'].due), '2026-12-20');
  assert.equal(m['999'], null);
  console.log('ok');
})();

// ---- 引き当て：挽回分で先行・遅れを直したときに二重に引かない ----
{
  const kd = []; for (let i = 0; i < 6; i++) kd.push(new Date(2026, 10, 27 + i));   // 11/27〜12/2、今日 11/30（i=3）
  const nul = () => new Array(6).fill(null);
  const mk = (plan, rec, act) => ({ dates: kd, rows: [{ item: 'DA', proc: '全周ゴム', plan, rec, act }], items: ['DA'] });
  const none = { orders: [], ships: [] };
  // 先行 42（計画 50・実績 92）→ 先の計画 42 を工場が「42-42」（＝0）にした：これ以上は引かない
  let p = nul(), r = nul(), a = nul(); p[0] = 50; a[0] = 92; p[4] = 0; r[4] = -42;
  let al = C.buildAlloc(mk(p, r, a), [{ name: 'DA', start: kd[0], stock: 0 }], none, kd[3]);
  assert.equal(al.frames.DA.ahead, 0); assert.equal(al.frames.DA.make[4], 0);
  // 工場が直さなかったとき（先の計画 42 のまま）：自動で 42 引く
  p = nul(); r = nul(); a = nul(); p[0] = 50; a[0] = 92; p[4] = 42;
  al = C.buildAlloc(mk(p, r, a), [{ name: 'DA', start: kd[0], stock: 0 }], none, kd[3]);
  assert.equal(al.frames.DA.make[4], 0);
}
// ---- 会社の共通予定表 → 休み ----
{
  const ev = [{ subject: '会社休日', start: '2026-12-07T00:00:00', end: '2026-12-08T00:00:00', allDay: true },
              { subject: '土曜出社', start: '2026-12-05T00:00:00', end: '2026-12-06T00:00:00', allDay: true },
              { subject: '年末年始休日', start: '2026-12-29T00:00:00', end: '2027-01-04T00:00:00', allDay: true },
              { subject: '朝礼', start: '2026-12-01T09:00:00', end: '2026-12-01T09:30:00', allDay: false }];
  const h = C.holidaysFromEvents(ev, new Date(2026, 11, 1), new Date(2027, 0, 10));
  assert.ok(!C.isOff(h, new Date(2026, 11, 1)));     // 火・朝礼は休みではない
  assert.ok(!C.isOff(h, new Date(2026, 11, 5)));     // 土曜出社
  assert.ok(C.isOff(h, new Date(2026, 11, 6)));      // 日
  assert.ok(C.isOff(h, new Date(2026, 11, 7)));      // 会社休日（月）
  assert.ok(C.isOff(h, new Date(2027, 0, 1)) && C.isOff(h, new Date(2027, 0, 3)) && !C.isOff(h, new Date(2027, 0, 4)));
}
console.log('ok2');

// ---- 機種ごとの工程（FUJINの品目手順に合わせる）：SA は全周ゴムで終わり、SL・SMトレーはスポットで終わり ----
{
  assert.equal(C.finalProc('SA'), '全周ゴム'); assert.equal(C.finalProc('SL'), 'スポット'); assert.equal(C.finalProc('SMトレー'), 'スポット');
  assert.equal(C.finalProc('DA'), '全周ゴム'); assert.equal(C.finalProcOf('DL'), '全周ゴム');
  const z = n => new Array(n).fill(null);
  const mk = (item, proc, plan) => ({ item, proc, note: '', plan: plan || {}, rec: {}, act: {} });
  const js = { kind: 'frame_kanri', version: 1, from: '2026-12-01', to: '2026-12-03', rows: [
    mk('SL', '絞り'), mk('SL', '袖穴'), mk('SL', '裾切り', { '2026-12-02': 5 }), mk('SL', 'スポット', { '2026-12-02': 7 }),
    mk('SL', '全周ゴム'), mk('SL', '鍍金出し'), mk('SL', '鍍金戻り'),                     // 入力のない余分な行は外れる
    mk('SMトレー', 'スポット'), mk('SMトレー', '鍍金出し'), mk('SMトレー', '全周ゴム'),    // 絞り・袖穴が足され、鍍金・全周ゴムは外れる
    mk('DMトレー', '全周ゴム'), mk('SA', '全周ゴム', { '2026-12-03': 9 }), mk('SA', '鍍金出し', { '2026-12-02': 1 })   // DMトレーはそのまま。SA の入力ありの余分な行は残す
  ] };
  const K = C.kanriFromJson(js), by = it => K.rows.filter(r => r.item === it).map(r => r.proc).join('>');
  assert.equal(by('SL'), 'スポット');
  assert.equal(by('SMトレー'), 'スポット');
  assert.equal(by('SL・SMトレー'), '絞り(入荷)>袖穴>裾切り');
  assert.equal(K.rows.find(r => r.item === 'SL・SMトレー' && r.proc === '裾切り').plan[1], 5);   // SL の裾切りの計画はまとめた行へ
  assert.ok(K.rows.findIndex(r => r.item === 'SL・SMトレー') < K.rows.findIndex(r => r.item === 'SL'));
  assert.equal(by('DMトレー'), '全周ゴム');
  assert.equal(by('SA'), '絞り(内作)>袖穴>スポット>全周ゴム>鍍金出し');
  const again = C.kanriFromJson(C.kanriToJson(K, {}));                                      // 保存して読み直しても同じ
  assert.equal(again.rows.map(r => r.item + r.proc).join(), K.rows.map(r => r.item + r.proc).join());
}
// DL（DX）と DMトレー：絞り・袖穴をまとめ、数字は足して引き継ぐ
{
  const mk = (item, proc, plan, act) => ({ item, proc, note: '', plan: plan || {}, rec: {}, act: act || {} });
  const K = C.kanriFromJson({ kind: 'frame_kanri', version: 1, from: '2026-12-01', to: '2026-12-02', rows: [
    mk('DA', '全周ゴム'), mk('DX', '絞り(入荷)', { '2026-12-01': 10 }, { '2026-12-01': 8 }), mk('DX', '袖穴', { '2026-12-02': 4 }), mk('DX', 'スポット'), mk('DX', '全周ゴム'),
    mk('DMトレー', '袖穴', { '2026-12-02': 3 }), mk('DMトレー', 'スポット') ] });
  const by = it => K.rows.filter(r => r.item === it).map(r => r.proc).join('>');
  assert.equal(by('DX・DMトレー'), '絞り(入荷)>袖穴');
  assert.equal(by('DX'), 'スポット>全周ゴム');
  assert.equal(by('DMトレー'), 'スポット');
  const g = p => K.rows.find(r => r.item === 'DX・DMトレー' && r.proc === p);
  assert.equal(g('絞り(入荷)').plan[0], 10); assert.equal(g('絞り(入荷)').act[0], 8); assert.equal(g('袖穴').plan[1], 7);
  assert.equal(K.rows[1].item, 'DX・DMトレー');                                     // DX の前に来る
  assert.equal(K.rows.slice(1, 6).map(r => r.item + ':' + r.proc).join(','), 'DX・DMトレー:絞り(入荷),DX・DMトレー:袖穴,DX:スポット,DMトレー:スポット,DX:全周ゴム');   // 工程ごとに交互
  assert.equal(C.itemGroup('DMトレー'), 'DX・DMトレー'); assert.equal(C.itemGroup('SL'), 'SL・SMトレー');
  const again = C.kanriFromJson(C.kanriToJson(K, {}));
  assert.equal(again.rows.map(r => r.item + r.proc + r.plan.join()).join(), K.rows.map(r => r.item + r.proc + r.plan.join()).join());
}
{ const mk = (item, proc) => ({ item, proc, note: '', plan: {}, rec: {}, act: {} });
  const K = C.kanriFromJson({ kind: 'frame_kanri', version: 1, from: '2026-12-01', to: '2026-12-01', rows: [mk('DG', 'フレーム絞り'), mk('DG8', '袖穴'), mk('DG6', '袖穴'), mk('DG8', 'スポット'), mk('DG6', 'スポット'), mk('DA', '全周ゴム')] });
  assert.equal(K.rows.slice(0, 6).map(r => r.item + ':' + r.proc).join(','), 'DG:絞り(入荷),DG8:袖穴,DG6:袖穴,DG8:スポット,DG6:スポット,DA:全周ゴム'); }
console.log('ok-proc');

/* ok-buffer：予備10 */
(function () {
  const NC3 = require('../nouki_kaitou_core.js'), assert = require('assert');
  assert.strictEqual(NC3.BUFFER, 10);
  const d = [new Date(2026, 11, 1), new Date(2026, 11, 2), new Date(2026, 11, 3)];
  const FR = { dates: d, frames: { DA: { name: 'DA', stock0: 12, avail: [0, 0, 18], make: [0, 18, 0], stock: [12, 12, 30], atp: [12, 12, 30], after: { label: '以降', stock: 30, atp: 30 } } },
    orders: [], models: { UDALS: { model: 'UDALS', frame: 'DA', per: 1 } } };
  const a = NC3.answer(FR, null, 'UDALS', 4, d[0]);
  assert.strictEqual(+a.ready, +d[0]);            // 実数なら今日そろう
  assert.strictEqual(+a.buf.ready, +d[2]);        // 予備10を残すと 12/3
  assert.strictEqual(a.buf.units, 2);             // 12-10=2台分
  console.log('ok-buffer');
})();

/* ok-procno：計画の工程 → FUJIN の品目コード・手順№ */
(function () {
  const NC2 = require('../nouki_kaitou_core.js');
  const csv = '品目ｺｰﾄﾞ,品目名,手順№,優先№,工程ｺｰﾄﾞ,工程名,内外区分,内外区分名\n' +
    '21061401000,DAﾌﾚｰﾑFullASSY,1,1,000110,ﾀﾞﾝﾃﾞｨ全周ｺﾞﾑ他,0,社内\n' +
    '21061401000,DAﾌﾚｰﾑFullASSY,2,1,000111,ﾏｯﾄ貼り,0,社内\n' +
    '21061401004,DAﾌﾚｰﾑASSY/ ﾒｯｷ,1,1,100004,外注 ﾕﾆｸﾛﾒｯｷ,1,社外\n' +
    '21061401002,DAﾌﾚｰﾑ/ ｽﾎﾟｯﾄ溶接,1,1,000105,Hﾅｯﾄ/Fｽﾎﾟｯﾄ,0,社内\n' +
    '21061401001,DAﾌﾚｰﾑ/ 袖孔,1,1,000104,ﾌﾚｰﾑ袖孔,0,社内\n' +
    '21061401001-A,DAﾌﾚｰﾑ/ ﾌﾟﾚｽ,1,1,100001,外注 ﾌﾚｰﾑﾌﾟﾚｽ,1,社外\n' +
    '21061401006,DAﾊﾘASSY/ 袖孔,1,1,000107,ﾊﾘ袖孔,0,社内\n';
  const bom = { '21061401000': { '21061401004': 1 }, '21061401004': { '21061401002': 1 }, '21061401002': { '21061401006': 1, '21061401001': 1 }, '21061401001': { '21061401001-A': 1 } };
  const info = NC2.buildProcInfo(csv, bom);
  const a = (item, proc) => NC2.procInfoOf(info, item, proc);
  const assert = require('assert');
  assert.strictEqual(a('DA', '全周ゴム').code, '21061401000');
  assert.strictEqual(a('DA', '全周ゴム').no, '1');
  assert.strictEqual(a('DA', '鍍金出し').code, '21061401002');      // 鍍金屋へ支給する SubASSY（紐付け表）
  assert.ok(a('DA', '鍍金出し').note);
  assert.strictEqual(a('DA', '鍍金戻り').code, '21061401004');
  assert.strictEqual(a('DA', 'スポット').code, '21061401002');
  assert.strictEqual(a('DA', '袖穴').code, '21061401001');          // ハリ袖孔（…006）ではない
  assert.strictEqual(a('DA', '絞り').code, '21061401001-A');
  assert.strictEqual(a('DA', '絞り(入荷)').code, '21061401001-A');
  assert.strictEqual(a('DA', 'コーナーカット'), null);
  assert.strictEqual(a('DG8', '全周ゴム').code, '21081901000');     // 紐付け表の品目は品目手順に無くても出す
  assert.strictEqual(a('DG8', '全周ゴム').no, '');
  assert.strictEqual(a('DA', '梁絞り'), null);                     // ハリのプレスはこのテストの構成に無い
  const info2 = NC2.buildProcInfo('品目ｺｰﾄﾞ,品目名,手順№,優先№,工程ｺｰﾄﾞ,工程名,内外区分,内外区分名\n' +
    '21081901000,DG8,1,1,1,ﾀﾞﾝﾃﾞｨ全周ｺﾞﾑ他,0,社内\n21081901002-A,DGﾌﾚｰﾑ/ﾌﾟﾚｽ,1,1,1,外注 ﾌﾚｰﾑﾌﾟﾚｽ,1,社外\n21081901006-A,DGﾊﾘ/絞り,1,1,1,外注 ﾊﾘ絞り,1,社外\n',
    { '21081901000': { '21081901002-A': 1, '21081901006-A': 1 } });
  assert.strictEqual(NC2.procInfoOf(info2, 'DG', 'フレーム絞り').code, '21081901002-A');
  assert.strictEqual(NC2.procInfoOf(info2, 'DG', '梁絞り').code, '21081901006-A');
  /* 紐付け表：DG8・DG6 の袖穴はハリの袖孔（共通のフレーム袖孔ではない）／v27 の品目があれば並べて出す／手順2つは合う方の№ */
  const info3 = NC2.buildProcInfo('品目ｺｰﾄﾞ,品目名,手順№,優先№,工程ｺｰﾄﾞ,工程名,内外区分,内外区分名\n' +
    '21081901002,DGﾌﾚｰﾑ/ 袖孔,1,1,1,ﾌﾚｰﾑ袖孔,0,社内\n21081901006,DGﾊﾘ/ 袖孔,1,1,1,ﾊﾘ袖孔,0,社内\n21082001003,DG6ﾊﾘ/ 袖孔,1,1,1,ﾊﾘ袖孔,0,社内\n' +
    '21062001000,DXﾌﾚｰﾑFullASSY,1,1,1,ﾏｯﾄ貼り,0,社内\n21062001000,DXﾌﾚｰﾑFullASSY,2,1,1,ﾀﾞﾝﾃﾞｨ全周ｺﾞﾑ他,0,社内\n' +
    '21091801003-A,DHﾌﾚｰﾑ/ ﾌﾟﾚｽ(外),1,1,1,外注 ﾌﾚｰﾑ絞り,1,社外\n21091801003VA,DHﾌﾚｰﾑ/ ﾌﾟﾚｽ(外)v27,1,1,1,外注 ﾌﾚｰﾑ絞り,1,社外\n',
    { '21081901000': { '21081901001': 1 }, '21081901001': { '21081901002': 1, '21081901006': 1 } });
  const b = (item, proc) => NC2.procInfoOf(info3, item, proc);
  assert.strictEqual(b('DG8', '袖穴').code, '21081901006');
  assert.strictEqual(b('DG6', '袖穴').code, '21082001003');
  assert.strictEqual(b('DX', '全周ゴム').no, '2');
  assert.strictEqual(b('DH', '絞り(入荷)').code, '21091801003-A／21091801003VA');
  assert.strictEqual(b('SL・SMトレー', '裾切り').code, '21125001000-1');
  assert.strictEqual(b('SMトレー', 'スポット').code, '21114502000');
  console.log('ok-procno');
})();

/* ok-lift：第三工場（リフト・レベラー） */
(function () {
  const L = require('../nouki_kaitou_core.js'), assert = require('assert');
  assert.strictEqual(L.finalProc('UDL25'), '完組');
  assert.strictEqual(L.PROCS_OF.UDL25[0], 'テーブル・ロボット溶接');
  assert.strictEqual(L.PROCS_OF.UDLV25[0], 'テーブル・ロボット溶接');
  assert.strictEqual(L.PROCS_OF.UDLV25[3], 'シザー・入荷');
  { const d = [new Date(2026, 11, 1)]; const K = L.kanriFromJson({ kind: 'frame_kanri', from: '2026-12-01', to: '2026-12-01', rows: [{ item: 'UDLV25', proc: 'テーブル・入荷', plan: { '2026-12-01': 3 }, act: {} }] }); assert.ok(K.rows.some(r => r.item === 'UDLV25' && r.proc === 'テーブル・ロボット溶接' && r.plan[0] === 3)); assert.ok(!K.rows.some(r => r.proc === 'テーブル・入荷')); }
  assert.strictEqual(L.PROCS_OF.UDLV25.length, 10);
  assert.strictEqual(L.factoryOf('UDA50'), '3');
  assert.strictEqual(L.factoryOf('DA'), '1');
  assert.deepStrictEqual(L.framesOf('UDL25/E', {}), { UDL25: 1 });
  assert.deepStrictEqual(L.framesOf('UDLV15/T', {}), { UDLV15: 1 });
  assert.deepStrictEqual(L.framesOf('UDL25/SW', {}), {});
  assert.deepStrictEqual(L.framesOf('UDA50/PART', {}), {});
  assert.strictEqual(L.itemGroup('UDA35W'), 'UDA35W');
  console.log('ok-lift');
})();

/* ok-prep：AB・GB・AST は2週間 */
(function () {
  const P = require('../nouki_kaitou_core.js'), assert = require('assert');
  assert.ok(P.isPrep('DALS-GB') && P.isPrep('DALSC-AB') && P.isPrep('UDALS-AST') && P.isPrep('DABWABv27') && P.isPrep('DGBW6-AB/T'));
  assert.ok(!P.isPrep('DABW') && !P.isPrep('DGBW8') && !P.isPrep('DABW-GS') && !P.isPrep('UDALS'));
  const d = []; for (let i = 0; i < 30; i++) d.push(new Date(2026, 11, 1 + i));
  /* 2026/12/9 からの決まり：ふつうの注残は出荷日の1つ前の完成から、AB・GB・AST・特注は2つ前の完成から使う（二重に引かない） */
  const plan = new Array(30).fill(null); plan[5] = 20; plan[12] = 20; plan[19] = 20;     // 12/6・12/13・12/20 に完成
  const K = { dates: d, rows: [{ item: 'DA', proc: '全周ゴム', plan, rec: [], act: new Array(30).fill(null) }] };
  const ship = new Date(2026, 11, 25);                                                    // 1つ前＝12/20、2つ前＝12/13
  const data = { orders: [{ frame: 'DA', ship, prep: true, need: 5, model: 'DALS-GB' }, { frame: 'DA', ship, need: 3, model: 'DALS' }], ships: [] };
  const A = P.buildAlloc(K, [{ name: 'DA', start: d[0], stock: 10 }], data, d[0]);
  assert.strictEqual(A.frames.DA.order[13], 5);          // 2つ前の完成（12/13）の翌日 12/14 に引く
  assert.strictEqual(A.frames.DA.order[24], 3);          // ふつうの注残は出荷日（12/25）
  assert.strictEqual(A.frames.DA.order.reduce((a, b) => a + b, 0), 8);   // 二重に引かない
  assert.strictEqual(+data.orders[0].use, +d[13]);
  console.log('ok-prep');
})();

/* 特注（/T）は1週間前、AB・GB・AST は /T でも2週間前、リフトは除く（2026/12/4） */
{ const C2 = require('../nouki_kaitou_core.js'), assert2 = require('assert');
  assert2.equal(C2.useDays('UDALS/T', 'DA'), 7); assert2.equal(C2.useDays('UDAAST/T', 'DA'), 14);
  assert2.equal(C2.useDays('UDALS', 'DA'), 0); assert2.equal(C2.useDays('UDL15/T', 'UDL15'), 0);
  console.log('ok-toku'); }

/* 拠点間移動：移動した日に数え、あとで同じ型式を売ったときは引かない。デモ機は数えない（2026/12/7） */
{ const C3 = require('../nouki_kaitou_core.js'), A3 = require('assert');
  const bom = BOM;
  const idx = { ships: [
    { date: '2026-12-01', cust: '991000', custName: '本社', lines: [['IDO', 'UDALS（本社在庫）', '2', '1']] },
    { date: '2026-12-01', cust: '991000', custName: '本社', lines: [['IDO', 'UDALS（デモ機）', '1', '2']] },
    { date: '2026-12-03', cust: '100001', custName: 'お客', lines: [['UDALS', '', '3', '3']] } ] };
  const hist = { as_of: '2026-12-05', sales_order_details: { '9': { header: { shipment_date: '2026-12-10' }, lines: [{ code: 'UDALS', remaining_qty: 2 }] } } };
  const r = C3.ordersFromHistory(hist, bom, idx);
  const sumS = r.ships.reduce((a, x) => a + x.need, 0), sumO = r.orders.reduce((a, x) => a + x.need, 0);
  if (sumS !== 3 || sumO !== 2) { console.log('ships', JSON.stringify(r.ships), 'orders', JSON.stringify(r.orders)); }
  A3.equal(sumS, 3);   // 移動2 ＋ 売上3のうち持ち分2を除いた1
  A3.equal(sumO, 2);
  console.log('ok-move'); }

/* 流れのチェック（ロット）：900 が途中で 950 になったら知らせる、ロットが混ざっても数える（2026/12/10） */
{ const C = require('../nouki_kaitou_core.js'), A = require('assert');
  const d = []; for (let i = 0; i < 30; i++) d.push(new Date(2026, 11, 1 + i));
  const z = () => new Array(30).fill(0);
  const s0 = z(), s1 = z(), s2 = z();
  s0[0] = 400; s0[1] = 450;               // ロット1 850（12/1・12/2）
  s0[14] = 450; s0[15] = 450;             // ロット2 900（12/15・12/16）。間は3出勤日以上あく
  s1[3] = 850; s1[16] = 950;              // 袖穴：ロット2で 50 多い
  s2[5] = 500; s2[17] = 1000;             // スポット：ロットをまたいで作る（混ざる）
  const r = C.flowCheck({ dates: d, hol: {}, rows: [{ item: 'DA', proc: '絞り(内作)', q: s0 }, { item: 'DA', proc: '袖穴', q: s1 }, { item: 'DA', proc: 'スポット', q: s2 }] });
  const ch = r[0].chains[0];
  A.deepStrictEqual(ch.lots.map(l => l.size), [850, 900]);
  A.strictEqual(ch.stages[1].over.n, 50);                       // 袖穴が絞りより50多い
  A.deepStrictEqual(ch.stages[2].alloc, [850, 650]);            // スポットはロット1を使い切ってからロット2へ
  A.strictEqual(ch.stages[2].over, null);                       // スポットは袖穴より多くない
  console.log('ok-flow'); }

/* 新品（V27）の流れ：絞りの2つ目のロットから新品。後の工程は旧品から先に流れる（2026/12/10） */
{ const C = require('../nouki_kaitou_core.js'), A = require('assert');
  const z = () => new Array(10).fill(0), s0 = z(), s1 = z();
  s0[0] = 100; s0[5] = 100;               // 絞り：12/1 旧 100、12/6 から新品 100
  s1[2] = 60; s1[6] = 80; s1[8] = 60;      // 次の工程：60（旧）→ 80（旧40＋新40）→ 60（新）
  const sp = C.newSplit([{ proc: '絞り(内作)', q: s0 }, { proc: '袖穴', q: s1 }], 5, 0);
  A.deepStrictEqual(sp[0].newQ, [0, 0, 0, 0, 0, 100, 0, 0, 0, 0]);
  A.deepStrictEqual(sp[1].newQ, [0, 0, 0, 0, 0, 0, 40, 0, 60, 0]);
  const js = C.kanriToJson({ dates: [new Date(2026, 11, 1)], rows: [], v27: { DA: '2026-12-01' } }, {});
  A.deepStrictEqual(C.kanriFromJson(js).v27, { DA: '2026-12-01' });
  console.log('ok-v27'); }

/* 絞りから来る数より多い工程は「多すぎる」（overS）。DA：メッキ戻りの計画が絞りの合計より多い（2026/12/10） */
{ const C = require('../nouki_kaitou_core.js'), A = require('assert');
  const d = []; for (let i = 0; i < 12; i++) d.push(new Date(2026, 11, 1 + i));
  const z = () => new Array(12).fill(0), s0 = z(), s1 = z(), s2 = z();
  s0[0] = 100; s1[2] = 100; s2[5] = 60; s2[8] = 70;     // 絞り 100・メッキ出し 100・メッキ戻り 130
  const ch = C.flowCheck({ dates: d, hol: {}, rows: [{ item: 'DA', proc: '絞り(内作)', q: s0 }, { item: 'DA', proc: '鍍金出し', q: s1 }, { item: 'DA', proc: '鍍金戻り', q: s2 }] })[0].chains[0];
  A.strictEqual(ch.stages[1].overS, null);
  A.strictEqual(ch.stages[2].overS.n, 30);
  console.log('ok-overS'); }
