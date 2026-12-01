// 人事考課の決まりごと（appraisal_core.js）の確認。データはすべて架空。
const assert = require('assert');
const C = require('../appraisal_core.js');

// 均等配点・合計・ランク
assert.deepStrictEqual(C.uniformPoints(10), [10, 8, 6, 4, 2]);
assert.deepStrictEqual(C.uniformPoints(35), [35, 28, 21, 14, 7]);
assert.strictEqual(C.rankFor(91), 'A');
assert.strictEqual(C.rankFor(90.99), 'B上');
assert.strictEqual(C.rankFor(75), 'B');
assert.strictEqual(C.rankFor(0), 'E');
assert.strictEqual(C.rankFor(null), null);

const T = { id: 't1', name: '見本様式', items: [{ id: 'a', label: '仕事の質', max: 40 }, { id: 'b', label: '協調性', max: 30 }, { id: 'c', label: '規律', max: 30 }] };
assert.deepStrictEqual(C.templateIssues(T), []);
assert(C.templateIssues({ name: 'x', items: [{ id: 'a', label: 'a', max: 50 }] })[0].includes('100点'));
assert.strictEqual(C.score(T, { a: 0, b: 1 }), null, '未採点は0点にしない');
assert.strictEqual(C.score(T, { a: 0, b: 1, c: 2 }), 40 + 24 + 18);
assert.deepStrictEqual(C.radarValues(T, { a: 1 }), [80, null, null]);
assert.strictEqual(C.submitIssues(T, {}).length, 3 * 2 + 2);
assert.deepStrictEqual(C.submitIssues(T, { choices: { a: 0, b: 0, c: 0 }, itemComments: { a: 'x', b: 'x', c: 'x' }, goodPoints: 'x', improvementPoints: 'x' }), []);

// 対象期と給与の月
const S = C.period('2026-summer');
assert.strictEqual(S.start, '2025-11-16'); assert.strictEqual(S.end, '2026-05-15');
assert.deepStrictEqual(S.months, ['2025-12', '2026-01', '2026-02', '2026-03', '2026-04', '2026-05']);
assert.deepStrictEqual(C.period('2026-winter').months, ['2026-06', '2026-07', '2026-08', '2026-09', '2026-10', '2026-11']);
assert.strictEqual(C.period('2026-spring'), null);

// 等級・評価者
assert.strictEqual(C.normGrade('ｍｇｒ３－１'), 'MGR3-1');
assert.strictEqual(C.normGrade('専門R3-1'), 'R3-1');
assert.strictEqual(C.normGrade('専任Ｒ３－１'), 'R3-1');
assert.strictEqual(C.normGrade('MGR3-1/R3-1'), null, '2つ書いてあるときは決めない');
assert(!C.canReview({ grade: '専門R3-1' }));
assert(C.canReview({ grade: 'MGR4-2' }));
assert(!C.canReview({ grade: 'R4-1' }), '専任職は評価者にしない');
assert(!C.canReview({ grade: 'MGR2-1' }));
assert.strictEqual(C.eligibility({ grade: 'R5' }).eligible, false);
assert.strictEqual(C.eligibility({ grade: '' }).eligible, null);

// 様式の割当
const rules = [{ id: 'r1', site: '本社', dept: '営業', grades: '*', templateId: 't1' }, { id: 'r2', site: '本社', dept: '営業', grades: ['MGR3-1'], templateId: 't2' }];
const tpls = [T, Object.assign({}, T, { id: 't2' })];
assert.strictEqual(C.resolveForm({ site: '本社', dept: '営業', grade: 'MGR1-1' }, rules, tpls).templateId, 't1');
assert.strictEqual(C.resolveForm({ site: '本社', dept: '営業', grade: 'MGR3-1' }, rules, tpls).templateId, 't2', '等級の指定が優先');
assert(C.resolveForm({ site: '工場', dept: '製造', grade: 'MGR1-1' }, rules, tpls).issue);

