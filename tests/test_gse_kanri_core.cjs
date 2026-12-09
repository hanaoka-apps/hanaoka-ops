// GSE 生産管理（試作）の計算（gse_kanri_core.js）の確認。
// 実データ（Excel）はリポジトリに置けないので、架空の小さな表を作って確かめる。
//   node tests/test_gse_kanri_core.cjs
const assert = require('node:assert/strict');
const path = require('node:path');
const C = require(path.join(__dirname, '../gse_kanri_core.js'));

// ---- 計画のマス ----
assert.deepEqual(C.parsePlanCell('6+2'), { total: 8, rec: 2 });
assert.deepEqual(C.parsePlanCell('６＋２'), { total: 8, rec: 2 });
assert.deepEqual(C.parsePlanCell(5), { total: 5, rec: null });
assert.deepEqual(C.parsePlanCell('+3'), { total: 3, rec: 3 });
assert.equal(C.parsePlanCell(''), null);
assert.equal(C.parsePlanCell('abc'), undefined);
assert.equal(C.planText(8, 2), '6+2');
assert.equal(C.parseActCell('-1'), undefined);
assert.equal(C.parseActCell('3'), 3);

// ---- Excel の表を配列で作る（管理表：4 行目 Y 列から日付、6 行目から計画・実績の 2 行で 1 組） ----
const d0 = 46357; // 2026/12/1（火）
function makeBook() {
  const K = {}, A = {};
  const put = (S, r, c, v) => { (S[r] = S[r] || {})[c] = v; };
  for (let j = 0; j < 6; j++) { put(K, 3, 24 + j, d0 + j); put(K, 2, 24 + j, j === 4 || j === 5 ? 0 : 1); } // 12/5・12/6 休み
  // 6 行目（r=5）：架空商事 TR-1 刻み。受注 20、4月前 2
  put(K, 5, 0, '架空商事'); put(K, 5, 1, 'TR-1'); put(K, 5, 2, 'A班'); put(K, 5, 3, '刻み'); put(K, 5, 4, 'フレーム'); put(K, 5, 7, 20); put(K, 5, 13, 2);
  [3, 3, 3, 3].forEach((v, j) => put(K, 5, 24 + j, v));
  put(K, 6, 3, '担当(1名)：見本 太郎');
  [3, 1, 2].forEach((v, j) => put(K, 6, 24 + j, v));
  // 8 行目（r=7）：終了の行
  put(K, 7, 0, '架空商事'); put(K, 7, 1, 'TR-1'); put(K, 7, 3, '溶接'); put(K, 7, 5, '終了'); put(K, 7, 7, 5); put(K, 7, 24, 5);
  // 10 行目（r=9）：外作
  put(K, 9, 0, '見本航空'); put(K, 9, 1, 'DL-2'); put(K, 9, 3, 'メッキ'); put(K, 9, 15, '外作'); put(K, 9, 26, 4);
  // 当て込み：4 行目 D 列から日付、5 行目から 1 人 2 行
  for (let j = 0; j < 6; j++) put(A, 3, 3 + j, d0 + j);
  put(A, 4, 0, '見本 太郎'); put(A, 4, 1, 'A班'); put(A, 4, 3, 'TR-1 刻み（架空商事）#6'); put(A, 4, 4, 'TR-1 刻み（架空商事）#6');
  put(A, 5, 0, '└ 2つ目'); put(A, 5, 4, 'DL-2 メッキ（見本航空）#10');
  put(A, 6, 0, '見本 花子'); put(A, 6, 1, 'B班'); put(A, 6, 3, 'TR-1 刻み（架空商事）#6');
  // 12 行目（r=11）：工程が空の空き行（数字なし）→ 出さない。実績の行の D は案内の文字
  put(K, 11, 0, '架空商事'); put(K, 11, 1, 'TR-1'); put(K, 12, 3, '▲ 空き行：工程名を入れる');
  put(K, 2, 1, d0);   // B3 表示月 12/1
  const fn = S => (r, c) => (S[r] && S[r][c] != null ? S[r][c] : null);
  return name => (name === '管理表' ? fn(K) : name === '当て込み' ? fn(A) : name === '案件マスタ' && withMaster ? fn(M) : null);
}
// 案件マスタ（月目標）：5 行目から A 会社名 B 機種 C 仕様、AK〜（4 行目に月）
const M = {};
let withMaster = false;
(() => { const put = (r, c, v) => { (M[r] = M[r] || {})[c] = v; };
  put(3, 36, 46357); put(3, 37, 46388); put(4, 0, '架空商事'); put(4, 1, 'TR-1'); put(4, 36, 50); put(4, 37, 30); })();
