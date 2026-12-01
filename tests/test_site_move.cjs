// 今の住所 → 新しい住所へ自動で移る仕組み（site_move.js と hanaoka_auth.js の先頭）の確かめ。
// 使い方: node tests/test_site_move.cjs
'use strict';
const fs = require('fs');
const path = require('path');
const assert = require('assert');
const root = path.join(__dirname, '..');

function block(file) {
  const t = fs.readFileSync(path.join(root, file), 'utf8').replace(/\r\n/g, '\n');
  const m = t.match(/\/\* SITE_MOVE_BEGIN \*\/([\s\S]*?)\/\* SITE_MOVE_END \*\//);
  assert.ok(m, file + ' に SITE_MOVE_BEGIN 〜 SITE_MOVE_END が無い');
  return m[1];
}
const a = block('site_move.js'), b = block('hanaoka_auth.js');
assert.strictEqual(a, b, 'site_move.js と hanaoka_auth.js の処理が違う（両方を同じに直す）');

function run(code, url, opt) {
  opt = opt || {};
  const u = new URL(url);
  let moved = null;
  const win = {};
  const loc = { hostname: u.hostname, pathname: u.pathname, search: u.search, hash: u.hash, replace: (x) => { moved = x; } };
  win.top = opt.iframe ? {} : win; win.self = win;
  new Function('location', 'window', code)(loc, win);
  return { moved, flag: !!win.__haMoving };
}
const on = a.replace('var ON = false;', 'var ON = true;');
assert.notStrictEqual(on, a, 'var ON = false; が見つからない');

// 切り替え前（ON = false）は何もしない
assert.strictEqual(run(a, 'https://hanaoka-apps.github.io/hanaoka-ops/hanaoka_hub.html').moved, null);

// 切り替え後
const N = 'https://apps.hanaoka-corp.co.jp/';
assert.strictEqual(run(on, 'https://hanaoka-apps.github.io/hanaoka-ops/hanaoka_hub.html').moved, N + 'hanaoka_hub.html');
assert.strictEqual(run(on, 'https://hanaoka-apps.github.io/hanaoka-ops/wf_app.html?req=SETTLE-1#x').moved, N + 'wf_app.html?req=SETTLE-1#x');
assert.strictEqual(run(on, 'https://hanaoka-apps.github.io/hanaoka-ops/fujin/FUJIN.html#tab=stock_detective').moved, N + 'fujin/FUJIN.html#tab=stock_detective');
assert.strictEqual(run(on, 'https://hanaoka-apps.github.io/hanaoka-ops/').moved, N);
assert.strictEqual(run(on, 'https://hanaoka-apps.github.io/hanaoka-ops').moved, N);
assert.ok(run(on, 'https://hanaoka-apps.github.io/hanaoka-ops/case_management.html').flag, '移るときは __haMoving を立てる');
// 移さないもの
assert.strictEqual(run(on, 'https://hanaoka-apps.github.io/hanaoka-ops/hikkoshi.html').moved, null, '引っ越しページは移さない');
assert.strictEqual(run(on, 'https://hanaoka-apps.github.io/hanaoka-ops/auth.html#code=1').moved, null, 'サインインの戻り先は移さない');
assert.strictEqual(run(on, 'https://hanaoka-apps.github.io/hanaoka-ops/fujin/value_analysis.html', { iframe: true }).moved, null, 'iframe の中は移さない');
assert.strictEqual(run(on, 'https://apps.hanaoka-corp.co.jp/hanaoka_hub.html').moved, null, '新しい住所では何もしない');
assert.strictEqual(run(on, 'https://hanaoka-apps.github.io/other-repo/x.html').moved, null, 'ほかのリポジトリは移さない');
assert.strictEqual(run(on, 'http://localhost:8794/hanaoka_hub.html').moved, null, '手元では何もしない');

// hanaoka_auth.js を読まない画面は、site_move.js を読む
const pages = fs.readdirSync(root).filter((f) => f.endsWith('.html'));
const missing = pages.filter((f) => {
  const t = fs.readFileSync(path.join(root, f), 'utf8');
  return f !== 'hikkoshi.html' && !t.includes('hanaoka_auth.js') && !t.includes('site_move.js');
});
assert.deepStrictEqual(missing, [], '移る仕組みを読まない画面がある: ' + missing.join(', '));
assert.ok(fs.readFileSync(path.join(root, 'fujin', 'FUJIN.html'), 'utf8').includes('../site_move.js'), 'FUJIN が site_move.js を読まない');
console.log('ok site_move');
