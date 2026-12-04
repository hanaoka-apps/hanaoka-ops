/* ============================================================
   今の住所 → 新しい住所へ自動で移る（site_move.js、2026-12）
   ------------------------------------------------------------
   社内アプリの公開先を https://hanaoka-apps.github.io/hanaoka-ops/ から
   https://apps.hanaoka-corp.co.jp/ に移す。切り替えの日（2026-12-08）に ON を true にすると、
   今の住所で開いた画面は、新しい住所の同じ画面（? と # も同じ）へ移る。
   ・新しい住所では何もしない（今の住所のときだけ動く）
   ・設定の引っ越し（hikkoshi.html）と、サインインの戻り先（auth.html）は移さない
   ・別の画面の中（iframe）では移さない（外側の画面が移るので）
   同じ処理が hanaoka_auth.js の先頭にもある（SITE_MOVE_BEGIN 〜 SITE_MOVE_END）。
   このファイルは hanaoka_auth.js を読まない画面（使い方のページ・Sales HUB・FUJIN など）が <head> のはじめで読む。
   変えるときは両方を同じに直す（tests/test_site_move.cjs が確かめる）。
   ============================================================ */
/* SITE_MOVE_BEGIN */
(function () {
  var ON = true;   // 2026-12-08 切り替え（false にすると移さない）
  // 移さない画面：設定の引っ越し・サインインの戻り先と、
  // この端末にだけ記録がある画面（入金消込・EC売上・ふるさと納税。使う人への個別の案内が済んだら、ここから外す）
  var STAY = ['hikkoshi.html', 'auth.html',
              'nyukin_cockpit.html', 'ar_billing.html', 'ec_sales.html', 'furusato_sales.html'];
  try {
    if (!ON || location.hostname !== 'hanaoka-apps.github.io') return;
    var base = '/hanaoka-ops/';
    var p = location.pathname;
    if (p === '/hanaoka-ops') p = base;
    if (p.indexOf(base) !== 0) return;
    var rest = p.slice(base.length);
    if (STAY.indexOf(rest) >= 0) return;
    if (window.top !== window.self) return;
    window.__haMoving = true;
    location.replace('https://apps.hanaoka-corp.co.jp/' + rest + location.search + location.hash);
  } catch (e) { /* 移せなくても画面は止めない */ }
})();
/* SITE_MOVE_END */