const W = C.parseWorkbook(makeBook());
assert.deepEqual(W.month, { y: 2026, m: 12 });
assert.equal(W.rows[0].target, null);   // 案件マスタが無いときは計画の合計
assert.equal(W.dates.length, 6);
assert.deepEqual(W.off, [false, false, false, false, true, true]);
assert.equal(W.rows.length, 3);
const r0 = W.rows[0];
assert.equal(r0.xlRow, 6);
assert.equal(r0.staff, '担当(1名)：見本 太郎');
assert.deepEqual(r0.plan.slice(0, 4), [3, 3, 3, 3]);
assert.deepEqual(r0.act.slice(0, 4), [3, 1, 2, null]);
assert.ok(C.isOutside(W.rows[2]));

// ---- 計算：今日 12/4 → 基準日 12/3（列 2） ----
const today = new Date(2026, 11, 4);
const bi = C.baseIndex(W.dates, today);
assert.equal(bi, 2);
let c = C.rowCalc(r0, W.dates, bi, { y: 2026, m: 12 });
assert.equal(c.cumAct, 6);
assert.equal(c.cumPlan, 6 + 3);          // 実績 6 ＋ 12/4 の計画 3
assert.equal(c.diff, 20 - 2 - 9);        // 受注 − 4月前 − 累計計画
assert.equal(c.mTarget, 12);
assert.equal(c.mLand, 9);
assert.equal(c.mAct, 6);
assert.equal(c.delay, 9 - 6);            // 12/3 までの計画 9 − 実績 6
// 挽回分：12/3 の計画を「1+2」にすると、+2 は遅延の計算から外す
r0.rec[2] = 2;
c = C.rowCalc(r0, W.dates, bi, null);
assert.equal(c.delay, 7 - 6);
r0.rec[2] = null;
// 終了の行は遅延を出さない
assert.equal(C.rowCalc(W.rows[1], W.dates, bi, null).delay, null);
// 実績のマスの状態
assert.equal(C.actState(1, bi, 3, 1), 'short');
assert.equal(C.actState(1, bi, 3, null), 'miss');
assert.equal(C.actState(3, bi, 3, null), '');

// 案件マスタがあれば月目標はそこから（Excel と同じ）
withMaster = true;
const WM = C.parseWorkbook(makeBook());
assert.deepEqual(WM.rows[0].target, { '2026-12': 50, '2027-01': 30 });
assert.equal(C.rowCalc(WM.rows[0], WM.dates, bi, { y: 2026, m: 12 }).mTarget, 50);
assert.equal(C.rowCalc(WM.rows[2], WM.dates, bi, { y: 2026, m: 12 }).mTarget, null);
withMaster = false;

// ---- 当て込み ----
assert.equal(W.ate.people.length, 2);
assert.deepEqual(C.parseLabel('TR-1 刻み（架空商事）#6'), { text: 'TR-1 刻み（架空商事）', xlRow: 6 });
const st = C.staffByRow(W.ate);
assert.deepEqual(st[6]['2026-12-01'], ['見本 太郎', '見本 花子']);
assert.deepEqual(st[10]['2026-12-02'], ['見本 太郎']);
// 現場ビュー：A班、12/1 から稼働日 5 日（12/5・12/6 は休み）
const V = C.fieldView(W, W.ate, 'A班', new Date(2026, 11, 1), 5);
assert.equal(V.people.length, 1);
assert.equal(V.dates.length, 5);
assert.equal(C.isoDay(V.dates[4]), '2026-12-07');
assert.equal(V.people[0].c1[0].qty, 3);            // 管理表のその日の計画
assert.equal(V.people[0].c2[1].text, 'DL-2 メッキ（見本航空）');
assert.equal(V.people[0].c1[0].color, V.people[0].c1[1].color); // 同じ仕事は同じ色
assert.deepEqual(C.hans(W, W.ate), ['A班', 'B班']);

