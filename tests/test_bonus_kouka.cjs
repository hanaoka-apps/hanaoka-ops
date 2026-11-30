// 賞与の画面で考課アプリの評価を使うときの組み直しの確認（架空のデータだけを使う）
const assert = require('assert');
const B = require('../bonus_kouka.js');

const tpl = { items: [{ id: 'a', label: '仕事の質', max: 40 }, { id: 'b', label: '仕事の量', max: 40 }, { id: 'c', label: '協調性', max: 20 }] };
const route = [{ stage: 1, name: '評価者一' }, { stage: 2, name: '評価者二' }, { stage: 3, name: '評価者三' }];
const row = (stage, status, choices, extra) => ({
  periodId: '2099-summer', personKey: '本社-900', stage, status,
  meta: { stage, reviewer: { name: route[stage - 1].name, upn: 'r' + stage + '@demo.invalid' }, route, template: tpl },
  entry: Object.assign({ choices, itemComments: { a: '質のコメント' + stage }, goodPoints: '良い' + stage, improvementPoints: '改善' + stage }, extra || {}),
});

assert.strictEqual(B.periodOf('2026夏'), '2026-summer');
assert.strictEqual(B.periodOf('2026冬'), '2026-winter');
assert.strictEqual(B.periodOf('見本'), null);
assert.strictEqual(B.keyOf({ 拠点: '本社', 社員番号: '0900' }), '本社-900');

// 一次・二次が提出、三次は下書き → 下書きは使わない
let k = B.fromRows([row(1, 'submitted', { a: 1, b: 1, c: 1 }), row(2, 'submitted', { a: 0, b: 1, c: 2 }), row(3, 'draft', { a: 0, b: 0, c: 0 })]);
assert.deepStrictEqual(k.総点, [80, 84, null]);
assert.strictEqual(k.一次, 'B'); assert.strictEqual(k.二次, 'B'); assert.strictEqual(k.三次, null);
assert.strictEqual(k.部門評価, 'B');
assert.deepStrictEqual(k.進み, { 提出: 2, 段数: 3 });
assert.strictEqual(k.段階[2].状態, '入力中');
assert.strictEqual(k.段階[2].良かった点, '', '下書きのコメントは見せない');
assert.deepStrictEqual(k.項目[0].点, [32, 40, null]);
assert.strictEqual(k.段階[0].項目コメント[0].評価, 'B');
assert.deepStrictEqual(k.評定者, ['評価者一', '評価者二', '評価者三']);

// 外した行（removed）は使わない。まだ何も提出されていない人は進み具合だけ
const removed = row(1, 'submitted', { a: 0, b: 0, c: 0 }); removed.meta.removed = true;
assert.strictEqual(B.fromRows([removed]), null);
const map = B.byPerson([row(1, 'empty', {}), row(2, 'empty', {}), Object.assign(row(1, 'submitted', { a: 0, b: 0, c: 0 }), { personKey: '工場-5' }), Object.assign(row(1, 'submitted', { a: 0, b: 0, c: 0 }), { periodId: '2099-winter', personKey: '工場-6' })], '2099-summer');
assert.deepStrictEqual(Object.keys(map).sort(), ['工場-5', '本社-900']);

const excel = { 一次: 'C', 総点: [60, 0, 0], 評定者: ['紙の一次', '', ''], 項目: [], コメント: { 良かった点: [{ 段階: '第一次', 評定者: '紙の一次', コメント: '紙のコメント' }] } };
const people = [{ 拠点: '本社', 社員番号: '900', 部門評価: 'C', 考課: excel }, { 拠点: '工場', 社員番号: '5', 部門評価: null, 考課: null }, { 拠点: '工場', 社員番号: '7', 部門評価: 'D', 考課: null }];
const res = B.apply(people, map);
assert.strictEqual(res.使った人数, 1);
assert.strictEqual(people[0].考課, excel, 'まだ提出がない人はエクセルの考課のまま');
assert.deepStrictEqual(people[0].考課の進み, { 提出: 0, 段数: 3 });
assert.strictEqual(people[1].部門評価, 'A');
assert.strictEqual(people[1].考課.元, '考課アプリ');
assert.strictEqual(people[2].考課の進み, undefined);
// もう一度当てはめても、エクセルの控えは最初のまま
B.apply(people, map);
assert.strictEqual(people[1].考課のエクセル.部門評価, null);

// エクセルの考課のコメントを段ごとに分ける
const v = B.stagesView(excel);
assert.strictEqual(v.length, 1);
assert.strictEqual(v[0].段階, '一次'); assert.strictEqual(v[0].良かった点, '紙のコメント'); assert.strictEqual(v[0].ランク, 'C');
// 進み具合：エクセルで評価済みで、考課アプリでは1段も出ていない人には出さない
assert.strictEqual(B.pending(people[0]), null);
assert.strictEqual(B.pending({ 考課: null, 考課の進み: { 提出: 0, 段数: 2 } }).段数, 2);
assert.strictEqual(B.pending({ 考課: { 元: '考課アプリ' }, 考課の進み: { 提出: 1, 段数: 2 } }).提出, 1);
assert.strictEqual(B.pending({ 考課: { 元: '考課アプリ' }, 考課の進み: { 提出: 2, 段数: 2 } }), null);
// エクセルの三次がコメントだけでも「書いた段」
const v2 = B.stagesView({ 総点: [60, 0, 0], 評定者: ['一', '', '三'], 項目: [], コメント: { 良かった点: [{ 段階: '第三次', 評定者: '三', コメント: 'コメントだけ' }] } });
assert.strictEqual(v2.find(s => s.段階 === '三次').状態, '提出済み');
console.log('ok bonus kouka');