// 経路
const boss = { site: '本社', code: '10', name: '架空 課長', grade: 'MGR3-1', account: { upn: 'boss@example.invalid' } };
const big = { site: '本社', code: '11', name: '架空 部長', grade: 'MGR4-1', account: { upn: 'big@example.invalid' } };
const noacc = { site: '本社', code: '12', name: '架空 次長', grade: 'MGR3-2' };
const sen = { site: '本社', code: '13', name: '架空 専任', grade: 'R4-1', account: { upn: 'sen@example.invalid' } };
const me = { site: '本社', code: '20', name: '架空 社員', grade: 'MGR1-2' };
const people = C.indexPeople([boss, big, noacc, sen, me]);
assert.deepStrictEqual(C.routeIssues(me, ['本社-10', '本社-11'], people), []);
assert(C.routeIssues(me, ['本社-12'], people)[0].includes('アカウント'));
assert(C.routeIssues(me, ['本社-13'], people)[0].includes('等級'));
assert(C.routeIssues(me, ['本社-20'], people)[0].includes('本人'));
assert(C.routeIssues(big, ['本社-10'], people).some(m => m.includes('下の等級')));
assert(C.routeIssues(me, ['本社-10', '本社-10'], people).some(m => m.includes('重なって')));

// 役員を評価者として認める例外（理由が要る）
const off = { site: '本社', code: 'X1', name: '架空 役員', grade: '', account: { upn: 'off@example.invalid' }, reviewerOnly: true };
assert(!C.canReview(off));
assert(C.canReview(Object.assign({}, off, { reviewerException: { reason: '役員' } })));

// M365 の上司から経路を作る（アカウントのある人は上司をたどる／ない人は部署の上長から）
{
  const U = (id, upn) => ({ id, upn, name: id });
  const ppl = [
    { site: '工場', code: '1', name: '架空 社員A', grade: 'MGR1-2', dept: '製造', account: { upn: 'a@x' } },
    { site: '工場', code: '2', name: '架空 社員B', grade: 'MGR1-2', dept: '製造' },                                // アカウントなし
    { site: '工場', code: '3', name: '架空 班長', grade: 'MGR2-1', dept: '製造', account: { upn: 'han@x' } },       // 評価者になれない等級（飛ばす）
    { site: '工場', code: '4', name: '架空 課長', grade: 'MGR3-1', dept: '製造', account: { upn: 'ka@x' } },
    { site: '工場', code: '5', name: '架空 部長', grade: 'MGR4-1', dept: '製造', account: { upn: 'bu@x' } },
    { site: '本社', code: 'X1', name: '架空 役員', grade: '', account: { upn: 'off@x' }, reviewerOnly: true, reviewerException: { reason: '役員' } }
  ];
  const dir = { users: [U('a', 'a@x'), U('han', 'han@x'), U('ka', 'ka@x'), U('bu', 'bu@x'), U('off', 'off@x'), U('pres', 'pres@x')],
    manager: { a: 'han', han: 'ka', ka: 'bu', bu: 'off', off: 'pres' } };
  const r1 = C.routesFromDirectory(ppl, dir, {}, 'pres@x');
  assert.deepStrictEqual(r1.routes['工場-1'], ['工場-4', '工場-5', '本社-X1'], '班長は飛ばし、3人まで');
  assert.deepStrictEqual(r1.routes['工場-5'], ['本社-X1'], '社長の手前で止まる');
  assert(r1.notes['工場-2'].includes('部署の上長'));
  const heads = C.suggestHeads(ppl, r1.routes);
  assert.strictEqual(heads['工場|製造'], '工場-4');
  const r2 = C.routesFromDirectory(ppl, dir, heads, 'pres@x');
  assert.deepStrictEqual(r2.routes['工場-2'], ['工場-4', '工場-5', '本社-X1'], 'アカウントのない人は部署の上長から');
  assert(!('本社-X1' in r2.routes), '評価者だけの人は経路を作らない');
  assert.strictEqual(C.normName('ベイリー・クリストファー 龍'), C.normName('ベイリークリストファー龍'));
  // 部署ごとに飛ばす人（M365 は変えない）：部長を飛ばすと、課長 → 役員 になる。ほかの部署には効かない
  const r3 = C.routesFromDirectory(ppl, dir, heads, 'pres@x', { '工場|製造': ['工場-5'] });
  assert.deepStrictEqual(r3.routes['工場-1'], ['工場-4', '本社-X1']);
  assert.deepStrictEqual(r3.routes['工場-2'], ['工場-4', '本社-X1']);
  assert.deepStrictEqual(C.routesFromDirectory(ppl, dir, heads, 'pres@x', { '工場|製造': ['工場-4'] }).routes['工場-2'], ['工場-5', '本社-X1'], '部署の上長を飛ばしたら、その上から');
  assert.deepStrictEqual(C.routesFromDirectory(ppl, dir, heads, 'pres@x', { '本社|総務': ['工場-5'] }).routes['工場-1'], ['工場-4', '工場-5', '本社-X1']);
  // 部署ごとの流れ（飛ばす前の姿）。評価者になれない班長も、流れの中には見せる
  const ch = C.deptChains(ppl, dir, heads, 'pres@x');
  const seizo = ch.find(g => g.dept === '工場|製造');
  assert.strictEqual(seizo.total, 5);
  const a = seizo.chains.find(c => !c.noAccount && c.nodes[0] && c.nodes[0].key === '工場-3');
  assert.deepStrictEqual(a.nodes.map(n => n.key + ':' + n.eligible), ['工場-3:false', '工場-4:true', '工場-5:true', '本社-X1:true']);
  assert(seizo.chains.some(c => c.noAccount && c.nodes[0].key === '工場-4'), 'アカウントのない人は部署の上長から');
}