// 1 週間（月〜土）：12/3（木）なら 11/30（月）〜12/5（土）。土は休みの印
const VW = C.fieldView(W, W.ate, 'A班', new Date(2026, 11, 3), 'week');
assert.equal(C.isoDay(VW.dates[0]), '2026-11-30');
assert.equal(VW.dates.length, 6);
assert.equal(VW.off[5], true);
// 班の順・累計実績・挽回
assert.deepEqual(C.sortByHan([{ han: '完組班' }, { han: 'フレーム班' }, { han: '総組班' }, { han: 'フレーム班' }], [0, 1, 2, 3]), [1, 3, 2, 0]);
assert.deepEqual(C.cumActs(r0).slice(0, 4), [3, 4, 6, 6]);
c = C.rowCalc(r0, W.dates, bi, null);                         // 遅延 3、受注との差 9 → 未計画 3
assert.equal(c.short, 3);
const r0b = Object.assign({}, r0, { order: 11 });               // 受注 11 → 差 0 → 挽回○
assert.equal(C.rowCalc(r0b, W.dates, bi, null).short, 0);

// ---- 保存ファイルの形と、Excel から取り込み直し ----
const js = C.toJson(W, { savedAt: 'x', savedBy: 'y', log: [] });
assert.equal(js.kind, 'gse_kanri');
assert.deepEqual(js.off, ['2026-12-05', '2026-12-06']);
const back = C.fromJson(JSON.parse(JSON.stringify(js)));
assert.deepEqual(back.rows[0].plan.slice(0, 4), [3, 3, 3, 3]);
assert.deepEqual(back.off, W.off);
// ---- Excel から同期（Excel と HTML を同時に使う間） ----
// HTML で 12/4 の計画を 5、12/2 の実績を 2 に直した（そのときの Excel は 3 と 1）。12/3 の計画に挽回分 1（合計 3 のまま）
const ed = {};
back.rows[0].plan[3] = 5; C.markEdited(ed, W, back.rows[0], 3, 'p', 't1', '見本', '2026-12-04');
back.rows[0].act[1] = 2;  C.markEdited(ed, W, back.rows[0], 1, 'a', 't1', '見本', '2026-12-02');
back.rows[0].rec[2] = 1;
assert.equal(Object.keys(ed).length, 2);
assert.equal(ed[C.cellKey(back.rows[0], '2026-12-04', 'p')].xl, '3');
// Excel が変わっていなければ、HTML の値を残す
let m = C.syncFromExcel(W, back, ed);
assert.equal(m.rows[0].plan[3], 5);
assert.equal(m.rows[0].act[1], 2);
assert.equal(m.rows[0].rec[2], 1);
assert.equal(m.kept, 2); assert.equal(m.dropped, 0); assert.equal(m.recKept, 1);
assert.equal(Object.keys(m.edited).length, 2);
// Excel 側で 12/4 の計画が 4 に直された → Excel を正にする。12/2 の実績は残す。Excel の新しい行も入る
const W2 = C.parseWorkbook(makeBook()); W2.rows[0].plan[3] = 4; W2.rows[0].order = 30;
W2.rows.push(Object.assign({}, W2.rows[2], { proc: '塗装', plan: W2.rows[2].plan.slice(), rec: W2.rows[2].rec.slice(), act: W2.rows[2].act.slice() }));
m = C.syncFromExcel(W2, back, ed);
assert.equal(m.rows[0].plan[3], 4);
assert.equal(m.rows[0].act[1], 2);
assert.equal(m.rows[0].order, 30);
assert.equal(m.rows.length, 4);
assert.equal(m.dropped, 1);
assert.equal(Object.keys(m.edited).length, 1);
// HTML で Excel と同じ値に戻したら、記録を消す
back.rows[0].act[1] = 1; C.markEdited(ed, W, back.rows[0], 1, 'a', 't2', '見本', '2026-12-02');
assert.equal(ed[C.cellKey(back.rows[0], '2026-12-02', 'a')], undefined);
// 最初の作成（前の保存ファイルなし）は Excel そのまま
m = C.syncFromExcel(W, null, {});
assert.deepEqual(m.rows[0].plan.slice(0, 4), [3, 3, 3, 3]);
// 保存ファイルに edited と xlAt が入る
const js2 = C.toJson(m, { edited: { a: 1 }, xlAt: '2026-12-01T00:00:00Z' });
assert.deepEqual(js2.edited, { a: 1 }); assert.equal(js2.xlAt, '2026-12-01T00:00:00Z');
assert.throws(() => C.fromJson({ kind: 'frame_kanri' }));

