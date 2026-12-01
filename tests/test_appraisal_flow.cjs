// 人事考課：見本の保存先で「名簿→勤怠→確認→依頼」を通し、だれに何が見えるかを確かめる。データはすべて架空。
const assert = require('assert');
globalThis.AppraisalCore = require('../appraisal_core.js');
require('../appraisal_admin.js');
require('../appraisal_demo.js');
const C = globalThis.AppraisalCore, A = globalThis.AppraisalAdmin, Demo = globalThis.AppraisalDemo;

(async () => {
  const store = await Demo.seed(Demo.DemoStore());
  const D = '@demo.invalid';

  // 設定する人：設定が読める・全行が見える
  store.setUser('soumu' + D);
  assert(await store.isAdmin());
  const settings = await store.loadSettings();
  const state = A.stateFrom(settings, '2026-summer');
  assert.strictEqual(state.meta.lastSync.ok, true);
  assert(state.meta.requestedAt, '依頼した日が残る');
  const all = await store.loadEval();
  assert(all.length >= 20);
  assert(!all.some(r => JSON.stringify(r).includes('123456')), '評価の行に金額が入らない');
  const att = await store.loadAttendance();
  assert(!JSON.stringify(att).includes('123456'), '勤怠の行に金額が入らない');

  // 名簿に増えた人は確認待ち → 依頼の前に止まる
  assert(C.setupIssues(state).some(m => m.includes('見本 中途八郎')));
  await assert.rejects(A.activate(store, state, {}), e => e.issues && e.issues.length > 0);

  // 一部期間・対象外の判定が残っている
  const shin = state.people.find(p => p.code === '105');
  assert.strictEqual(shin.decision.status, '一部期間');
  assert.strictEqual(shin.decision.from, '2026-04-13');
  assert.strictEqual(state.people.find(p => p.code === '306').decision.status, '対象外');
  assert(state.people.find(p => p.code === '305').flags.some(f => f.code === 'absent'), '出勤0日の月を見つける');

  // 営業課長：自分が評価者の人だけ。自分の段は書ける、上の段（部長の下書き）は見るだけ
  store.setUser('eigyo-kacho' + D);
  assert(!(await store.isAdmin()));
  await assert.rejects(store.loadSettings());
  const kacho = await store.loadEval();
  const keys = [...new Set(kacho.map(r => r.personKey))].sort();
  assert.deepStrictEqual(keys, ['本社-103', '本社-104', '本社-105']);
  assert(!kacho.some(r => r.personKey === '本社-102'), '自分の評価は見えない');
  assert(!kacho.some(r => r.personKey.startsWith('工場')), '担当外は見えない');
  const second = kacho.find(r => r.personKey === '本社-103' && r.stage === 2);
  await assert.rejects(store.saveEntry(second, { choices: {} }, 'draft'), e => e.status === 403, '上の段は書けない');
  const first = kacho.find(r => r.personKey === '本社-105' && r.stage === 1);
  const saved = await store.saveEntry(first, { choices: { i1: 1 } }, 'draft');
  await assert.rejects(store.saveEntry(first, { choices: { i1: 2 } }, 'draft'), e => e.status === 412, '古い版で上書きしない');
  await store.saveEntry(saved, { choices: { i1: 2 } }, 'draft');
  assert.strictEqual((await store.loadAttendance()).length, 3, '勤怠も担当の人だけ');

  // 製造課長：工場の3人。管理本部長（三次）：工場と本社の担当分
  store.setUser('seizo-kacho' + D);
  assert.deepStrictEqual([...new Set((await store.loadEval()).map(r => r.personKey))].sort(), ['工場-303', '工場-304', '工場-305']);
  store.setUser('kanri-honbucho' + D);
  const hb = [...new Set((await store.loadEval()).map(r => r.personKey))];
  assert(hb.includes('工場-303') && hb.includes('本社-102') && hb.includes('本社-203'));

  // 指定の人（社長）：全行を見られるが、設定はできず、評価も書けない
  store.setUser('shacho' + D);
  assert.strictEqual((await store.loadEval()).length, all.length);
  assert(!(await store.isAdmin()));
  await assert.rejects(store.saveEntry((await store.loadEval())[0], {}, 'draft'), e => e.status === 403);

  // 一般社員：何も見えない
  store.setUser('ippan' + D);
  assert.strictEqual((await store.loadEval()).length, 0);
  assert.strictEqual((await store.loadAttendance()).length, 0);

  // 評価者の付け替え：入力が始まった段は変えられない／始まっていない段は旧担当が見えなくなる
  store.setUser('soumu' + D);
  const st2 = A.stateFrom(await store.loadSettings(), '2026-summer');
  st2.people = st2.people.filter(p => p.code !== '107');
  st2.routes = Object.assign({}, st2.routes, { '本社-103': ['本社-202', '本社-101'] });
  await assert.rejects(A.activate(store, st2, {}), e => e.issues && e.issues[0].includes('評価者を変えられません'));
  st2.routes['本社-103'] = ['本社-102', '本社-101'];
  st2.routes['工場-305'] = ['工場-302', '本社-201'];                       // 二次の工場長を外す（未入力の段）
  const res = await A.activate(store, st2, {});
  assert(res.ok);
  store.setUser('kojo-cho' + D);
  assert(!(await store.loadEval()).some(r => r.personKey === '工場-305'), '外れた評価者は見えなくなる');
  assert(!(await store.loadAttendance()).some(r => r.personKey === '工場-305'));

  // 締めたら全員書けなくなる
  store.setUser('soumu' + D);
  st2.meta.locked = true;
  await A.activate(store, st2, {});
  store.setUser('eigyo-kacho' + D);
  const locked = (await store.loadEval()).find(r => r.personKey === '本社-104' && r.stage === 1);
  await assert.rejects(store.saveEntry(locked, {}, 'draft'), e => e.status === 403);

  // 実際の権限を人ごとに確かめる（見本では保存先の権限表を読む）
  store.setUser('soumu' + D);
  const st4 = A.stateFrom(await store.loadSettings(), '2026-summer');
  Object.assign(st4, { people: st2.people, routes: st2.routes, meta: st2.meta });   // 上で締めた状態（保存はしていない）に合わせる
  const bad = await A.checkEffective(store, A.stateFrom(await store.loadSettings(), '2026-summer'), [{ upn: 'eigyo-kacho' + D }]);
  assert(!bad.ok, '設定と実際の権限がずれていたら見つける');
  const ck = await A.checkEffective(store, st4, [{ upn: 'eigyo-kacho' + D }, { upn: 'ippan' + D }, { upn: 'shacho' + D }]);
  assert(ck.ok, JSON.stringify(ck.users.map(u => u.bad)));
  assert.strictEqual(ck.users[1].view, 0, '一般社員は何も見えない');
  assert(ck.users[0].edit > 0 === false, '締めたあとは課長も書けない');

  // 名簿（設定する人・全件を見る人）を変えたら、リストの権限を整え直すまで依頼できない
  store.setUser('soumu' + D);
  const st3 = A.stateFrom(await store.loadSettings(), '2026-summer');
  st3.people = st3.people.filter(p => p.code !== '107');
  assert(A.listAccessReady(st3.access));
  st3.access.viewers = st3.access.viewers.concat([{ upn: 'eigyo-bucho' + D, name: 'x' }]);
  assert(!A.listAccessReady(st3.access));
  await assert.rejects(A.activate(store, st3, {}), e => e.issues[0].includes('リストの権限を整える'));

  // 評価者だけの人は、勤怠を写したあとでもチェックが出ない
  const st5 = A.stateFrom(await store.loadSettings(), '2026-summer');
  st5.people.push({ code: 'M365-x', name: '見本 役員', site: '評価者のみ', dept: '', grade: '', reviewerOnly: true, account: { upn: 'kaicho' + D }, reviewerException: { reason: '役員' }, decision: { status: '対象外', reason: '評価者のみ', flagCodes: [] } });
  A.refreshFlags(st5, await A.attendanceIndex(store, '2026-summer'), true);
  assert.deepStrictEqual(st5.people.find(p => p.reviewerOnly).flags, []);
  assert(!C.setupIssues(st5).some(m => m.includes('見本 役員')));

  // 次の回へ引き継ぐ：経路・個別・上長・飛ばす人・様式はそのまま、人は設定だけ（確認の結果やチェックは写さない）
  {
    const prev = A.stateFrom(await store.loadSettings(), '2026-summer');
    prev.overrides = Object.assign({}, prev.overrides, { 'x-1': ['x-9'] });
    const co = A.carryOver(prev);
    assert.deepStrictEqual(co.routes, prev.routes);
    assert.deepStrictEqual(co.overrides['x-1'], ['x-9']);
    assert.deepStrictEqual(co.templates, prev.templates);
    assert.deepStrictEqual(co.heads, prev.heads);
    co.routes['x-2'] = ['x'];
    assert.strictEqual(prev.routes['x-2'], undefined, '写しなので前の回は変わらない');
    assert(co.people.length && co.people.every(p => !p.decision && !p.flags), '確認の結果・チェックは写さない');
    const acc = prev.people.find(p => p.account && !p.reviewerOnly && !(p.decision && p.decision.status === '退職'));
    assert.deepStrictEqual(co.people.find(p => C.personKey(p) === C.personKey(acc)).account, acc.account);
    const co2 = A.carryOver({ people: [{ code: '9', name: '見本 役員', site: '評価者のみ', dept: '', reviewerOnly: true, manual: true, account: { upn: 'y' + D }, decision: { status: '対象外', reason: '評価者のみ' } },
      { code: '8', name: '見本 退職', site: '本社', dept: '見本', decision: { status: '退職' } }] });
    assert.deepStrictEqual(co2.people.map(p => [p.name, !!p.reviewerOnly]), [['見本 役員', true]], '評価者だけの人は残し、退職の人は写さない');
    assert.strictEqual(co2.people[0].decision.status, '対象外', '評価者だけの人の「評価者のみ」は残す');
    // 名簿を読むと、アカウント・評価者の例外を引き継ぐ（確認の結果は空から）
    const roster = { 対象者: [{ 社員番号: acc.code, 氏名: acc.name, 拠点: acc.site, 部署: acc.dept, 等級: acc.grade }] };
    const withEx = co.people.map(p => C.personKey(p) === C.personKey(acc) ? Object.assign({}, p, { reviewerException: { reason: '見本の例外' } }) : p);
    const got = A.peopleFromBonus(roster, withEx).people.find(p => C.personKey(p) === C.personKey(acc));
    assert.deepStrictEqual(got.account, acc.account);
    assert.strictEqual(got.reviewerException.reason, '見本の例外');
    assert.strictEqual(got.decision, undefined);
  }

  console.log('ok appraisal flow');
})().catch(e => { console.error(e); process.exit(1); });