// 勤怠：金額の列は写さない・照合できない月は推測しない
const byMonth = {
  '2025-12': [{ 従業員コード: '020', _site: '本社', 内訳: { 勤怠_出勤日数: 20, 勤怠_欠勤日数: 1, 勤怠_本給: 999999, 基本給: 999999 } }],
  '2026-01': [{ 従業員コード: '20', _site: '本社', 内訳: { 勤怠_出勤日数: 0, 勤怠_欠勤日数: 0 } }],
  '2026-02': [{ 従業員コード: '20', _site: '本社', 内訳: {} }, { 従業員コード: '20', _site: '本社', 内訳: {} }]
};
const att = C.extractAttendance(me, S.months, byMonth);
assert.strictEqual(att.months[0].values.出勤日数, 20);
assert(!JSON.stringify(att).includes('999999'), '金額は入らない');
assert.strictEqual(att.months[2].state, '重複');
assert.strictEqual(att.months[3].state, '明細なし');
assert.strictEqual(att.complete, false);
assert.strictEqual(att.totals.出勤日数, 20);
assert.strictEqual(att.months[0].values.遅早回数, 0, '明細に無い項目は0（給与明細と同じ）');
assert.strictEqual(att.months[0].values.有給残日数, null, '残高は無ければ空のまま');
const odd = C.extractAttendance(me, ['2025-12'], { '2025-12': [{ 従業員コード: '20', _site: '本社', 内訳: { 勤怠_出勤日数: '20' } }] });
assert.strictEqual(odd.months[0].values.出勤日数, null, '数字でない値は空');