// ---- 見本データ（架空）が動く ----
const S = C.sample(new Date(2026, 11, 1));
assert.ok(S.rows.length > 3 && S.ate.people.length > 3);
const VS = C.fieldView(S, S.ate, 'A班', new Date(2026, 11, 1), 10);
assert.equal(VS.dates.length, 10);
assert.ok(VS.people[0].c1.some(x => x && x.qty != null));

// ---- 当て込みを HTML で持つ・Excel から同期 ----
const AJ = C.ateToJson(W.ate);
assert.equal(AJ.cells['見本 太郎|2026-12-01|1'], 'TR-1 刻み（架空商事）#6');
const A2 = C.ateFromJson(JSON.parse(JSON.stringify(AJ)));
assert.equal(A2.people[0].t2[1].xlRow, 10);
// HTML で 12/3 の 1 つ目に入れた（Excel は空）→ Excel が空のままなら残す
A2.people[0].t1[2] = { text: 'TR-1 溶接（架空商事）', xlRow: 8 };
const ed2 = { 'ate|見本 太郎|2026-12-03|1': { xl: '' } }, out2 = {};
let sa = C.syncAte(W.ate, A2, ed2, out2);
assert.equal(sa.people[0].t1[2].xlRow, 8);
assert.ok(out2['ate|見本 太郎|2026-12-03|1']);
// 候補：自分の班が先
const opts = C.taskOptions(W, 'A班');
assert.equal(opts[0].own, true);
assert.ok(opts.every(o => !/メッキ/.test(o.text)));   // 外作は出ない
// 月次サマリ（完組の行だけ数える）
const WK = C.parseWorkbook(makeBook()); WK.rows[0].han = '完組班';
const MS = C.monthSummary(WK, { y: 2026, m: 12 }, bi);
assert.equal(MS.length, 1);
assert.equal(MS[0].act, 6);

// 後ろへずらす：12/1 から稼働日で 1 日ずつ（12/5・12/6 は休み）
const AS = C.ateFromJson(C.ateToJson(W.ate));
const offA = j => [4, 5].includes(j);
const chs = C.shiftPerson(AS, 0, 0, offA);
assert.equal(AS.people[0].t1[0], null);
assert.equal(AS.people[0].t1[1].xlRow, 6);
assert.equal(AS.people[0].t2[2].xlRow, 10);
assert.ok(chs.length >= 3);
assert.equal(C.nextWorkIdx(W, 3), null);           // 12/4 の次は 12/5・12/6 休みで表の外
// HTML で足した行は Excel から同期しても残る
const P3 = C.fromJson(C.toJson(W, {}));
P3.rows.push(Object.assign({}, P3.rows[0], { proc: '新しい工程', added: true, xlRow: 999 }));
const M3 = C.syncFromExcel(W, P3, {});
assert.ok(M3.rows.some(r => r.proc === '新しい工程'));

// 祝日（2027 年：春分の日 3/21 が日曜 → 3/22 振替）
const H27 = C.jpHolidays(2027);
['2027-01-01', '2027-01-11', '2027-02-11', '2027-02-23', '2027-03-21', '2027-03-22'].forEach(d => assert.ok(H27[d], d));
assert.ok(C.jpHolidays(2026)['2026-11-03'] && C.jpHolidays(2026)['2026-11-23'] && C.jpHolidays(2026)['2026-09-22']);   // 2026/9/22 は国民の休日
const OD = C.offDays([new Date(2026, 10, 7), new Date(2026, 10, 9), new Date(2026, 11, 28)], { '2026-12-28': 1 }, { '2026-11-07': 1 });
assert.deepEqual(OD, [false, false, true]);

