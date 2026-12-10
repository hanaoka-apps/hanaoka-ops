/* ============================================================
   役割で判定する（ワークフローの役割マスタ WF_Role を読む）

   使える人・管理者の名簿をコードに書かないための共通部品。
   名簿は 花岡車輌サイト（msteams_7aab51）のリスト WF_Role にある
   （ワークフローアプリ wf_app.html・HANAOKA LINK と同じもの）。
     Title      … 役割の名前（例：スケジュールの管理）
     MemberUPNs … その役割の人のサインインのアドレス（; 区切り）
     Active     … いいえ のときは使わない

   使い方：
     const ok = await WfRole.has(token, 'スケジュールの管理', currentAccount.username);
     token は Sites.Read.All か Sites.ReadWrite.All の入った Graph のトークン
     （関数を渡してもよい。null を返したら「入っていない」）。

   読めない・失敗したときは「入っていない」として扱う（全員に開くのではなく閉じる側）。
   サインインのアドレスは UPN（@…onmicrosoft.com）とメール（@…co.jp）のどちらでも来るので、
   会社のアドレスどうしは @ の前で同じ人とみなす（kh_settle.html と同じ考え方）。
   ============================================================ */
(function () {
  var SITE = 'hanaokacorp.sharepoint.com:/sites/msteams_7aab51:';
  var LIST = 'WF_Role';
  var GRAPH = 'https://graph.microsoft.com/v1.0';
  var OWN_DOMAINS = ['hanaokacorp.onmicrosoft.com', 'hanaoka-corp.co.jp'];
  var cache = null;   // 1つの画面で何度呼んでも、読むのは1回

  function who(addr) {
    var a = String(addr || '').trim().toLowerCase();
    var i = a.lastIndexOf('@');
    if (i < 0) return a;
    return OWN_DOMAINS.indexOf(a.slice(i + 1)) >= 0 ? a.slice(0, i) : a;
  }

  async function getJson(url, token) {
    var r = await fetch(url, { headers: { Authorization: 'Bearer ' + token } });
    if (!r.ok) throw new Error('WF_Role を読めませんでした（' + r.status + '）');
    return r.json();
  }

  async function load(token) {
    var site = await getJson(GRAPH + '/sites/' + SITE + '?$select=id', token);
    var url = GRAPH + '/sites/' + site.id + '/lists/' + LIST + '/items?$expand=fields($select=Title,MemberUPNs,Active)&$top=500';
    var rows = [];
    while (url) {
      var d = await getJson(url, token);
      (d.value || []).forEach(function (x) { if (x.fields) rows.push(x.fields); });
      url = d['@odata.nextLink'] || null;
    }
    return rows;
  }

  /* titles：役割の名前（1つか配列）。どれかに入っていれば true */
  async function has(token, titles, username) {
    try {
      var me = who(username);
      if (!me) return false;
      var t = typeof token === 'function' ? await token() : token;
      if (!t) return false;
      var want = [].concat(titles);
      if (!cache) cache = load(t);
      var rows = await cache;
      return rows.some(function (f) {
        return want.indexOf(f.Title) >= 0 && f.Active !== false &&
          String(f.MemberUPNs || '').split(';').some(function (u) { return who(u) === me; });
      });
    } catch (e) {
      cache = null;   // 次に呼んだときに読み直す
      console.warn('役割を確かめられませんでした（使えない側にします）', e);
      return false;
    }
  }

  window.WfRole = { has: has, _who: who, _reset: function () { cache = null; } };
})();