// 事前準備のチェック
const prob = Object.assign({}, me, { joinDate: '2026-01-10' });
const fl = C.prepFlags(prob, S, att, { attendanceCopied: true });
const part = fl.find(f => f.code === 'probation_part');
assert(part, '途中で試用期間が明けた');
assert.strictEqual(part.suggest.from, '2026-04-10');
assert(C.prepFlags(Object.assign({}, me, { joinDate: '2026-03-01' }), S, null, {}).some(f => f.code === 'probation_all'));
// 賞与の名簿の辞令の日付を、入社日からの見込みより優先する
{
  const x = Object.assign({}, me, { joinDate: '2025-09-01', bonusRatio: 0.4111, bonusRatioReason: '試用明け 03/01〜（2か月14日÷6・辞令）' });
  const fl2 = C.prepFlags(x, S, null, {});
  const sug = fl2.map(f => f.suggest).find(Boolean);
  assert.deepStrictEqual([sug.status, sug.from, sug.to, sug.ratio], ['一部期間', '2026-03-01', '2026-05-15', 0.4111]);
  assert(fl2.find(f => f.code === 'probation_part').suggest === null, '見込みの候補は出さない');
  const lv = C.prepFlags(Object.assign({}, me, { joinDate: '2021-04-19', bonusRatio: 0.7624, bonusRatioReason: '休職 04/03〜（138/181日）' }), S, null, {}).map(f => f.suggest).find(Boolean);
  assert.deepStrictEqual([lv.from, lv.to], ['2025-11-16', '2026-04-02']);
  const dec = C.prepFlags(Object.assign({}, me, { joinDate: '2025-07-16', bonusRatio: 0.66, bonusRatioReason: '試用明け 12/16〜' }), S, null, {}).map(f => f.suggest).find(Boolean);
  assert.strictEqual(dec.from, '2025-12-16', '12月は期首の年');
  assert.strictEqual(C.prepFlags(Object.assign({}, me, { joinDate: '2020-01-01', bonusRatio: 0.5, bonusRatioReason: 'その他' }), S, null, {}).map(f => f.suggest).find(Boolean), undefined, '読めないときは推測しない');
}
assert(fl.some(f => f.code === 'absent'));
assert(fl.some(f => f.code === 'att_missing'));
const dec = { status: '一部期間', from: '2026-04-10', to: '2026-05-15', reason: '試用期間明け', flagCodes: fl.map(f => f.code) };
assert.deepStrictEqual(C.decisionIssues(dec), []);
assert.strictEqual(C.openFlags(fl, dec).length, 0);
assert(C.openFlags(fl.concat([{ code: 'route', label: '経路' }]), dec).length === 1, '経路の問題は確認では消えない');
assert(C.decisionIssues({ status: '対象外' })[0].includes('理由'));
assert(C.specialNote({ decision: dec }).startsWith('一部期間'));

// 権限の組み立て
const access = { admins: [{ upn: 'Admin@example.invalid' }], viewers: [{ upn: 'viewer@example.invalid' }, { upn: 'admin@example.invalid' }] };
const target = Object.assign({}, me, { decision: { status: '対象', flagCodes: [] } });
const state = { periodId: '2026-summer', access, people: [boss, big, sen, target], routes: { '本社-20': ['本社-10', '本社-11'] } };
const plan = C.planAccess(state);
const k1 = C.evalKey('2026-summer', '本社-20', 1), k2 = C.evalKey('2026-summer', '本社-20', 2);
assert.deepStrictEqual(plan.eval[k1], { 'admin@example.invalid': 'full', 'viewer@example.invalid': 'read', 'boss@example.invalid': 'edit', 'big@example.invalid': 'read' });
assert.strictEqual(plan.eval[k2]['big@example.invalid'], 'edit');
assert.strictEqual(plan.eval[k2]['boss@example.invalid'], 'read');
assert(!('sen@example.invalid' in plan.eval[k1]), '経路にいない人は入らない');
assert.strictEqual(plan.attendance[C.attKey('2026-summer', '本社-20')]['boss@example.invalid'], 'read');
assert.strictEqual(C.planAccess(Object.assign({}, state, { meta: { locked: true } })).eval[k1]['boss@example.invalid'], 'read', '締めたら書けない');
assert.strictEqual(Object.keys(C.planAccess(Object.assign({}, state, { people: [boss, big, me] })).eval).length, 0, '確認前の人は作らない');