// 今日の実績が入っていれば、累計計画は今日を実績で数える（今日の計画が残らない）
const RT = C.parseWorkbook(makeBook()).rows[0];
RT.act[3] = 1;                                            // 12/4（今日）に 1
let ct = C.rowCalc(RT, W.dates, 2, null, 3);
assert.equal(ct.cumPlan, 6 + 1);                          // 12/3 までの実績 6 ＋ 今日の実績 1（計画 3 ではなく）
// 案件サマリ（完組の行）
const WA = C.parseWorkbook(makeBook()); WA.rows[0].han = '完組班'; WA.anken = [{ co: '架空商事', model: 'TR-1', spec: '', order: 20 }, { co: '見本航空', model: 'X', spec: '', order: 5 }];
const AS2 = C.ankenSummary(WA, 2026, new Date(2026, 11, 4), g => g.model === 'TR-1' ? new Date(2026, 11, 1) : null);
assert.equal(AS2.length, 2);
assert.equal(AS2[0].months[8], 6 + 3);                    // 12 月：実績 6 ＋ 12/4 の計画 3
assert.equal(AS2[0].finish, null);                        // 受注 20 に届かない
assert.equal(AS2[1].total, 0);
// 日付を延ばす
const WE = C.parseWorkbook(makeBook()); const nAdd = C.extendDates(WE, new Date(2026, 11, 10));
assert.equal(nAdd, 4); assert.equal(WE.rows[0].plan.length, 10); assert.equal(WE.ate.people[0].t1.length, 10);

// 同じ会社・機種・班・工程の行が 2 つあっても、別の行として扱う
const WD2 = C.parseWorkbook(makeBook()); const twin = Object.assign({}, WD2.rows[0], { xlRow: 40, plan: WD2.rows[0].plan.map(() => 9) });
assert.notEqual(C.rowKey(WD2.rows[0]), C.rowKey(twin));

