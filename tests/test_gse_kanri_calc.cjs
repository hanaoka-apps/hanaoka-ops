// マスタ・営業の数式を HTML で計算する部品（gse_kanri_calc.js）の確認（架空の小さな表）
//   node tests/test_gse_kanri_calc.cjs
const assert = require('node:assert/strict');
const path = require('node:path');
const C = require(path.join(__dirname, '../gse_kanri_calc.js'));

const book = { sheets: {
  '人員': { cells: {
    A2: { v: '見本 太郎' }, B2: { v: 'A班' }, E2: { v: '社員' },
    A3: { v: '見本 花子' }, B3: { v: 'A班' }, E3: { v: '派遣' },
    A4: { v: '架空 一郎' }, B4: { v: 'B班' }, D4: { v: 46000 }, E4: { v: '派遣' },
    H2: { v: 'A班' }, I2: { v: 3 }, H3: { v: 'B班' }, I3: { v: 1 },
    J2: { f: 'IF($H2="","",COUNTIFS($B$2:$B$51,$H2,$D$2:$D$51,"")+COUNTIFS($B$2:$B$51,$H2,$D$2:$D$51,">="&(管理表!$B$2+1)))' },
    J3: { f: 'IF($H3="","",COUNTIFS($B$2:$B$51,$H3,$D$2:$D$51,"")+COUNTIFS($B$2:$B$51,$H3,$D$2:$D$51,">="&(管理表!$B$2+1)))' },
    L2: { f: 'IF($H2="","",IF(I2="","必要人員を入力",IF(J2<I2,"募集中（あと"&(I2-J2)&"名）",IF(J2=I2,"充足","超過 "&(J2-I2)&"名"))))' },
    M2: { f: 'IF($H2="","",COUNTIFS($B$2:$B$51,$H2,$E$2:$E$51,"派遣",$D$2:$D$51,""))' },
    J14: { f: 'SUM(J2:J13)' }
  } },
  '〇〇 2026年度': { cells: { E21: { v: 1000 }, H21: { v: 3 }, I21: { f: 'IF(H21>0,$E21*H21,"")' }, J21: { v: 0 }, K21: { f: 'IF(J21>0,$E21*J21,"")' }, B21: { v: 'JAL' }, C21: { v: 'BCC' } } },
  '案件マスタ': { cells: { A5: { v: 'JAL' }, B5: { v: 'BCC' }, C5: { v: '標準' }, D5: { v: 10 }, K5: { v: 'JAL' }, L5: { v: 'BCC' },
    H5: { f: 'IF($A5="","",SUMIFS(管理表!$I$6:$I$9,管理表!$A$6:$A$9,$A5,管理表!$C$6:$C$9,"*完組*",管理表!$E$6:$E$9,"実績"))' },
    I5: { f: 'IF(OR($A5="",$D5=""),"",$D5-$H5)' },
    M5: { f: "IF($K5=\"\",\"\",SUMIFS('〇〇 2026年度'!$H$20:$H$54,'〇〇 2026年度'!$B$20:$B$54,$K5,'〇〇 2026年度'!$C$20:$C$54,$L5))" },
    N5: { f: 'IFERROR(INDEX(A5:D5,MATCH("標準",A5:D5,0))&"",""' + ')' },
    P5: { f: 'ROUND(D5/3,1)' }, Q5: { f: 'UNKNOWNFN(1)' } } }
}, virtual: {
  /* 管理表：6 行目が計画、7 行目が実績（I 列＝累計） */
  '管理表': (r, c) => {
    if (r === 1 && c === 1) return 46000;                    // B2 基準日
    const rows = { 5: ['JAL', 'BCC', '完組班', 'TT', '計画'], 6: ['JAL', 'BCC', '完組班', '', '実績'] };
    const x = rows[r]; if (!x) return null;
    if (c <= 4) return x[c];
    if (c === 8) return r === 5 ? 9 : 4;                     // I：累計計画／累計実績
    return null;
  }
} };
const K = C.makeCalc(book);
const v = (s, a) => { const p = C.cellRC(a); return K.value(s, p.r, p.c); };
assert.equal(v('人員', 'J2'), 2);
assert.equal(v('人員', 'J3'), 0);                            // 在籍終了が基準日より前
assert.equal(v('人員', 'L2'), '募集中（あと1名）');
assert.equal(v('人員', 'M2'), 1);
assert.equal(v('人員', 'J14'), 2);
assert.equal(v('〇〇 2026年度', 'I21'), 3000);
assert.equal(v('〇〇 2026年度', 'K21'), '');
assert.equal(v('案件マスタ', 'H5'), 4);
assert.equal(v('案件マスタ', 'I5'), 6);
assert.equal(v('案件マスタ', 'M5'), 3);
assert.equal(v('案件マスタ', 'N5'), '標準');
assert.equal(v('案件マスタ', 'P5'), 3.3);
assert.ok(C.isErr(v('案件マスタ', 'Q5')));                    // 計算できない関数 → 印（画面は Excel の最後の値を出す）
// 条件
assert.equal(C.makeCrit('*完組*')('完組班'), true);
assert.equal(C.makeCrit('>=5')(5), true);
assert.equal(C.makeCrit('')(null), true);
assert.equal(C.makeCrit('<>')('x'), true);
console.log('ok gse_kanri_calc');