// 権限の差分と照合
const login = u => 'i:0#.f|membership|' + u;
const actual = [
  { principalId: 1, login: login('admin@example.invalid'), bindings: [{ id: 105, kind: 5 }] },
  { principalId: 2, login: login('boss@example.invalid'), bindings: [{ id: 102, kind: 2 }] },     // 閲覧だけ → 投稿が足りない
  { principalId: 3, login: 'c:0o.c|federateddirectoryclaimprovider|x', isGroup: true, title: 'サイトのメンバー', bindings: [{ id: 103, kind: 3 }] },
  { principalId: 4, login: login('viewer@example.invalid'), bindings: [{ id: 102, kind: 2 }, { id: 101, kind: 1 }] }
];
const diff = C.diffAccess(plan.eval[k1], actual, { full: 105, edit: 103, read: 102 });
assert.deepStrictEqual(diff.add.map(a => a.upn + ':' + a.level).sort(), ['big@example.invalid:read', 'boss@example.invalid:edit']);
assert.deepStrictEqual(diff.remove.map(r => r.principalId).sort(), [2, 3]);
assert(!diff.ok);
const v = C.verifyAccess(plan.eval[k1], actual);
assert(!v.ok && v.unexpected.includes('サイトのメンバー'));
const good = [
  { principalId: 1, login: login('admin@example.invalid'), bindings: [{ id: 105, kind: 5 }] },
  { principalId: 2, login: login('boss@example.invalid'), bindings: [{ id: 103, kind: 3 }] },
  { principalId: 5, login: login('big@example.invalid'), bindings: [{ id: 102, kind: 2 }] },
  { principalId: 4, login: login('viewer@example.invalid'), bindings: [{ id: 102, kind: 2 }] }
];
assert(C.verifyAccess(plan.eval[k1], good).ok);

// 全体の確認
const full = Object.assign({}, state, { templates: [T], rules: [{ id: 'r', site: '本社', dept: '総務', grades: '*', templateId: 't1' }] });
full.people = full.people.map(p => Object.assign({}, p, { dept: '総務' }));
full.people = full.people.map(p => p.code === '20' ? p : Object.assign({}, p, { decision: { status: '対象外', reason: '評価者', flagCodes: [] } }));
assert.deepStrictEqual(C.setupIssues(full), []);
assert(C.setupIssues(Object.assign({}, full, { routes: {} })).some(m => m.includes('評価者が決まっていません')));

// 絞り込み（年齢不明は範囲指定のとき出さない）
const row = a => ({ person: { name: '架空', code: '1', site: '本社', dept: '総務', grade: 'MGR1-1', age: a }, stages: [] });
assert(C.matchPerson(row(30), { ageMin: 20, ageMax: 40 }));
assert(!C.matchPerson(row(null), { ageMin: 20 }));
assert(C.matchPerson(row(null), {}));
assert.strictEqual(C.ageOn('1990-06-01', '2026-05-15'), 35);

// エクセルから取り込んだ点（5段階に直さず点のまま）
const T6 = { items: [{ id: 'a', label: '仕事の質', max: 6 }, { id: 'b', label: '協調性', max: 94 }] };
assert.strictEqual(C.entryPoint(T6.items[0], { points: { a: 4 } }), 4);
assert.strictEqual(C.entryPoint(T6.items[0], { choices: { a: 0 } }), 6, '点がなければ5段階の選択から');
assert.strictEqual(C.entryScore(T6, { points: { a: 4, b: 50 } }), 54);
assert.strictEqual(C.entryScore(T6, { points: { a: 4 } }), null, 'そろっていなければ null');
assert.deepStrictEqual(C.entryRadar(T6, { points: { a: 3 } }), [50, null]);
assert.strictEqual(C.seasonPeriod('2026夏'), '2026-summer');
assert.strictEqual(C.seasonPeriod('2026冬'), '2026-winter');
assert(C.sameRater('見本 一郎', '見本') && C.sameRater('髙見', '高見 二郎') && !C.sameRater('', '見本'));