// ---- 挽回・調整の自動の数え方（フレームの製造計画と同じ：autoRecRow・reAutoRow・logAutoCells） ----
{
  const dates = []; for (let i = 0; i < 12; i++) dates.push(new Date(2026, 11, 1 + i));   // 12/1〜12/12（休みは考えない）
  const BI = 3, TI = 4;                       // 昨日＝12/4、今日＝12/5
  const mk = (plan, act, rec) => ({ xlRow: 50, order: 100, before: 0, state: '進行中', plan: plan.slice(), act: act.slice(), rec: rec ? rec.slice() : plan.map(() => null) });
  const N = null;
  const st = r => C.rowCalc(r, dates, BI, null, TI);
  // 1) 先行2・調整−2 の行で、先の計画を +10 → 調整が取り消され「調整なし」
  {
    const r = mk([2, 2, 2, 2, 2, 2, 2, 3, N, N, N, N], [2, 2, 3, 3, N, N, N, N, N, N, N, N], [N, N, N, N, N, N, -2, N, N, N, N, N]);
    assert.equal(st(r).delay, -2); assert.equal(st(r).status.text, '調整✓');
    r.plan[7] = 13; r.rec[7] = C.autoRecRow(r, dates, 7, 13, 3, null, BI, TI);
    assert.equal(r.rec[7], 2); assert.equal(st(r).status.text, '調整なし');
  }
  // 2) 遅れ3・挽回+3 の行で、先の計画を −3 → 挽回が取り消され「挽回なし」
  {
    const r = mk([3, 3, 3, 3, N, 6, 3, 3, N, N, N, N], [3, 3, 2, 1, N, N, N, N, N, N, N, N], [N, N, N, N, N, 3, N, N, N, N, N, N]);
    assert.equal(st(r).delay, 3); assert.equal(st(r).status.text, '挽回✓');
    r.plan[7] = 0; r.rec[7] = C.autoRecRow(r, dates, 7, 0, 3, null, BI, TI);
    assert.equal(r.rec[7], -3); assert.equal(st(r).status.text, '挽回なし');
  }
  // 3) 遅れ1 の行で先の計画を +5 → 挽回は +1 だけ
  {
    const r = mk([3, 3, 3, 3, N, 3, N, N, N, N, N, N], [3, 3, 3, 2, N, N, N, N, N, N, N, N]);
    assert.equal(st(r).delay, 1);
    r.plan[5] = 8; r.rec[5] = C.autoRecRow(r, dates, 5, 8, 3, null, BI, TI);
    assert.equal(r.rec[5], 1); assert.equal(st(r).status.text, '挽回✓');
  }
  // 挽回はそのマスの計画より多くしない（計画 0→2 で遅れ 5 → 挽回は 2 まで）
  {
    const r = mk([5, 5, 5, 5, N, N, N, N, N, N, N, N], [5, 5, 5, 0, N, N, N, N, N, N, N, N]);
    assert.equal(C.autoRecRow(r, dates, 6, 2, null, null, BI, TI), 2);
  }
  // 4) 同じ画面で、先の計画 +2 → 今日の実績を計画より 2 少なく → 先の +2 が挽回、「挽回✓」
  {
    const r = mk([3, 3, 3, 3, 3, 3, N, N, N, N, N, N], [3, 3, 3, 3, N, N, N, N, N, N, N, N]);
    r.plan[6] = 2; r.rec[6] = C.autoRecRow(r, dates, 6, 2, null, null, BI, TI);
    assert.equal(r.rec[6], null);                        // まだ遅れていない
    r.act[TI] = 1;                                       // 今日の実績（計画 3 より 2 少ない）
    C.reAutoRow(r, dates, TI, [{ j: 6, total: 2, ot: null, orc: null }]);
    assert.equal(r.rec[6], 2); assert.equal(st(r).status.text, '挽回✓');
  }
  // 5) 記録に「今日の朝、3日後の計画 空→2」があり rec が空 → 今日の実績を 2 少なく → 3日後が挽回+2。計画どおりに直すと印は外れる
  {
    const r = mk([3, 3, 3, 3, 3, N, N, 2, N, N, N, N], [3, 3, 3, 3, N, N, N, N, N, N, N, N]);
    const log = [{ at: new Date(2026, 11, 5, 8, 0).toISOString(), kind: '計画', row: 50, day: '2026-12-08', from: '', to: '2' },
                 { at: new Date(2026, 11, 3, 8, 0).toISOString(), kind: '計画', row: 50, day: '2026-12-09', from: '', to: '' },   // 前の日に直したもの（拾わない）
                 { at: new Date(2026, 11, 5, 8, 0).toISOString(), kind: '計画', row: 99, day: '2026-12-08', from: '', to: '2' }]; // ほかの行
    r.act[TI] = 1;
    const cs = C.logAutoCells(r, dates, TI, log, () => false);
    assert.deepEqual(cs, [{ j: 7, ot: null, orc: null }]);
    C.reAutoRow(r, dates, TI, cs.map(c => ({ j: c.j, total: r.plan[c.j], ot: c.ot, orc: c.orc })));
    assert.equal(r.rec[7], 2); assert.equal(C.planText(r.plan[7], r.rec[7]), '0+2');
    r.act[TI] = 3;                                       // 計画どおりに直す
    C.reAutoRow(r, dates, TI, [{ j: 7, total: 2, ot: null, orc: null }]);
    assert.equal(r.rec[7], null); assert.equal(C.planText(r.plan[7], r.rec[7]), '2');   // 保存してある数（'2'）と同じ＝変更は残らない
    // 印がもう付いているマス・記録と今の数が違うマスは拾わない
    const r2 = mk([3, 3, 3, 3, 3, N, N, 2, N, N, N, N], [3, 3, 3, 3, 1, N, N, N, N, N, N, N], [N, N, N, N, N, N, N, 1, N, N, N, N]);
    assert.deepEqual(C.logAutoCells(r2, dates, TI, log, () => false), []);
    const r3 = mk([3, 3, 3, 3, 3, N, N, 4, N, N, N, N], [3, 3, 3, 3, 1, N, N, N, N, N, N, N]);
    assert.deepEqual(C.logAutoCells(r3, dates, TI, log, () => false), []);
  }
}

console.log('ok gse_kanri_core');

