// wf_role.js（役割で判定する共通部品）の確かめ。見本の名簿で、入れる人・入れない人・読めないときを見る。
// 実行：node tests/test_wf_role.cjs
const fs = require('fs');
const path = require('path');
const vm = require('vm');
const assert = require('assert');

const code = fs.readFileSync(path.join(__dirname, '..', 'wf_role.js'), 'utf8');

// 見本の名簿（実在しない人）
const ROWS = [
  { Title: 'スケジュールの管理', MemberUPNs: 'admin.a@hanaokacorp.onmicrosoft.com; Admin.B@hanaoka-corp.co.jp', Active: true },
  { Title: '支払決済予定', MemberUPNs: 'pay.a@hanaokacorp.onmicrosoft.com;pay.b@hanaokacorp.onmicrosoft.com', Active: true },
  { Title: '支払決済予定', MemberUPNs: 'old.member@hanaokacorp.onmicrosoft.com', Active: false },
  { Title: 'WF管理者', MemberUPNs: 'wf.admin@hanaokacorp.onmicrosoft.com' },
  { Title: 'スケジュールの管理', MemberUPNs: 'outsider@example.com' },
];

function load(fetchImpl) {
  const ctx = { window: {}, console: { warn() {} }, fetch: fetchImpl };
  vm.createContext(ctx);
  vm.runInContext(code, ctx);
  return ctx.window.WfRole;
}

function okFetch(counter) {
  return async (url, opt) => {
    counter.n++;
    assert.ok(opt.headers.Authorization === 'Bearer T');
    if (url.includes('?$select=id')) return { ok: true, json: async () => ({ id: 'SITE' }) };
    if (url.includes('/lists/WF_Role/items') && !url.includes('page2'))
      return { ok: true, json: async () => ({ value: ROWS.slice(0, 3).map(f => ({ fields: f })), '@odata.nextLink': 'https://graph.microsoft.com/v1.0/page2' }) };
    if (url.includes('page2')) return { ok: true, json: async () => ({ value: ROWS.slice(3).map(f => ({ fields: f })) }) };
    throw new Error('想定外の URL ' + url);
  };
}

(async () => {
  const c = { n: 0 };
  const R = load(okFetch(c));
  const admin = 'スケジュールの管理', pay = '支払決済予定';

  // 入れる人：UPN でもメールでも、大文字でも
  assert.strictEqual(await R.has('T', admin, 'admin.a@hanaokacorp.onmicrosoft.com'), true);
  assert.strictEqual(await R.has('T', admin, 'admin.a@hanaoka-corp.co.jp'), true);
  assert.strictEqual(await R.has('T', admin, 'ADMIN.B@hanaokacorp.onmicrosoft.com'), true);
  assert.strictEqual(await R.has(async () => 'T', pay, 'pay.b@hanaoka-corp.co.jp'), true);
  // 入れない人：役割に無い・別の役割・止めた行・会社以外のアドレスの @ の前だけ同じ
  assert.strictEqual(await R.has('T', admin, 'pay.a@hanaokacorp.onmicrosoft.com'), false);
  assert.strictEqual(await R.has('T', pay, 'admin.a@hanaokacorp.onmicrosoft.com'), false);
  assert.strictEqual(await R.has('T', pay, 'old.member@hanaokacorp.onmicrosoft.com'), false);
  assert.strictEqual(await R.has('T', admin, 'outsider@hanaoka-corp.co.jp'), false);
  assert.strictEqual(await R.has('T', admin, 'outsider@example.com'), true);   // 同じアドレスなら会社以外でも
  assert.strictEqual(await R.has('T', admin, ''), false);
  assert.strictEqual(await R.has('T', admin, undefined), false);
  // 2ページ目（nextLink）も読む
  assert.strictEqual(await R.has('T', 'WF管理者', 'wf.admin@hanaokacorp.onmicrosoft.com'), true);
  // 名簿は1回だけ読む（サイト1回＋2ページ）
  assert.strictEqual(c.n, 3);

  // 閉じる側：トークンが無い・読めない（403）・通信の失敗
  assert.strictEqual(await load(okFetch({ n: 0 })).has(async () => null, admin, 'admin.a@hanaokacorp.onmicrosoft.com'), false);
  const R403 = load(async () => ({ ok: false, status: 403, json: async () => ({}) }));
  assert.strictEqual(await R403.has('T', admin, 'admin.a@hanaokacorp.onmicrosoft.com'), false);
  const Rerr = load(async () => { throw new Error('network'); });
  assert.strictEqual(await Rerr.has('T', admin, 'admin.a@hanaokacorp.onmicrosoft.com'), false);
  const Rthrow = load(okFetch({ n: 0 }));
  assert.strictEqual(await Rthrow.has(async () => { throw new Error('token'); }, admin, 'admin.a@hanaokacorp.onmicrosoft.com'), false);

  console.log('wf_role.js：すべて通りました');
})().catch(e => { console.error(e); process.exit(1); });