// エクセルの段と考課アプリの段の合わせ方
const TX = { items: [{ id: 'a', label: '仕事の質', max: 6 }, { id: 'b', label: '協調性', max: 94 }] };
const rowX = (pk, stage, who, extra) => Object.assign({ personKey: pk, stage, status: 'empty', entry: {}, meta: { reviewer: { name: who }, template: TX } }, extra || {});
const item = (a, b) => [{ 項目: '部内実績', 満点: null, 点: [0, 0, 0] }, { 項目: '仕事の質', 満点: 6, 点: a }, { 項目: '協調性', 満点: 94, 点: b }];
const XP = [
  // 工場：エクセルは二次・三次の欄、考課アプリは一次・二次 → 名前で合わせる
  { 氏名: '見本 A', 拠点: '工場', 社員番号: '1', 考課: { 総点: [0, 54, 64], 評定者: [null, '見本乙', '見本丙'], 項目: item([0, 4, 4], [0, 50, 60]),
    コメント: { 良かった点: [{ 段階: '第二次', 評定者: '見本乙', コメント: '見本：二次の良い点' }], 反省すべき点: [] } } },
  // 名前が合わない段は順番で（実際に付けた人を残す）
  { 氏名: '見本 B', 拠点: '工場', 社員番号: '2', 考課: { 総点: [56, 0, 0], 評定者: ['見本丁', null, null], 項目: item([6, 0, 0], [50, 0, 0]), コメント: {} } },
  // 評定者の欄が空なら、コメントの評定者を使う
  { 氏名: '見本 C', 拠点: '本社', 社員番号: '3', 考課: { 総点: [56, 0, 0], 評定者: ['　', null, null], 項目: item([6, 0, 0], [50, 0, 0]), コメント: { 良かった点: [{ 段階: '第一次', 評定者: '見本戊', コメント: 'x' }] } } },
  // 合計が合わない／入れる段がない／行がない
  { 氏名: '見本 D', 拠点: '本社', 社員番号: '4', 考課: { 総点: [99, 0, 0], 評定者: ['見本戊', null, null], 項目: item([6, 0, 0], [50, 0, 0]), コメント: {} } },
  { 氏名: '見本 E', 拠点: '本社', 社員番号: '5', 考課: { 総点: [56, 56, 0], 評定者: ['見本戊', '見本己', null], 項目: item([6, 6, 0], [50, 50, 0]), コメント: {} } },
  { 氏名: '見本 F', 拠点: '本社', 社員番号: '6', 考課: { 総点: [56, 0, 0], 評定者: ['見本戊', null, null], 項目: item([6, 0, 0], [50, 0, 0]), コメント: {} } },
  { 氏名: '見本 G', 拠点: '本社', 社員番号: '7', 考課: { 総点: [0, 0, 0] } }
];
const RX = [rowX('工場-1', 1, '見本乙 太郎'), rowX('工場-1', 2, '見本丙 次郎'), rowX('工場-2', 1, '見本甲 花子'), rowX('本社-3', 1, '見本戊 三郎'),
  rowX('本社-4', 1, '見本戊 三郎'), rowX('本社-5', 1, '見本戊 三郎')];
const IP = C.excelImportPlan(RX, XP, '2026-12-01T00:00:00Z');
const got = pk => IP.plan.filter(x => x.row.personKey === pk);
assert.deepStrictEqual(got('工場-1').map(x => [x.row.stage, x.xlStage, x.other]), [[1, 2, false], [2, 3, false]]);
assert.deepStrictEqual(got('工場-1')[0].entry.points, { a: 4, b: 50 });
assert.strictEqual(got('工場-1')[0].entry.goodPoints, '見本：二次の良い点');
assert.strictEqual(got('工場-1')[0].entry.source, 'excel');
assert.deepStrictEqual(got('工場-2').map(x => [x.row.stage, x.rater, x.other]), [[1, '見本丁', true]]);
assert.deepStrictEqual(got('本社-3').map(x => [x.rater, x.other]), [['見本戊', false]]);
// 評定者の欄とコメントの評定者が違うときは、経路にいるほう（どちらもいなければコメントを書いた人）
const withCell = (cell, rows) => C.excelImportPlan(rows, [Object.assign({}, XP[2], { 考課: Object.assign({}, XP[2].考課, { 評定者: [cell, null, null] }) })], 'x').plan.map(x => [x.rater, x.other]);
assert.deepStrictEqual(withCell('見本癸', [rowX('本社-3', 1, '見本戊 三郎')]), [['見本戊', false]]);
assert.deepStrictEqual(withCell('見本癸', [rowX('本社-3', 1, '見本癸 九郎')]), [['見本癸', false]]);
assert.deepStrictEqual(withCell('見本癸', [rowX('本社-3', 1, '見本壬 八郎')]), [['見本戊', true]]);
assert.strictEqual(got('本社-4').length, 0);
assert.deepStrictEqual(IP.problems.map(x => x.name), ['見本 D', '見本 E', '見本 F']);
assert(IP.problems[0].msg.includes('総点と合わない'));
assert(IP.problems[1].msg.includes('入れる段がない'));
assert(IP.problems[2].msg.includes('行がない'));
// 考課アプリで提出済みの段には入れない（エクセルから入れたものは入れ直せる）
const IP2 = C.excelImportPlan([rowX('本社-3', 1, '見本戊', { status: 'submitted', entry: { choices: {} } })], [XP[2]], 'x');
assert.strictEqual(IP2.plan.length, 0);
const IP3 = C.excelImportPlan([rowX('本社-3', 1, '見本戊', { status: 'submitted', entry: { source: 'excel' } })], [XP[2]], 'x');
assert.strictEqual(IP3.plan.length, 1);

