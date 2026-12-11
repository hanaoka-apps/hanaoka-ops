/* 人事考課：見本（appraisal.html?demo=1）。サインインなし・保存しない（ページを開き直すと元に戻る）。
   人・アカウント・点数・勤怠はすべて架空。行ごとの権限も、この中で本番と同じ考え方でまねる
   （だれとして見るかを切り替えると、見えるものが変わる）。 */
(function (root) {
  'use strict';
  const C = root.AppraisalCore, A = root.AppraisalAdmin;
  const D = '@demo.invalid';
  const ACCOUNTS = [
    { upn: 'soumu' + D, name: '見本 総務（設定する人）' },
    { upn: 'kaicho' + D, name: '見本 会長' }, { upn: 'shacho' + D, name: '見本 社長' }, { upn: 'senmu' + D, name: '見本 専務' },
    { upn: 'eigyo-bucho' + D, name: '見本 営業部長' }, { upn: 'eigyo-kacho' + D, name: '見本 営業課長' },
    { upn: 'kanri-honbucho' + D, name: '見本 管理本部長' }, { upn: 'soumu-kacho' + D, name: '見本 総務課長' },
    { upn: 'kojo-cho' + D, name: '見本 工場長' }, { upn: 'seizo-kacho' + D, name: '見本 製造課長' },
    { upn: 'ippan' + D, name: '見本 一般社員（評価者ではない）' }
  ];
  // 賞与の名簿（対象者.json）に似せた架空の名簿。給与の項目は入れない
  const ROSTER = [
    ['101', '見本 営業部長', '本社', '営業部', 'MGR4-1', '部長', '2005-04-01', 52], ['102', '見本 営業課長', '本社', '営業部', 'MGR3-1', '課長', '2010-04-01', 44],
    ['103', '見本 営業一郎', '本社', '営業部', 'MGR1-2', '', '2018-04-01', 31], ['104', '見本 営業花子', '本社', '営業部', 'MGR2-1', '主任', '2014-04-01', 36],
    ['105', '見本 新人太郎', '本社', '営業部', 'MGR1-1', '', '2026-01-13', 23],
    ['201', '見本 管理本部長', '本社', '総務部', 'MGR5-1', '本部長', '1998-04-01', 58], ['202', '見本 総務課長', '本社', '総務部', 'MGR3-2', '課長', '2008-04-01', 47],
    ['203', '見本 総務次郎', '本社', '総務部', 'MGR1-3', '', '2016-04-01', 33], ['204', '見本 専任三郎', '本社', '総務部', 'R4-1', '専任職', '2001-04-01', 55],
    ['301', '見本 工場長', '工場', '第一製造', 'MGR4-2', '工場長', '2000-04-01', 54], ['302', '見本 製造課長', '工場', '第一製造', 'MGR3-1', '課長', '2009-04-01', 45],
    ['303', '見本 製造四郎', '工場', '第一製造', 'MGR1-1', '', '2020-04-01', 27], ['304', '見本 製造五月', '工場', '第一製造', 'MGR2-1', '', '2013-04-01', 38],
    ['305', '見本 製造六郎', '工場', '第一製造', 'MGR1-2', '', '2017-04-01', 32], ['306', '見本 顧問七郎', '工場', '第一製造', 'R5', '顧問', '1990-04-01', 66]
  ];
  const ACC_OF = { '101': 'eigyo-bucho', '102': 'eigyo-kacho', '201': 'kanri-honbucho', '202': 'soumu-kacho', '301': 'kojo-cho', '302': 'seizo-kacho' };
  const TEMPLATES = [
    { id: 'eigyo', name: '営業（見本）', vision: '見本の部門ビジョン：お客様の困りごとを先回りして解決する営業部になる。',
      items: [['i1', '売上目標の達成', 30], ['i2', '新規開拓', 20], ['i3', '顧客対応', 20], ['i4', '報告・連絡・相談', 15], ['i5', '協調性', 15]] },
    { id: 'kanri', name: '総務・企画（見本）', vision: '見本の部門ビジョン：社内の仕組みを整え、現場が仕事に集中できる会社にする。',
      items: [['i1', '仕事の正確さ', 25], ['i2', '仕事の速さ', 20], ['i3', '改善提案', 20], ['i4', '規律', 15], ['i5', '協調性', 20]] },
    { id: 'kojo', name: '工場・製造（見本）', vision: '見本の部門ビジョン：不良ゼロと安全第一で、約束した納期を守る工場になる。',
      items: [['i1', '仕事の質', 35], ['i2', '仕事の量', 35], ['i3', '規律', 10], ['i4', '積極性', 10], ['i5', '協調性', 10]] }
  ].map(t => ({ id: t.id, name: t.name, vision: t.vision, items: t.items.map(([id, label, max]) => ({ id, label, max })) }));
  const RULES = [
    { id: 'r1', site: '本社', dept: '営業部', grades: '*', templateId: 'eigyo' },
    { id: 'r2', site: '本社', dept: '総務部', grades: '*', templateId: 'kanri' },
    { id: 'r3', site: '工場', dept: '第一製造', grades: '*', templateId: 'kojo' }
  ];
  const ROUTES = {   // 一次 → 二次 → 三次（拠点-社員番号）
    '本社-103': ['本社-102', '本社-101'], '本社-104': ['本社-102', '本社-101'], '本社-105': ['本社-102', '本社-101'], '本社-102': ['本社-101', '本社-201'],
    '本社-203': ['本社-202', '本社-201'], '本社-204': ['本社-201'], '本社-202': ['本社-201'],
    '工場-303': ['工場-302', '工場-301', '本社-201'], '工場-304': ['工場-302', '工場-301', '本社-201'], '工場-305': ['工場-302', '工場-301', '本社-201'], '工場-302': ['工場-301', '本社-201']
  };

  function payroll(rel) {
    if (rel.startsWith('賞与/')) return { 対象者: ROSTER.map(r => ({ 社員番号: r[0], 氏名: r[1], 拠点: r[2], 部署: r[3], 等級: r[4], 役職: r[5], 入社日: r[6], 年齢: String(r[7]), 支給率: r[0] === '105' ? 0.27 : 1, 支給率の理由: r[0] === '105' ? '試用期間明け（見本）' : '' })), 対象外: [] };
    if (rel.startsWith('賞与_確定/')) {   // 見本の確定版：社長が FIX したランクとコメント（架空）
      const rank = { '103': 'A', '104': 'B', '303': 'B', '304': 'C' }, cm = { '103': '見本：後輩の面倒をよく見てくれた。次は段取りを任せたい。', '304': '見本：安全面の声かけを続けてほしい。' };
      return { 版: 1, 回: rel.slice(6, -5), 対象者: { 対象者: ROSTER.map(r => ({ 社員番号: r[0], 氏名: r[1], 拠点: r[2], 部門評価: 'B' })) },
        決定: { ランク: rank, OK: {}, 社長コメント: cm, FIX: { 誰: 'shacho' + D, 日時: '2026-06-30T09:00:00Z' } } };
    }
    const m = /payroll_detail\/(\d{4}-\d{2})_(.+)\.json$/.exec(rel); if (!m) return null;
    const ym = m[1], site = m[2];
    return ROSTER.filter(r => r[2] === site && !(r[0] === '105' && ym < '2026-01')).map((r, n) => {
      const leave = r[0] === '305' && ym >= '2026-02' && ym <= '2026-04';   // 見本：育休の候補
      const work = leave ? 0 : 19 + (n % 3);
      return { 従業員コード: r[0].padStart(4, '0'), 氏名: r[1], 所属: r[3], 内訳: {
        勤怠_出勤日数: work, 勤怠_欠勤日数: leave ? 0 : (n % 4 === 0 ? 1 : 0), 勤怠_有給日数: leave ? 0 : n % 2, 勤怠_有給残日数: 10 - (n % 5), 勤怠_休日出勤日数: n % 3 === 0 ? 1 : 0,
        勤怠_代休日数: 0, 勤怠_特別休暇日数: leave ? 20 : 0, 勤怠_就労時間: work * 8, 勤怠_普通残業: leave ? 0 : 6 + n, 勤怠_深夜残業: 0, 勤怠_法定内残業時間: 0,
        勤怠_休日勤務時間: n % 3 === 0 ? 8 : 0, 勤怠_遅早回数: n % 5 === 0 ? 1 : 0, 勤怠_遅早時間: n % 5 === 0 ? 0.5 : 0, 勤怠_有給換算時間: 0,
        勤怠_本給: 123456, 基本給: 123456 } };   // 金額の列はわざと入れてある（写さないことを確かめるため）
    });
  }

  function DemoStore() {
    const lists = { settings: [], eval: [], attendance: [] };
    const perms = {};      // 'list|spId' → {upn: level}。リストそのものは 'list|'
    let seq = 1, me = ACCOUNTS[0];
    const copy = x => JSON.parse(JSON.stringify(x));
    const level = (list, id) => { const p = perms[list + '|' + (id || '')]; return p ? p[me.upn] : undefined; };
    const visible = (list, row) => !!level(list, row.spId);
    const deny = () => { const e = new Error('この操作をする権限がありません。'); e.status = 403; return e; };
    function upsert(list, existing, row) {
      if (existing) { const r = lists[list].find(x => x.spId === existing.spId); Object.assign(r, copy(row)); r.etag = 'v' + (++seq); return r.spId; }
      const r = Object.assign({ spId: String(seq++), etag: 'v' + seq }, copy(row)); lists[list].push(r);
      perms[list + '|' + r.spId] = Object.assign({}, perms[list + '|'] || {});      // 新しい行はリストの権限を引き継ぐ
      return r.spId;
    }
    const store = {
      demo: true, accounts: ACCOUNTS,
      setUser(upn) { me = ACCOUNTS.find(a => a.upn === upn) || ACCOUNTS[0]; },
      async init() { return me; }, async signIn() { return me; },
      me() { return { upn: me.upn, name: me.name }; },
      async missingLists() { return []; }, async createLists() { return []; },
      async isAdmin() { return level('settings', null) === 'full'; },
      async loadSettings() {
        if (level('settings', null) !== 'full') throw deny();
        const out = {}; lists.settings.forEach(r => { out[r.title] = { value: copy(r.value), spId: r.spId, etag: r.etag }; }); return out;
      },
      async saveSetting(title, value, prev) {
        if (level('settings', null) !== 'full') throw deny();
        let r = lists.settings.find(x => x.title === title);
        if (r && prev && prev.etag && r.etag !== prev.etag) { const e = new Error('ほかの人（または別の画面）が先に保存しました。読み直してから、もう一度入れてください。'); e.status = 412; throw e; }
        if (!r) { r = { spId: String(seq++), title }; lists.settings.push(r); }
        r.value = copy(value); r.etag = 'v' + (++seq);
        return { value: copy(value), spId: r.spId, etag: r.etag };
      },
      async loadEval() { return copy(lists.eval.filter(r => visible('eval', r))); },
      async saveEntry(item, entry, status) {
        const r = lists.eval.find(x => x.spId === item.spId);
        if (!r || !['edit', 'full'].includes(level('eval', r.spId))) throw deny();
        if (r.etag !== item.etag) { const e = new Error('ほかの人（または別の画面）が先に保存しました。読み直してから、もう一度入れてください。'); e.status = 412; throw e; }
        r.entry = copy(entry); r.status = status; r.etag = 'v' + (++seq);
        return copy(r);
      },
      async loadAttendance() { return copy(lists.attendance.filter(r => visible('attendance', r))); },
      async upsertEvalRow(existing, row) { return upsert('eval', existing, Object.assign(existing ? {} : { status: 'empty', entry: {} }, row)); },
      async upsertAttendanceRow(existing, row) { return upsert('attendance', existing, row); },
      async directory() {
        // 見本の上司：一次の評価者 → 二次 … を上司としてつなぐ（実際の M365 とは関係ない）
        const users = ACCOUNTS.map(a => ({ id: a.upn, upn: a.upn, name: a.name })).concat(ROSTER.filter(r => !ACC_OF[r[0]]).map(r => ({ id: 'u' + r[0], upn: 'u' + r[0] + D, name: r[1] })));
        const manager = { [ACC_OF['102'] + D]: ACC_OF['101'] + D, [ACC_OF['101'] + D]: 'shacho' + D, [ACC_OF['202'] + D]: ACC_OF['201'] + D, [ACC_OF['201'] + D]: 'shacho' + D,
          [ACC_OF['302'] + D]: ACC_OF['301'] + D, [ACC_OF['301'] + D]: ACC_OF['201'] + D };
        return { users, manager };
      },
      async siteAdmins() { return [{ upn: ACCOUNTS[0].upn, name: ACCOUNTS[0].name, via: '見本のサイトの所有者' }]; },
      async effective(list, spId, upn) { const l = (perms[list + '|' + (spId || '')] || {})[upn.toLowerCase()]; return { view: !!l, edit: l === 'edit' || l === 'full' }; },
      async setAccess(list, spId, desired) { perms[list + '|' + (spId || '')] = Object.assign({}, desired); return { ok: true, missing: [], unexpected: [] }; },
      async bonusSeasons() { return ['2026夏季（見本）']; },
      async payrollFile(rel) { return copy(payroll(rel)); },
      async searchUsers(q) { const s = String(q || ''); return ACCOUNTS.filter(a => a.name.includes(s) || a.upn.includes(s)).map(a => Object.assign({ id: a.upn, title: '', dept: '' }, a)); }
    };
    return store;
  }

  /* 見本の初期状態：設定する人が「名簿→勤怠→確認→依頼」まで済ませ、何人かが入力を始めたところ。
     最後に、名簿に1人増えた（まだ確認していない）状態にしておく。 */
  async function seed(store) {
    const admin = ACCOUNTS[0];
    store.setUser(admin.upn);
    const access = { admins: [admin], viewers: ACCOUNTS.slice(0, 4).map(a => ({ upn: a.upn, name: a.name })), president: { upn: 'shacho' + D, name: '見本 社長' } };
    await store.setAccess('settings', null, { [admin.upn]: 'full' });
    await A.setupListAccess(store, access);
    access.listAccess = { ok: true, print: A.accessPrint(access), at: '2026-05-20T08:00:00Z' };
    const settings = {};
    settings.access = await store.saveSetting('access', access, null);
    const periodId = '2026-summer';
    const state = A.stateFrom(settings, periodId);
    state.templates = TEMPLATES; state.rules = RULES;
    state.people = A.peopleFromBonus(await store.payrollFile('賞与/x/対象者.json'), []).people.filter(p => p.code !== '999');
    state.people.forEach(p => { if (ACC_OF[p.code]) p.account = { upn: ACC_OF[p.code] + D, name: p.name }; });
    state.routes = ROUTES;
    state.meta.deadline = '2026-06-05';
    await A.copyAttendance(store, state);
    state.people.forEach(p => {
      const sug = (p.flags || []).map(f => f.suggest).find(Boolean);
      const base = { flagCodes: (p.flags || []).map(f => f.code), by: admin.name, at: '2026-05-20T09:00:00Z' };
      if (p.code === '305') p.decision = Object.assign(base, { status: '一部期間', from: '2025-11-16', to: '2026-01-15', ratio: 0.33, reason: '見本：育児休業（2月〜4月）' });
      else if (p.code === '101' || p.code === '201' || p.code === '301') p.decision = Object.assign(base, { status: '対象外', reason: '見本：役員待遇のため考課なし' });
      else if (sug) p.decision = Object.assign(base, sug);
      else p.decision = Object.assign(base, { status: '対象', reason: '' });
    });
    A.refreshFlags(state, await A.attendanceIndex(store, periodId), true);
    await A.activate(store, state, {});
    // 入力の見本：一次をいくつか提出、一部を下書き
    const rows = (await store.loadEval());
    const fill = async (pk, stage, who, picks, submit) => {
      const r = rows.find(x => x.personKey === pk && x.stage === stage); if (!r) return;
      store.setUser(who + D);
      const t = r.meta.template, choices = {}, itemComments = {};
      t.items.forEach((it, n) => { choices[it.id] = picks[n % picks.length]; itemComments[it.id] = '見本のコメント：' + it.label + 'について、半期の行動と成果を書きます。'; });
      const cur = (await store.loadEval()).find(x => x.spId === r.spId);
      await store.saveEntry(cur, { choices, itemComments, goodPoints: '見本：期限を守り、周りへの声かけが増えた。', improvementPoints: '見本：記録の残し方を工夫してほしい。', note: '', updatedBy: who, updatedAt: '2026-05-25T10:00:00Z' }, submit ? 'submitted' : 'draft');
    };
    await fill('本社-103', 1, 'eigyo-kacho', [1, 2, 1], true);
    await fill('本社-104', 1, 'eigyo-kacho', [0, 1, 1], true);
    await fill('本社-103', 2, 'eigyo-bucho', [1, 1, 2], false);
    await fill('工場-303', 1, 'seizo-kacho', [2, 1, 2], true);
    await fill('工場-304', 1, 'seizo-kacho', [1, 1, 0], false);
    store.setUser(admin.upn);
    // 名簿に1人増えた（まだ確認していない）
    state.people.push({ code: '107', name: '見本 中途八郎', site: '本社', dept: '営業部', grade: 'MGR1-2', title: '', joinDate: '2025-10-01', age: 29, bonusRatio: 1, bonusRatioReason: '' });
    A.refreshFlags(state, await A.attendanceIndex(store, periodId), true);
    await A.saveState(store, settings, state, ['period', 'templates', 'rules', 'people', 'routes', 'sync']);
    return store;
  }

  root.AppraisalDemo = { DemoStore, seed, ACCOUNTS };
})(typeof window !== 'undefined' ? window : globalThis);
