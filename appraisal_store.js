/* 人事考課：データの読み書き（SharePoint のリスト）と、行ごとの権限の付け替え。
   - サインインは共通の hanaoka_auth.js。新しいアプリ登録・新しい権限は使わない
     （Graph の Sites.ReadWrite.All と、SharePoint の AllSites.FullControl はどちらも付与済み）。
   - 置き場は Executive Workspace。サイトの管理者は、リストの権限に関係なく全部見られるので、名簿の人だけであることを確かめる。
   - 誰が何を読めるかは SharePoint の権限がそのまま決める。画面のコードで「見せない」ことに頼らない。
   - 権限を変えられるのは、サインインした人がサイトの所有者のときだけ（委任なので、本人の権限の範囲まで）。
   ★このファイルに実データ（氏名・評価・給与・アカウント）は入れない。リポジトリは公開されている。 */
(function (root) {
  'use strict';
  const C = root.AppraisalCore;
  const TENANT_HOST = 'hanaokacorp.sharepoint.com';
  // 置き場は Executive Workspace（給与データと同じ、役員と指定の人の限定サイト）。
  // 花岡車輌サイトは Teams のサイトで、グループの所有者（指定の4名以外も含む）がサイトの管理者として全部見られるため使わない（2026-11-30 福田決定）。
  const SITE_PATH = '/sites/executive-workspace';
  const PAYROLL_SITE = TENANT_HOST + ':/sites/executive-workspace';   // 給与データ（指定の人だけが読める）
  const GRAPH = 'https://graph.microsoft.com/v1.0';
  const SCOPES = ['User.Read', 'Sites.ReadWrite.All'];
  const SP_SCOPES = ['https://' + TENANT_HOST + '/AllSites.FullControl'];
  const DATA = { name: 'Data', text: { allowMultipleLines: true, textType: 'plain' } };
  const LISTS = {
    settings:   { name: '考課_設定', cols: [{ name: 'Kind', text: {} }] },
    eval:       { name: '考課_評価', cols: [{ name: 'Period', text: {} }, { name: 'PersonKey', text: {} }, { name: 'Stage', number: {} }, { name: 'Status', text: {} }, { name: 'Meta', text: { allowMultipleLines: true, textType: 'plain' } }] },
    attendance: { name: '考課_勤怠', cols: [{ name: 'Period', text: {} }, { name: 'PersonKey', text: {} }] }
  };
  const J = s => { try { return JSON.parse(s || 'null'); } catch (e) { return null; } };
  const sleep = ms => new Promise(r => setTimeout(r, ms));

  /* =========================================================
     本番：Microsoft 365
     ========================================================= */
  function LiveStore() {
    let msal = null, account = null, siteId = null;
    const listIds = {}, roleIds = {}, userIds = {};

    async function token(scopes) {
      try { return (await msal.acquireTokenSilent({ scopes, account })).accessToken; }
      catch (e) { const r = await msal.acquireTokenPopup({ scopes, account }); account = r.account; return r.accessToken; }
    }
    async function graph(path, opt = {}, tries = 0) {
      const res = await fetch(path.startsWith('http') ? path : GRAPH + path, Object.assign({}, opt, {
        headers: Object.assign({ Authorization: 'Bearer ' + await token(opt.scopes || SCOPES), 'Content-Type': 'application/json' }, opt.headers || {}) }));
      if ((res.status === 429 || res.status === 503) && tries < 6) { await sleep((+res.headers.get('Retry-After') || 2) * 1000); return graph(path, opt, tries + 1); }
      if (opt.allow404 && res.status === 404) return null;
      if (!res.ok) {
        let m = ''; try { m = (await res.json()).error.message; } catch (e) {}
        const err = new Error(res.status === 412 ? 'ほかの人（または別の画面）が先に保存しました。読み直してから、もう一度入れてください。'
          : res.status === 403 ? 'この操作をする権限がありません。' : '[' + res.status + '] ' + (m || path));
        err.status = res.status; throw err;
      }
      return res.status === 204 ? null : res.json();
    }
    /* SharePoint の窓口（行ごとの権限は Graph ではできないため） */
    async function sp(path, opt = {}, tries = 0) {
      const res = await fetch('https://' + TENANT_HOST + SITE_PATH + '/_api' + path, Object.assign({}, opt, {
        headers: Object.assign({ Authorization: 'Bearer ' + await token(SP_SCOPES), Accept: 'application/json;odata=nometadata', 'Content-Type': 'application/json;odata=nometadata' }, opt.headers || {}) }));
      if ((res.status === 429 || res.status === 503) && tries < 6) { await sleep((+res.headers.get('Retry-After') || 2) * 1000); return sp(path, opt, tries + 1); }
      if (!res.ok) {
        let m = ''; try { m = (await res.json())['odata.error'].message.value; } catch (e) {}
        const err = new Error('[SharePoint ' + res.status + '] ' + (m || path)); err.status = res.status; throw err;
      }
      const t = await res.text(); return t ? JSON.parse(t) : null;
    }
    async function site() {
      if (siteId) return siteId;
      siteId = (await graph('/sites/' + TENANT_HOST + ':' + SITE_PATH)).id;
      const ls = await graph('/sites/' + siteId + '/lists?$select=id,displayName&$top=500');
      (ls.value || []).forEach(l => { listIds[l.displayName] = l.id; });
      return siteId;
    }
    async function listBase(key) {
      const s = await site(), id = listIds[LISTS[key].name];
      if (!id) { const e = new Error('リスト「' + LISTS[key].name + '」がありません。設定の「リストの準備」で作ってください。'); e.code = 'nolist'; throw e; }
      return '/sites/' + s + '/lists/' + id;
    }
    // 見えないリスト（権限がない）は空として扱う。評価者には設定のリストが見えない
    async function readSeen(key) {
      try { return await readAll(key); } catch (e) { if (e.code === 'nolist') return []; throw e; }
    }
    async function readAll(key) {
      let url = (await listBase(key)) + '/items?$expand=fields&$top=999', out = [];
      while (url) { const r = await graph(url); (r.value || []).forEach(x => out.push({ id: x.id, etag: x.eTag || x['@odata.etag'], f: x.fields })); url = r['@odata.nextLink'] || null; }
      return out;
    }
    const createItem = async (key, fields) => { const r = await graph((await listBase(key)) + '/items', { method: 'POST', body: JSON.stringify({ fields }) }); return { id: r.id, etag: r.eTag || r['@odata.etag'] }; };
    async function updateItem(key, id, fields, etag) {
      await graph((await listBase(key)) + '/items/' + id + '/fields', { method: 'PATCH', body: JSON.stringify(fields), headers: etag ? { 'If-Match': etag } : {} });
      const r = await graph((await listBase(key)) + '/items/' + id);
      return r.eTag || r['@odata.etag'];
    }

    /* ---------- 権限（SharePoint の窓口） ---------- */
    async function roles() {
      if (roleIds.read) return roleIds;
      const r = await sp('/web/roledefinitions?$select=Id,RoleTypeKind,Name');
      (r.value || []).forEach(d => { if (d.RoleTypeKind === 5) roleIds.full = d.Id; if (d.RoleTypeKind === 3) roleIds.edit = d.Id; if (d.RoleTypeKind === 2) roleIds.read = d.Id; });
      if (!roleIds.full || !roleIds.edit || !roleIds.read) throw new Error('サイトの権限レベル（フルコントロール・投稿・閲覧）が見つかりません');
      return roleIds;
    }
    async function userId(upn) {
      const u = upn.toLowerCase();
      if (userIds[u]) return userIds[u];
      const r = await sp('/web/ensureuser', { method: 'POST', body: JSON.stringify({ logonName: 'i:0#.f|membership|' + u }) });
      userIds[u] = r.Id; return r.Id;
    }
    const target = async (key, spId) => { await site(); return "/web/lists(guid'" + listIds[LISTS[key].name] + "')" + (spId ? '/items(' + spId + ')' : ''); };
    async function readAssignments(path) {
      const r = await sp(path + '/roleassignments?$expand=Member,RoleDefinitionBindings');
      return (r.value || []).map(a => ({ principalId: a.PrincipalId, login: a.Member && a.Member.LoginName, title: a.Member && a.Member.Title,
        isGroup: !!(a.Member && a.Member.PrincipalType !== 1), bindings: (a.RoleDefinitionBindings || []).map(b => ({ id: b.Id, kind: b.RoleTypeKind })) }));
    }
    /* desired: {upn: 'full'|'edit'|'read'} に合わせる → 読み直して照合 */
    async function setAccess(key, spId, desired) {
      const path = await target(key, spId), ids = await roles();
      const u = await sp(path + '?$select=HasUniqueRoleAssignments');
      if (!u.HasUniqueRoleAssignments) await sp(path + '/breakroleinheritance(copyRoleAssignments=false,clearSubscopes=' + (spId ? 'true' : 'false') + ')', { method: 'POST' });
      const d = C.diffAccess(desired, await readAssignments(path), ids);
      for (const a of d.add) await sp(path + '/roleassignments/addroleassignment(principalid=' + await userId(a.upn) + ',roledefid=' + a.roleDefId + ')', { method: 'POST' });
      for (const r of d.remove) await sp(path + '/roleassignments/removeroleassignment(principalid=' + r.principalId + ',roledefid=' + r.roleDefId + ')', { method: 'POST' });
      return C.verifyAccess(desired, await readAssignments(path));
    }

    /* その人が実際に見られるか・書けるか（SharePoint が出す「実効の権限」。本人がサインインしなくても確かめられる）
       ViewListItems＝1、EditListItems＝4（下位32ビット） */
    async function effective(key, spId, upn) {
      const path = await target(key, spId);
      await userId(upn);
      const r = await sp(path + "/getusereffectivepermissions(@u)?@u='" + encodeURIComponent('i:0#.f|membership|' + upn.toLowerCase()) + "'");
      const low = Number(r.Low !== undefined ? r.Low : (r.GetUserEffectivePermissions || {}).Low) >>> 0;
      return { view: (low & 1) === 1, edit: (low & 4) === 4 };
    }

    /* サイトの管理者（サイトコレクション管理者）。リストの権限に関係なく、サイトの中のものを全部見て書ける。
       Teams のサイトでは「Microsoft 365 グループの所有者」がここに入るので、グループの所有者を1人ずつに開く。 */
    async function siteAdmins() {
      const r = await sp('/web/siteusers?$filter=IsSiteAdmin eq true&$select=Title,LoginName,PrincipalType');
      const out = [];
      for (const u of r.value || []) {
        const login = String(u.LoginName || '');
        const m = /federateddirectoryclaimprovider\|([0-9a-f-]{36})(_o)?$/i.exec(login);
        if (m) {
          const owners = await graph('/groups/' + m[1] + '/' + (m[2] ? 'owners' : 'members') + '?$select=displayName,userPrincipalName&$top=999');
          (owners.value || []).forEach(o => out.push({ upn: String(o.userPrincipalName || '').toLowerCase(), name: o.displayName, via: u.Title }));
        } else if (u.PrincipalType === 1) out.push({ upn: C.upnFromLogin(login), name: u.Title, via: 'サイトの管理者' });
        else out.push({ upn: '', name: u.Title, via: 'サイトの管理者（グループ）' });
      }
      return out;
    }

    return {
      demo: false,
      effective, siteAdmins,
      async init() {
        msal = new root.msal.PublicClientApplication(root.HanaokaAuth.msalConfig());
        await msal.initialize(); await msal.handleRedirectPromise();
        account = await root.HanaokaAuth.restore(msal, SCOPES); return account;
      },
      async signIn() { account = await root.HanaokaAuth.login(msal, SCOPES); return account; },
      me() { return { upn: String(account && account.username || '').toLowerCase(), name: account && account.name || '' }; },
      async missingLists() { await site(); return Object.keys(LISTS).filter(k => !listIds[LISTS[k].name]).map(k => LISTS[k].name); },
      async createLists() {
        const s = await site(), made = [];
        for (const k of Object.keys(LISTS)) {
          if (listIds[LISTS[k].name]) continue;
          const r = await graph('/sites/' + s + '/lists', { method: 'POST', body: JSON.stringify({ displayName: LISTS[k].name, list: { template: 'genericList', contentTypesEnabled: false }, columns: LISTS[k].cols.concat([DATA]) }) });
          listIds[LISTS[k].name] = r.id; made.push(LISTS[k].name);
        }
        return made;
      },
      /* 設定のリストが読めるか＝設定する人か（読めない人には設定画面を出さない） */
      /* 設定のリストが読めて、名簿の「設定する人」に入っている（名簿がまだ無いときは、読めるだけでよい＝最初の準備） */
      async isAdmin() {
        try {
          await site(); if (!listIds[LISTS.settings.name]) return false;
          const acc = (await readAll('settings')).find(r => r.f.Title === 'access'), v = acc && J(acc.f.Data);
          return !(v && v.admins && v.admins.length) || v.admins.some(a => String(a.upn).toLowerCase() === this.me().upn);
        } catch (e) { return false; }
      },
      async loadSettings() {
        const rows = await readAll('settings'), out = {};
        rows.forEach(r => { out[r.f.Title] = { value: J(r.f.Data), spId: r.id, etag: r.etag }; });
        return out;
      },
      async saveSetting(title, value, prev) {
        const fields = { Title: title, Kind: title.split('|')[0], Data: JSON.stringify(value) };
        if (prev && prev.spId) return { value, spId: prev.spId, etag: await updateItem('settings', prev.spId, fields, prev.etag) };
        const r = await createItem('settings', fields); return { value, spId: r.id, etag: r.etag };
      },
      async loadEval() {
        return (await readSeen('eval')).map(r => ({ spId: r.id, etag: r.etag, key: r.f.Title, periodId: r.f.Period, personKey: r.f.PersonKey, stage: +r.f.Stage, status: r.f.Status || 'empty', meta: J(r.f.Meta) || {}, entry: J(r.f.Data) || {} }));
      },
      async saveEntry(item, entry, status) {
        const etag = await updateItem('eval', item.spId, { Status: status, Data: JSON.stringify(entry) }, item.etag);
        return Object.assign({}, item, { entry, status, etag });
      },
      async loadAttendance() {
        return (await readSeen('attendance')).map(r => ({ spId: r.id, key: r.f.Title, periodId: r.f.Period, personKey: r.f.PersonKey, data: J(r.f.Data) || {} }));
      },
      /* 管理：評価の行を作る・中身（様式・人の情報）を直す。入力の中身（Data）には触らない */
      async upsertEvalRow(existing, row) {
        const fields = { Title: row.key, Period: row.periodId, PersonKey: row.personKey, Stage: row.stage, Meta: JSON.stringify(row.meta) };
        if (existing) { await updateItem('eval', existing.spId, fields); return existing.spId; }
        return (await createItem('eval', Object.assign({ Status: 'empty', Data: '{}' }, fields))).id;
      },
      async upsertAttendanceRow(existing, row) {
        const fields = { Title: row.key, Period: row.periodId, PersonKey: row.personKey, Data: JSON.stringify(row.data) };
        if (existing) { await updateItem('attendance', existing.spId, fields); return existing.spId; }
        return (await createItem('attendance', fields)).id;
      },
      setAccess,
      /* 給与データ（指定の人だけが読める）から、名簿と勤怠を読む */
      async bonusSeasons() {
        const s = await graph('/sites/' + PAYROLL_SITE), d = await graph('/sites/' + s.id + '/drive');
        const r = await graph('/drives/' + d.id + '/root:/給与データ/' + encodeURI('賞与') + ':/children', { allow404: true });
        return r ? r.value.filter(x => x.folder).map(x => x.name).sort().reverse() : [];
      },
      async payrollFile(rel) {
        const s = await graph('/sites/' + PAYROLL_SITE), d = await graph('/sites/' + s.id + '/drive');
        return graph('/drives/' + d.id + '/root:/給与データ/' + encodeURI(rel) + ':/content', { allow404: true });
      },
      /* 社内のアカウントと上司（Entra）。上司を読むには User.Read.All（付与済み）が要る。ゲスト・無効のアカウントは入れない */
      async directory(onProgress) {
        const S = { scopes: ['User.Read.All'] };
        let users = [], url = '/users?$select=id,displayName,userPrincipalName,department,jobTitle,userType,accountEnabled&$top=999';
        while (url) { const r = await graph(url, S); users = users.concat(r.value || []); url = r['@odata.nextLink'] || null; }
        users = users.filter(u => u.userType !== 'Guest' && u.accountEnabled !== false).map(u => ({ id: u.id, upn: String(u.userPrincipalName).toLowerCase(), name: u.displayName, dept: u.department || '', title: u.jobTitle || '' }));
        const manager = {};
        for (let i = 0; i < users.length; i++) {
          const m = await graph('/users/' + users[i].id + '/manager?$select=id', Object.assign({ allow404: true }, S));
          manager[users[i].id] = m ? m.id : null;
          onProgress && onProgress('M365 の上司を読んでいます ' + (i + 1) + '/' + users.length);
        }
        return { users, manager };
      },
      async searchUsers(q) {
        const s = String(q || '').replace(/'/g, "''");
        const r = await graph("/users?$filter=startswith(displayName,'" + s + "') or startswith(userPrincipalName,'" + s + "')&$select=id,displayName,userPrincipalName,jobTitle,department,userType,accountEnabled&$top=15");
        return (r.value || []).filter(u => u.userType !== 'Guest' && u.accountEnabled !== false).map(u => ({ id: u.id, upn: u.userPrincipalName.toLowerCase(), name: u.displayName, title: u.jobTitle || '', dept: u.department || '' }));
      }
    };
  }

  root.AppraisalStore = { LISTS, LiveStore, SITE_PATH };
})(typeof window !== 'undefined' ? window : globalThis);