// 部署ごとの評価者（☑の表）
{
  const P = (code, name, grade, extra) => Object.assign({ site: '工場', dept: '見本課', code, name, grade, decision: { status: '対象' } }, extra || {});
  const ppl = [P('1', '見本 課長', 'MGR3-1'), P('2', '見本 部長', 'MGR4-1'), P('3', '見本 工場長', 'MGR5-1'), P('4', '見本 一般', 'G2-1'), P('5', '見本 主任', 'G3-1'),
    P('6', '見本 個別', 'G2-1'), P('7', '見本 退職', 'G2-1', { decision: { status: '退職' } }), P('8', '見本 他部署', 'G2-1', { dept: '見本係' })];
  const K = c => '工場-' + c, byK = C.indexPeople(ppl);
  // 本人と下の等級は飛ばす、3人まで
  assert.deepStrictEqual(C.deptRoute(ppl[3], [K(1), K(2), K(3)], byK), [K(1), K(2), K(3)]);
  assert.deepStrictEqual(C.deptRoute(ppl[0], [K(1), K(2), K(3)], byK), [K(2), K(3)], '課長本人は部長→工場長');
  assert.deepStrictEqual(C.deptRoute(ppl[1], [K(1), K(2), K(3)], byK), [K(3)], '部長は課長に評価されない');
  assert.deepStrictEqual(C.deptRoute(ppl[3], [K(5), K(1)], byK), [K(1)], '評価者になれない等級は入れない');
  // 足すときは等級の順の位置に
  assert.deepStrictEqual(C.toggleReviewer([K(1), K(3)], K(2), true, byK), [K(1), K(2), K(3)]);
  assert.deepStrictEqual(C.toggleReviewer([K(2), K(3)], K(1), true, byK), [K(1), K(2), K(3)]);
  assert.deepStrictEqual(C.toggleReviewer([K(1), K(2), K(3)], K(2), false, byK), [K(1), K(3)]);
  // 今の姿：個別の人は数えるだけ、並びは出てくる段の平均
  const routes = { [K(4)]: [K(1), K(2), K(3)], [K(5)]: [K(2), K(3)], [K(1)]: [K(2), K(3)], [K(2)]: [K(3)], [K(3)]: [], [K(6)]: [K(3)], [K(8)]: [K(2)] };
  const V = C.deptReviewerView(ppl, routes, { [K(6)]: [K(3)] });
  const v = V.find(x => x.dept === '工場|見本課');
  assert.deepStrictEqual(v.reviewers, [K(1), K(2), K(3)]);
  assert.strictEqual(v.individual, 1);
  assert.strictEqual(v.total, 6, '退職の人は数えない');
  assert.deepStrictEqual(v.mixed, [K(5)], '部署の並びと違う人');
  assert.deepStrictEqual(V.find(x => x.dept === '工場|見本係').reviewers, [K(2)]);
  // 入れる：個別・退職・他部署は変えない
  const A2 = C.applyDeptReviewers(ppl, routes, { [K(6)]: [K(3)] }, '工場|見本課', [K(2), K(3)]);
  assert.deepStrictEqual(A2.routes[K(4)], [K(2), K(3)]);
  assert.deepStrictEqual(A2.routes[K(1)], [K(2), K(3)]);
  assert.deepStrictEqual(A2.routes[K(6)], [K(3)]);
  assert.strictEqual(A2.routes[K(7)], undefined);
  assert.deepStrictEqual(A2.routes[K(8)], [K(2)]);
  assert.deepStrictEqual(A2.changed, [K(4)]);
  assert.deepStrictEqual(v.selfReviewers.sort(), [K(1), K(2), K(3)].sort(), 'この部署で評価者になっている人');
  // 評価者本人の経路（上の人まで続く）は、部署の並びに数えない・変えない
  const r2 = { [K(4)]: [K(1), K(2)], [K(5)]: [K(1), K(2)], [K(1)]: [K(2), K(3)], [K(2)]: [K(3)], [K(3)]: [] };
  const v2 = C.deptReviewerView(ppl.slice(0, 5), r2, {})[0];
  assert.deepStrictEqual(v2.reviewers, [K(1), K(2)], '課長の上（工場長）は入れない');
  assert.deepStrictEqual(v2.mixed, []);
  const A3 = C.applyDeptReviewers(ppl.slice(0, 5), r2, {}, '工場|見本課', [K(2)]);
  assert.deepStrictEqual(A3.routes[K(1)], [K(2), K(3)], '外した課長の経路は変えない');
  assert.deepStrictEqual(A3.routes[K(4)], [K(2)]);
  // 経路が2通りあるときは、多いほうを部署の並びにして、少ないほうの人を「そろっていない」に
  const ppl3 = ppl.slice(0, 5).concat([P('9', '見本 二班', 'G2-1'), P('10', '見本 三班', 'G2-1')]);
  const r3 = Object.assign({}, r2, { [K(9)]: [K(1), K(2)], [K(10)]: [K(2), K(3)] });
  const v3 = C.deptReviewerView(ppl3, r3, {})[0];
  assert.deepStrictEqual(v3.reviewers, [K(1), K(2)]);
  assert.deepStrictEqual(v3.mixed, [K(10)]);
  // 評価者がつながる部署どうしをまとめる
  {
    const Q = (site, dept, code, grade) => ({ site, dept, code, name: '見本' + code, grade, decision: { status: '対象' } });
    const pq = [Q('工場', '技術', 'a', 'MGR4-1'), Q('工場', '製造', 'b', 'MGR3-1'), Q('工場', '長', 'z', 'MGR5-1'), Q('本社', '総務', 'c', 'MGR4-1'), Q('本社', '社長室', 'y', 'MGR5-1'),
      Q('工場', '技術', '1', 'G1-1'), Q('工場', '製造', '2', 'G1-1'), Q('工場', '総務', '3', 'G1-1'), Q('本社', '総務', '4', 'G1-1'), Q('本社', '新部署', '5', 'G1-1')];
    const kk = c => (['a', 'b', 'z', '1', '2', '3'].includes(c) ? '工場-' : '本社-') + c;
    const rq = { [kk('1')]: [kk('a'), kk('z')], [kk('2')]: [kk('b'), kk('z')], [kk('3')]: [kk('c'), kk('y')], [kk('4')]: [kk('c'), kk('y')] };
    const B = C.deptBlocks(C.deptReviewerView(pq, rq, {}), pq);
    assert.deepStrictEqual(B.map(b => b.depts.map(d => d.dept).sort()), [['工場|技術', '工場|製造'], ['工場|総務', '本社|総務'], ['工場|長', '本社|新部署', '本社|社長室']], '人の多いまとまりから');
    assert.deepStrictEqual(B.find(b => b.title === '見本z').reviewers, [kk('b'), kk('a'), kk('z')], '列は等級の低い順');
    assert.deepStrictEqual(B.find(b => b.title === '見本y').reviewers, [kk('c'), kk('y')], '工場の総務は総務のまとまりに');
    assert.deepStrictEqual(B[2].reviewers, [], '評価者のいない部署は最後');
  }
  // 新しく評価者にした人（ふつうの人だった主任など）は、自分の経路を変えない
  const A4 = C.applyDeptReviewers(ppl.slice(0, 5), r2, {}, '工場|見本課', [K(1), K(2), K(5)]);
  assert.deepStrictEqual(A4.routes[K(5)], [K(1), K(2)]);
}

console.log('ok appraisal core');
