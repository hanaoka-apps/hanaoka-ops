/* 人事考課：設定する人（管理）の作業の流れ。本番・見本のどちらの保存先でも同じ手順で動く。
   ① 名簿を読む（賞与の名簿から、給与を除いた項目だけ）
   ② 勤怠を写す＋事前準備のチェック（試用期間明け・出勤0日の月・照合できない月など）
   ③ 1人ずつ確認（対象／対象外／一部期間／退職）
   ④ 評価を依頼する＝評価の行を作り、行ごとの権限を付けて、読み直して照合する
   ★ここにも実データは入れない。 */
(function (root) {
  'use strict';
  const C = root.AppraisalCore;

  /* 設定のリストの行（Title）→ 対象期の状態 */
  function stateFrom(settings, periodId) {
    const v = k => settings[k + '|' + periodId] && settings[k + '|' + periodId].value;
    const per = C.period(periodId);
    return {
      periodId, per,
      access: (settings.access && settings.access.value) || { admins: [], viewers: [] },
      meta: Object.assign({ id: periodId, label: per && per.label, start: per && per.start, end: per && per.end }, v('period') || {}),
      templates: v('templates') || [], rules: v('rules') || [], people: v('people') || [], routes: v('routes') || {}, heads: v('heads') || {}, skips: v('skips') || {}, skipLog: v('skipLog') || [], overrides: v('overrides') || {}, sync: v('sync') || {}
    };
  }
  const periodsIn = settings => Object.keys(settings).filter(k => k.startsWith('period|')).map(k => k.slice(7)).sort().reverse();

  /* ① 賞与の名簿（対象者.json）から、考課に要る項目だけを取り出す。給与（基準内など）は持ってこない */
  function peopleFromBonus(json, existing) {
    const list = (json && json.対象者) || [];
    const old = C.indexPeople(existing || []);
    const out = list.map(x => {
      const p = { code: String(x.社員番号 || '').trim(), name: String(x.氏名 || '').trim(), site: String(x.拠点 || '').trim(), dept: String(x.部署 || '').trim(),
        grade: String(x.等級 || '').trim(), title: String(x.役職 || ''), joinDate: /^\d{4}-\d{2}-\d{2}$/.test(x.入社日 || '') ? x.入社日 : '',
        age: Number.isFinite(+x.年齢) && String(x.年齢).trim() !== '' ? +x.年齢 : null,
        bonusRatio: typeof x.支給率 === 'number' ? x.支給率 : null, bonusRatioReason: String(x.支給率の理由 || '') };
      const prev = old[C.personKey(p)];
      if (prev) ['account', 'decision', 'templateOverride', 'reviewerException'].forEach(k => { if (prev[k]) p[k] = prev[k]; });
      return p;
    }).filter(p => p.code && p.name);
    // 評価者として残しておきたい人（名簿から消えた人）も、すでに設定があれば残す
    (existing || []).forEach(p => { if (!out.some(x => C.personKey(x) === C.personKey(p)) && (p.account || p.manual)) out.push(Object.assign({}, p, { missing: true })); });
    const keys = out.map(C.personKey), dup = keys.filter((k, i) => keys.indexOf(k) !== i);
    return { people: out, duplicates: [...new Set(dup)], excludedInBonus: ((json && json.対象外) || []).length };
  }

  /* 新しい対象期を作るとき、前の回から引き継ぐもの。
     様式・割当・評価経路・この人だけの経路・部署の上長・飛ばす人は、そのまま写す（変わったところは事前準備で直す）。
     人は、名簿を読むときの「前の設定」として使う（アカウント・個別の様式・評価者の例外・評価者だけの人）。
     確認の結果（対象／一部期間など）・チェック・照合の記録・締めは、回ごとのものなので写さない */
  function carryOver(prev) {
    const cp = x => JSON.parse(JSON.stringify(x || {}));
    const keep = ['code', 'name', 'site', 'dept', 'grade', 'title', 'joinDate', 'age', 'account', 'templateOverride', 'reviewerException', 'reviewerOnly', 'manual'];
    return {
      templates: cp(prev.templates || []), rules: cp(prev.rules || []), routes: cp(prev.routes), overrides: cp(prev.overrides), heads: cp(prev.heads), skips: cp(prev.skips),
      // 評価者だけの人（役員など）の「評価者のみ（考課はされない）」は回ごとに変わらないので、確認の結果も残す
      people: (prev.people || []).filter(p => !(p.decision && p.decision.status === '退職')).map(p => { const o = {}; keep.concat(p.reviewerOnly ? ['decision'] : []).forEach(k => { if (p[k] !== undefined) o[k] = cp({ v: p[k] }).v; }); return o; })
    };
  }

  /* チェックを付け直す（様式・経路は設定が変わるたびに変わる） */
  function refreshFlags(state, attByKey, attendanceCopied) {
    const byKey = C.indexPeople(state.people);
    state.people.forEach(p => {
      if (p.reviewerOnly) { p.flags = []; return; }     // 評価者だけの人（役員など）は考課されないので、チェックしない
      const k = C.personKey(p), att = attByKey ? attByKey[k] : null;
      const target = !p.decision || C.isTarget(p);
      const ctx = { attendanceCopied };
      if (target) {
        ctx.formIssue = C.resolveForm(p, state.rules, state.templates, p.templateOverride).issue;
        ctx.routeIssues = C.routeIssues(p, state.routes[k], byKey);
      }
      p.flags = C.prepFlags(p, state.per, att === undefined ? null : att, ctx);
    });
  }

  /* ② 給与データの月別明細から勤怠の列だけを写す（考課_勤怠 のリストへ） */
  async function copyAttendance(store, state, onProgress) {
    const byMonth = {}, sites = [...new Set(state.people.map(p => p.site).filter(Boolean))];
    let n = 0;
    for (const ym of state.per.months) {
      byMonth[ym] = null;
      for (const site of sites) {
        const rows = await store.payrollFile('history/payroll_detail/' + ym + '_' + site + '.json');
        if (rows) byMonth[ym] = (byMonth[ym] || []).concat(rows.map(r => Object.assign({}, r, { _site: site })));
      }
      onProgress && onProgress('明細を読んでいます ' + (++n) + '/' + state.per.months.length);
    }
    const existing = {}; (await store.loadAttendance()).forEach(a => { existing[a.key] = a; });
    const attByKey = {};
    let i = 0;
    for (const p of state.people) {
      const k = C.personKey(p), att = C.extractAttendance(p, state.per.months, byMonth);
      attByKey[k] = att;
      const key = C.attKey(state.periodId, k);
      // 写すのは勤怠の数字だけ（氏名・社員番号・拠点は照合用。金額の列は extractAttendance が持ってこない）
      const data = { person: { key: k, code: p.code, name: p.name, site: p.site, dept: p.dept, grade: p.grade }, months: att.months, totals: att.totals,
        complete: att.complete, source: '給与データ（月別の明細）の勤怠の列', copiedAt: new Date().toISOString() };
      const id = await store.upsertAttendanceRow(existing[key], { key, periodId: state.periodId, personKey: k, data });
      if (!existing[key]) existing[key] = { spId: id, key };
      onProgress && onProgress('勤怠を写しています ' + (++i) + '/' + state.people.length);
    }
    refreshFlags(state, attByKey, true);
    state.meta.attendanceCopiedAt = new Date().toISOString();
    return { attByKey, missingMonths: state.per.months.filter(ym => !byMonth[ym]) };
  }
  async function attendanceIndex(store, periodId) {
    const out = {};
    (await store.loadAttendance()).filter(a => a.periodId === periodId).forEach(a => { out[a.personKey] = { months: a.data.months || [], totals: a.data.totals || {}, complete: a.data.complete }; });
    return out;
  }

  /* ④ 評価を依頼する／設定を変えたあとに権限を合わせ直す。
     - 評価の行（1人×段）と勤怠の行を作り（すでにあれば中身の情報だけ直す）、
     - 行ごとに「あるべき権限」を付けて、SharePoint から読み直して照合する。
     - 照合が合わなかった行は、管理の人だけが見られる状態に戻し、結果に残す（成功とは言わない）。 */
  async function activate(store, state, opts) {
    opts = opts || {};
    const say = opts.onProgress || (() => {});
    const issues = C.setupIssues(state);
    if (!listAccessReady(state.access)) issues.unshift('設定の「リストの権限を整える」が済んでいません（今の名簿で整えて照合してから依頼してください）');
    if (issues.length) { const e = new Error('依頼の前に直すところがあります'); e.issues = issues; throw e; }
    const plan = C.planAccess(state), byKey = C.indexPeople(state.people);
    const admins = {}; state.access.admins.forEach(a => { admins[a.upn.toLowerCase()] = 'full'; });
    const base = Object.assign({}, admins); state.access.viewers.forEach(v => { if (!base[v.upn.toLowerCase()]) base[v.upn.toLowerCase()] = 'read'; });
    const evalRows = (await store.loadEval()).filter(r => r.periodId === state.periodId);
    const attRows = (await store.loadAttendance()).filter(r => r.periodId === state.periodId);
    const evalByKey = {}; evalRows.forEach(r => { evalByKey[r.key] = r; });

    // 入力が始まっている段の評価者・様式は変えない（変えると、書いた人と見る人がずれる）
    const blockers = [];
    state.people.filter(C.isTarget).forEach(p => {
      const pk = C.personKey(p), route = (state.routes[pk] || []).filter(Boolean);
      const t = state.templates.find(x => x.id === C.resolveForm(p, state.rules, state.templates, p.templateOverride).templateId);
      route.forEach((rk, n) => {
        const ex = evalByKey[C.evalKey(state.periodId, pk, n + 1)];
        if (!ex || ex.status === 'empty' || ex.status === 'removed') return;
        const who = byKey[rk] && byKey[rk].account && byKey[rk].account.upn;
        if (ex.meta.reviewer && ex.meta.reviewer.upn !== who) blockers.push(p.name + '：' + C.STAGES[n] + 'は入力が始まっているので、評価者を変えられません');
        if (ex.meta.template && C.fingerprint(ex.meta.template.items) !== C.fingerprint(C.normalizeTemplate(t).items)) blockers.push(p.name + '：入力が始まっているので、様式（項目・配点）を変えられません');
      });
    });
    if (blockers.length) { const e = new Error('入力が始まっている評価に関わる変更があります'); e.issues = blockers; throw e; }

    // 評価の行を作る・直す
    const jobs = [];
    let made = 0;
    const people = state.people.filter(C.isTarget);
    for (const p of people) {
      const pk = C.personKey(p), route = (state.routes[pk] || []).filter(Boolean);
      const t = C.normalizeTemplate(state.templates.find(x => x.id === C.resolveForm(p, state.rules, state.templates, p.templateOverride).templateId));
      const routeInfo = route.map((rk, n) => ({ stage: n + 1, name: byKey[rk].name, grade: byKey[rk].grade }));
      for (let n = 0; n < route.length; n++) {
        const key = C.evalKey(state.periodId, pk, n + 1), rv = byKey[route[n]];
        const meta = { person: { key: pk, code: p.code, name: p.name, site: p.site, dept: p.dept, grade: p.grade, title: p.title, age: p.age, note: C.specialNote(p) },
          period: { id: state.periodId, label: state.meta.label, start: state.meta.start, end: state.meta.end, deadline: state.meta.deadline || '', locked: !!state.meta.locked },
          stage: n + 1, reviewer: { name: rv.name, upn: rv.account.upn.toLowerCase() }, route: routeInfo, template: t, vision: t.vision || '' };
        const ex = evalByKey[key];
        if (!ex || C.fingerprint(ex.meta) !== C.fingerprint(meta)) {
          const id = await store.upsertEvalRow(ex, { key, periodId: state.periodId, personKey: pk, stage: n + 1, meta });
          evalByKey[key] = Object.assign({}, ex || { status: 'empty' }, { spId: id, key, meta });
          made++;
          say('評価の行を用意しています ' + made);
        }
        jobs.push({ list: 'eval', key, spId: evalByKey[key].spId, desired: plan.eval[key] });
      }
    }
    // 社長の最終評価の行（段 0）：その人の勤怠の行と同じ人が見られるようにする（経路が変わったら付け直す）
    evalRows.filter(x => x.stage === C.FINAL_STAGE).forEach(r => jobs.push({ list: 'eval', key: r.key, spId: r.spId, desired: plan.attendance[C.attKey(state.periodId, r.personKey)] || base }));
    // 経路から外れた段・対象から外れた人の行：消さずに、管理と指定の人だけが見られる状態にする
    for (const r of evalRows.filter(x => x.stage !== C.FINAL_STAGE && !plan.eval[x.key])) {
      if (!r.meta.removed) await store.upsertEvalRow(r, { key: r.key, periodId: r.periodId, personKey: r.personKey, stage: r.stage, meta: Object.assign({}, r.meta, { removed: true }) });
      jobs.push({ list: 'eval', key: r.key, spId: r.spId, desired: base });
    }
    attRows.forEach(r => jobs.push({ list: 'attendance', key: r.key, spId: r.spId, desired: plan.attendance[r.key] || base }));

    // 権限を付けて照合（前回と同じ権限の行は、全部確かめ直すとき以外は飛ばす）
    const sync = Object.assign({}, opts.full ? {} : state.sync), failures = [];
    let done = 0, skipped = 0;
    for (const j of jobs) {
      const fp = C.fingerprint(j.desired);
      if (sync[j.key + '@' + j.list] === fp) { skipped++; continue; }
      try {
        const v = await store.setAccess(j.list, j.spId, j.desired);
        if (!v.ok) throw new Error('照合が合いません（足りない：' + (v.missing.join('、') || 'なし') + '／余分：' + (v.unexpected.join('、') || 'なし') + '）');
        sync[j.key + '@' + j.list] = fp;
      } catch (e) {
        delete sync[j.key + '@' + j.list];
        let fallback = '';
        try { const v2 = await store.setAccess(j.list, j.spId, admins); fallback = v2.ok ? '管理の人だけが見られる状態に戻しました' : '管理だけに戻すことも確認できませんでした'; }
        catch (e2) { fallback = '管理だけに戻すこともできませんでした（' + e2.message + '）'; }
        failures.push({ key: j.key, list: j.list, message: e.message, fallback });
      }
      say('権限を付けて照合しています ' + (++done) + '/' + (jobs.length - skipped));
    }
    state.sync = sync;
    const now = new Date().toISOString();
    state.meta.lastSync = { at: now, ok: !failures.length, rows: jobs.length, checked: done, skipped, failures };
    if (!failures.length && !state.meta.requestedAt) state.meta.requestedAt = now;
    return state.meta.lastSync;
  }

  /* 実際の権限を、人ごとに確かめる（SharePoint の実効の権限を読む。グループ経由・サイト管理者なども含めた結果）。
     各行で「あるべき」と比べ、合わないものを返す。見られるはずのない行が見られる＝いちばん大事な不合格。 */
  async function checkEffective(store, state, users, opts) {
    opts = opts || {};
    const say = opts.onProgress || (() => {});
    const plan = C.planAccess(state), out = [];
    const admins = {}; state.access.admins.forEach(a => { admins[a.upn.toLowerCase()] = 'full'; });
    const base = Object.assign({}, admins); state.access.viewers.forEach(v => { if (!base[v.upn.toLowerCase()]) base[v.upn.toLowerCase()] = 'read'; });
    const rows = (await store.loadEval()).filter(r => r.periodId === state.periodId).map(r => r.stage === C.FINAL_STAGE
        ? { list: 'eval', key: r.key, spId: r.spId, want: plan.attendance[C.attKey(state.periodId, r.personKey)] || base, label: (r.meta.person ? r.meta.person.name : r.personKey) + '・社長（最終）' }
        : { list: 'eval', key: r.key, spId: r.spId, want: plan.eval[r.key] || base, label: (r.meta.person ? r.meta.person.name : r.personKey) + '・' + (C.STAGES[r.stage - 1] || r.stage) })
      .concat((await store.loadAttendance()).filter(r => r.periodId === state.periodId).map(r => ({ list: 'attendance', key: r.key, spId: r.spId, want: plan.attendance[r.key] || base, label: (r.data.person ? r.data.person.name : r.personKey) + '・勤怠' })));
    const lists = [['settings', admins], ['eval', null], ['attendance', null]];
    // サイトの管理者は、行の権限に関係なく全部見て書ける。名簿（設定する人・全件を見る人）の人なら、そう印を付けて合否から外す
    const onRoster = new Set(Object.keys(base));
    let siteAdmins = new Set();
    try { siteAdmins = new Set((await store.siteAdmins()).map(a => a.upn).filter(Boolean)); } catch (e) {}
    let n = 0;
    for (const u of users) {
      const upn = u.upn.toLowerCase(), res = { upn, name: u.name, view: 0, edit: 0, bad: [] };
      if (siteAdmins.has(upn) && onRoster.has(upn)) {
        res.siteAdmin = true; res.view = res.edit = rows.length;
        res.note = 'サイトの管理者（名簿の人なので、すべて見て書けることを許している）';
        n += rows.length; say('実際の権限を確かめています ' + n + '/' + users.length * rows.length); out.push(res); continue;
      }
      if (siteAdmins.has(upn)) res.bad.push('サイトの管理者なので、すべて見て書ける（名簿にいない）');
      for (const [k, want] of lists) {
        if (!want) continue;
        const e = await store.effective(k, null, upn), lv = want[upn];
        if (e.view && !lv) res.bad.push('リスト「' + k + '」が見られる（見られないはず）');
      }
      for (const r of rows) {
        const e = await store.effective(r.list, r.spId, upn), lv = r.want[upn];
        if (e.view) res.view++; if (e.edit) res.edit++;
        if (e.view && !lv) res.bad.push(r.label + '：見られる（見られないはず）');
        else if (!e.view && lv) res.bad.push(r.label + '：見られない（見られるはず）');
        else if (e.edit && lv === 'read') res.bad.push(r.label + '：書ける（見るだけのはず）');
        else if (!e.edit && (lv === 'edit' || lv === 'full')) res.bad.push(r.label + '：書けない（書けるはず）');
        say('実際の権限を確かめています ' + (++n) + '/' + users.length * rows.length);
      }
      out.push(res);
    }
    return { at: new Date().toISOString(), rows: rows.length, users: out, ok: out.every(u => !u.bad.length) };
  }

  /* 社長の最終評価を入れる（C.finalImportPlan の plan）。
     1人ずつ：行を作る（すでにあれば人の情報を直す）→ 中身を書く → その人の勤怠の行と同じ権限を付けて照合する。
     照合が合わない行は、管理の人だけが見られる状態に戻して、結果に残す。 */
  async function importFinal(store, state, plan, opts) {
    opts = opts || {};
    const say = opts.onProgress || (() => {});
    const access = C.planAccess(state), admins = {};
    state.access.admins.forEach(a => { admins[a.upn.toLowerCase()] = 'full'; });
    const base = Object.assign({}, admins); state.access.viewers.forEach(v => { if (!base[v.upn.toLowerCase()]) base[v.upn.toLowerCase()] = 'read'; });
    const failures = []; let done = 0;
    for (const x of plan) {
      const key = C.evalKey(state.periodId, x.pk, C.FINAL_STAGE), name = x.person ? x.person.name : x.pk;
      try {
        const meta = { person: x.person, period: x.period, stage: C.FINAL_STAGE, final: true };
        const spId = await store.upsertEvalRow(x.existing, { key, periodId: state.periodId, personKey: x.pk, stage: C.FINAL_STAGE, meta });
        const cur = (await store.loadEval()).find(r => r.spId === spId) || { spId };
        await store.saveEntry(cur, x.entry, 'final');
        const v = await store.setAccess('eval', spId, access.attendance[C.attKey(state.periodId, x.pk)] || base);
        if (!v.ok) {
          let fb = ''; try { fb = (await store.setAccess('eval', spId, admins)).ok ? '管理の人だけが見られる状態に戻しました' : '管理だけに戻すことも確認できませんでした'; } catch (e2) { fb = '管理だけに戻すこともできませんでした'; }
          failures.push(name + '：権限の照合が合いません／' + fb);
        }
      } catch (e) { failures.push(name + '：' + e.message); }
      say('社長の最終評価を入れています ' + (++done) + ' / ' + plan.length);
    }
    return { done, failures };
  }

  /* リストそのものの権限：設定は管理だけ、評価・勤怠は管理＋指定の人（行ごとの権限は activate で付ける） */
  async function setupListAccess(store, access) {
    const admins = {}, withViewers = {};
    access.admins.forEach(a => { admins[a.upn.toLowerCase()] = 'full'; withViewers[a.upn.toLowerCase()] = 'full'; });
    access.viewers.forEach(v => { if (!withViewers[v.upn.toLowerCase()]) withViewers[v.upn.toLowerCase()] = 'read'; });
    const res = {};
    res.settings = await store.setAccess('settings', null, admins);
    res.eval = await store.setAccess('eval', null, withViewers);
    res.attendance = await store.setAccess('attendance', null, withViewers);
    // サイトの管理者は、リストの権限を切っても全部見られる。設定する人・全件を見る人のほかにいたら、合格にしない
    const allowed = new Set(Object.keys(withViewers));
    const sa = await store.siteAdmins();
    res.siteAdmins = { ok: sa.every(a => a.upn && allowed.has(a.upn)), outside: sa.filter(a => !a.upn || !allowed.has(a.upn)), all: sa };
    return res;
  }
  /* リストの権限を、今の名簿（設定する人・全件を見る人）で整えて照合したか。
     作った直後のリストはサイトの権限を引き継いでいて、サイトのメンバー全員が読めてしまうので、
     これが済むまで名簿・勤怠・依頼の作業を止める。 */
  const accessPrint = access => C.fingerprint({ a: access.admins.map(x => x.upn.toLowerCase()).sort(), v: access.viewers.map(x => x.upn.toLowerCase()).sort() });
  const listAccessReady = access => !!(access && access.listAccess && access.listAccess.ok && access.listAccess.print === accessPrint(access));

  /* 設定の保存（変わった部分だけ） */
  async function saveState(store, settings, state, parts) {
    const map = { period: state.meta, templates: state.templates, rules: state.rules, people: state.people, routes: state.routes, heads: state.heads, skips: state.skips, skipLog: state.skipLog, overrides: state.overrides, sync: state.sync };
    for (const part of parts) {
      const title = part + '|' + state.periodId;
      settings[title] = await store.saveSetting(title, map[part], settings[title]);
    }
  }

  root.AppraisalAdmin = { stateFrom, periodsIn, peopleFromBonus, carryOver, refreshFlags, copyAttendance, attendanceIndex, activate, checkEffective, importFinal, setupListAccess, accessPrint, listAccessReady, saveState };
})(typeof window !== 'undefined' ? window : globalThis);