/* 中長期販売計画：いちばん右の「更新 工場回答」の表を読む（架空の値） */
{
  const cells = { 'B3': { t: '▼10/1更新' }, 'T3': { t: '▼11/17更新 工場回答' }, 'T4': { t: '4月生産' }, 'U5': { t: 'A社' }, 'V5': { t: 'X1(メッキ)' }, 'W5': { t: '5' }, 'V6': { t: '合計' }, 'W6': { t: '5' }, 'T7': { t: '1月生産' }, 'U8': { t: 'KAAS' }, 'V8': { t: 'DLE' }, 'W8': { t: '3' }, 'T9': { t: '2027年度4月以降' }, 'U10': { t: 'A社' }, 'V10': { t: 'X1' }, 'W10': { t: '9' } };
  const G = require("../gse_kanri_core.js");
  const lp = G.parseLongPlan(cells, 2026);
  assert.strictEqual(lp.title, '▼11/17更新 工場回答');
  assert.deepStrictEqual(lp.items.map(x => [x.ym, x.co, x.q]), [['202604', 'A社', 5], ['202701', 'KAAS', 3]]);
  assert.strictEqual(G.longKey('KAAS', 'DLE'), G.longKey('国際興業', 'DLE2'));
  assert.strictEqual(G.longKey('A社', 'X1(メッキ)'), G.longKey('A社', 'X1'));
  console.log('ok parseLongPlan');
}

/* 遅れがあっても、累計計画が受注数まで入っていれば「挽回✓」（残りは全部今日以降の計画にある） */
{
  const G = require("../gse_kanri_core.js");
  assert.strictEqual(G.delayStatus(3, 0, 0, 0).ok, true);
  assert.strictEqual(G.delayStatus(3, 0, 0, -1).ok, true);
  assert.strictEqual(G.delayStatus(3, 0, 0, 2).text, '挽回なし');
  assert.strictEqual(G.delayStatus(3, 3, 0, 5).ok, true);
  console.log('ok delay covered by order');
}

/* 同じ会社・機種の案件が 2 つ（納期違い）：完組の実績・計画を納期の早い案件から受注数まで順に割り当てる */
{
  const C2 = require("../gse_kanri_core.js");
  const dates = []; for (let i = 0; i < 6; i++) dates.push(new Date(2026, 11, 1 + i));
  const row = { co: 'A社', model: 'X', spec: '', han: '完組班', proc: '完組', state: '進行中', before: 0, plan: [3, 3, 3, 3, 3, 3], act: [3, 3, null, null, null, null], rec: [] };
  const K2 = { dates, rows: [row], anken: [{ co: 'A社', model: 'X', spec: '', order: 10, hope: new Date(2027, 5, 1), no: '2' }, { co: 'A社', model: 'X', spec: '', order: 5, hope: new Date(2027, 0, 1), no: '1' }] };
  const L2 = C2.ankenSummary(K2, 2026, new Date(2026, 11, 3), null);
  assert.deepStrictEqual(L2.map(g => g.no), ['1', '2']);        // 案件 No の順
  assert.strictEqual(L2[0].actTotal, 5); assert.strictEqual(L2[1].actTotal, 1);   // 実績 6 を 5＋1 に
  assert.strictEqual(L2[0].diff, 0); assert.strictEqual(L2[1].diff, 13 - 10);      // 見込み 18（実績 6＋計画 4 日×3）
  console.log('ok anken split');
}

/* 管理表の行に案件番号があれば、その案件にそのまま入れる（割り当てない） */
{
  const C3 = require("../gse_kanri_core.js");
  const dates = []; for (let i = 0; i < 4; i++) dates.push(new Date(2026, 11, 1 + i));
  const old = { co: 'A社', model: 'X', spec: '', han: '完組班', proc: '完組', state: '終了', before: 0, plan: [3, 3, 0, 0], act: [3, 3, null, null], rec: [] };
  const nw = { co: 'A社', model: 'X', spec: '', han: '完組班', proc: '完組', state: '進行中', before: 0, plan: [0, 0, 2, 2], act: [null, null, null, null], rec: [], ankenNo: '2' };
  const K3 = { dates, rows: [old, nw], anken: [{ co: 'A社', model: 'X', spec: '', order: 6, no: '1' }, { co: 'A社', model: 'X', spec: '', order: 4, no: '2' }] };
  const L3 = C3.ankenSummary(K3, 2026, new Date(2026, 11, 3), null);
  assert.strictEqual(L3[0].actTotal, 6); assert.strictEqual(L3[0].ended, true);
  assert.strictEqual(L3[1].actTotal, 0); assert.strictEqual(L3[1].total, 4); assert.strictEqual(L3[1].diff, 0); assert.strictEqual(L3[1].ended, false);
  console.log('ok anken link by no');
}
