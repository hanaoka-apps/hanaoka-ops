/* ============================================================
   GSE 生産管理：マスタ・営業の表の「数式の欄」を HTML で計算する小さな計算部品（gse_kanri_calc.js）
   ------------------------------------------------------------
   Excel をやめたあとも、人員・案件マスタ・中長期販売計画・〇〇 2026年度 の数式の欄（完成数・受注残・判定・
   月の目標・合計など）が出るようにする。Excel の式をそのまま読んで計算する（式は保存ファイルに残す）。
   使える関数：SUM SUMIFS SUMIF COUNTIFS COUNTIF IF IFERROR AND OR NOT N ROUND INDEX MATCH MIN MAX ABS
               DATE EDATE LEN TRIM VALUE
   それ以外の関数（FILTER など、表を広げる式）は計算せず、Excel の最後の値を出す。
   テストは tests/test_gse_kanri_calc.cjs。
   ============================================================ */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory();
  else root.GseCalc = factory();
})(typeof self !== 'undefined' ? self : this, function () {
  'use strict';

  var ERR = function (e) { return { err: e }; };
  var isErr = function (v) { return v && typeof v === 'object' && v.err; };

  /* ---------- 文字を記号に分ける ---------- */
  function tokenize(src) {
    var s = String(src).replace(/^=/, ''), i = 0, out = [];
    var refRe = /^(?:(?:'((?:[^']|'')+)'|([^\s'!(),&+\-*/^=<>":%]+))!)?(\$?[A-Z]{1,3}\$?\d+(?::\$?[A-Z]{1,3}\$?\d+)?|\$?[A-Z]{1,3}:\$?[A-Z]{1,3})/;
    while (i < s.length) {
      var c = s[i], rest = s.slice(i), m;
      if (/\s/.test(c)) { i++; continue; }
      if (c === '"') {
        var j = i + 1, t = '';
        while (j < s.length) { if (s[j] === '"') { if (s[j + 1] === '"') { t += '"'; j += 2; continue; } break; } t += s[j++]; }
        out.push({ k: 'str', v: t }); i = j + 1; continue;
      }
      if ((m = rest.match(/^\d+(\.\d+)?([eE][+-]?\d+)?/))) { out.push({ k: 'num', v: +m[0] }); i += m[0].length; continue; }
      if ((m = rest.match(/^(_xlfn\.|_xlws\.)?([A-Z][A-Z0-9.]*)\s*\(/i)) && !/^\$?[A-Z]{1,3}\$?\d+\s*\(/.test(rest)) { out.push({ k: 'fn', v: m[2].toUpperCase() }); i += m[0].length; continue; }
      if ((m = rest.match(refRe))) {
        var sh = m[1] != null ? m[1].replace(/''/g, "'") : (m[2] || null);
        out.push({ k: 'ref', sheet: sh, a: m[3].replace(/\$/g, '') }); i += m[0].length; continue;
      }
      if ((m = rest.match(/^(TRUE|FALSE)\b/i))) { out.push({ k: 'bool', v: m[1].toUpperCase() === 'TRUE' }); i += m[0].length; continue; }
      if ((m = rest.match(/^(<>|<=|>=|[-+*/^&=<>(),%:])/))) { out.push({ k: 'op', v: m[1] }); i += m[1].length; continue; }
      throw new Error('読めない文字：' + rest.slice(0, 10));
    }
    return out;
  }

  /* ---------- 式の形にする ---------- */
  function parse(src) {
    var t = tokenize(src), p = 0;
    var peek = function () { return t[p]; }, next = function () { return t[p++]; };
    var isOp = function (v) { var x = peek(); return x && x.k === 'op' && x.v === v; };
    function cmp() { var l = cat(); while (peek() && peek().k === 'op' && /^(=|<>|<|>|<=|>=)$/.test(peek().v)) { var o = next().v; l = { k: 'bin', o: o, l: l, r: cat() }; } return l; }
    function cat() { var l = add(); while (isOp('&')) { next(); l = { k: 'bin', o: '&', l: l, r: add() }; } return l; }
    function add() { var l = mul(); while (isOp('+') || isOp('-')) { var o = next().v; l = { k: 'bin', o: o, l: l, r: mul() }; } return l; }
    function mul() { var l = pow(); while (isOp('*') || isOp('/')) { var o = next().v; l = { k: 'bin', o: o, l: l, r: pow() }; } return l; }
    function pow() { var l = un(); while (isOp('^')) { next(); l = { k: 'bin', o: '^', l: l, r: un() }; } return l; }
    function un() { if (isOp('-')) { next(); return { k: 'neg', x: un() }; } if (isOp('+')) { next(); return un(); } var x = prim(); while (isOp('%')) { next(); x = { k: 'pct', x: x }; } return x; }
    function prim() {
      var x = next(); if (!x) throw new Error('式が途中で終わっています');
      if (x.k === 'num' || x.k === 'str' || x.k === 'bool') return { k: 'lit', v: x.v };
      if (x.k === 'ref') return { k: 'ref', sheet: x.sheet, a: x.a };
      if (x.k === 'fn') {
        var args = [];
        if (!isOp(')')) { do { if (isOp(',') || isOp(')')) args.push({ k: 'lit', v: null }); else args.push(cmp()); } while (isOp(',') && next()); }
        if (!isOp(')')) throw new Error('かっこが閉じていません'); next();
        return { k: 'fn', name: x.v, args: args };
      }
      if (x.k === 'op' && x.v === '(') { var e = cmp(); if (!isOp(')')) throw new Error('かっこが閉じていません'); next(); return e; }
      throw new Error('読めない式');
    }
    var e = cmp(); if (p < t.length) throw new Error('式の残りが読めません');
    return e;
  }

  /* ---------- 番地 ---------- */
  function colNum(s) { var n = 0; for (var i = 0; i < s.length; i++) n = n * 26 + s.charCodeAt(i) - 64; return n - 1; }
  function colName(n) { var s = ''; n++; while (n > 0) { var m = (n - 1) % 26; s = String.fromCharCode(65 + m) + s; n = Math.floor((n - 1) / 26); } return s; }
  function cellRC(a) { var m = a.match(/^([A-Z]+)(\d+)$/); return m ? { r: +m[2] - 1, c: colNum(m[1]) } : null; }
  function addr(r, c) { return colName(c) + (r + 1); }
  function rangeOf(a, maxRow) {
    var p = a.split(':');
    if (p.length === 1) { var x = cellRC(p[0]); return { r0: x.r, c0: x.c, r1: x.r, c1: x.c }; }
    if (/^[A-Z]+$/.test(p[0])) return { r0: 0, c0: colNum(p[0]), r1: maxRow || 1999, c1: colNum(p[1]) };
    var s = cellRC(p[0]), e = cellRC(p[1]);
    return { r0: Math.min(s.r, e.r), c0: Math.min(s.c, e.c), r1: Math.max(s.r, e.r), c1: Math.max(s.c, e.c) };
  }

  /* ---------- 値のあつかい（Excel に合わせる） ---------- */
  function toNum(v) {
    if (isErr(v)) return v;
    if (v == null || v === '') return 0;
    if (typeof v === 'boolean') return v ? 1 : 0;
    if (typeof v === 'number') return v;
    var n = Number(String(v).replace(/,/g, ''));
    return isFinite(n) && String(v).trim() !== '' ? n : ERR('#VALUE!');
  }
  function toStr(v) { if (v == null) return ''; if (typeof v === 'boolean') return v ? 'TRUE' : 'FALSE'; if (typeof v === 'number') return String(Math.round(v * 1e10) / 1e10); return String(v); }
  function toBool(v) { if (typeof v === 'boolean') return v; if (typeof v === 'number') return v !== 0; if (v == null || v === '') return false; var s = String(v).toUpperCase(); if (s === 'TRUE') return true; if (s === 'FALSE') return false; return ERR('#VALUE!'); }
  function compare(a, b, o) {
    var na = typeof a === 'number' || a == null || a === '' && typeof b === 'number', nb = typeof b === 'number' || b == null || b === '' && typeof a === 'number';
    var x, y;
    if ((typeof a === 'number' || a == null) && (typeof b === 'number' || b == null)) { x = a || 0; y = b || 0; }
    else if (typeof a === 'string' && typeof b === 'string' || a == null || b == null) { x = toStr(a).toUpperCase(); y = toStr(b).toUpperCase(); }
    else { x = typeof a === 'number' ? 0 : 1; y = typeof b === 'number' ? 0 : 1; if (x === y) { x = toStr(a); y = toStr(b); } }
    switch (o) { case '=': return x === y; case '<>': return x !== y; case '<': return x < y; case '>': return x > y; case '<=': return x <= y; default: return x >= y; }
  }
  /* SUMIFS などの条件（"*完組*"、">="&日付、"" など） */
  function makeCrit(c) {
    if (typeof c === 'number') return function (v) { return typeof v === 'number' ? v === c : String(v == null ? '' : v).trim() !== '' && Number(v) === c; };
    var s = toStr(c), m = s.match(/^(<>|<=|>=|=|<|>)?([\s\S]*)$/), o = m[1] || '=', val = m[2];
    var n = val.trim() !== '' && isFinite(Number(val)) ? Number(val) : null;
    if (n != null) return function (v) { var x = typeof v === 'number' ? v : (v != null && String(v).trim() !== '' && isFinite(Number(v)) ? Number(v) : null); if (x == null) return o === '<>'; return compare(x, n, o); };
    if (val === '') return o === '<>' ? function (v) { return v != null && v !== ''; } : function (v) { return v == null || v === ''; };
    if (/[*?]/.test(val) && (o === '=' || o === '<>')) {
      var re = new RegExp('^' + val.replace(/[.+^${}()|[\]\\]/g, '\\$&').replace(/~\*/g, '\u0001').replace(/\*/g, '[\\s\\S]*').replace(/\?/g, '.').replace(/\u0001/g, '\\*') + '$', 'i');
      return function (v) { var r = re.test(toStr(v)); return o === '=' ? r : !r; };
    }
    return function (v) { return typeof v === 'number' ? (o === '<>') : compare(toStr(v), val, o); };
  }

  /* ---------- 計算 ----------
     book.sheets[name] = { cells: { 'A1': { v: 値, f: '式' } } }
     book.virtual[name] = function (r, c) { return 値 }（管理表のように、HTML のデータから値を出すタブ） */
  function makeCalc(book) {
    var memo = {}, busy = {}, parsed = {};
    function raw(sheet, r, c) {
      if (book.virtual && book.virtual[sheet]) return book.virtual[sheet](r, c);
      var sh = book.sheets[sheet]; if (!sh) return ERR('#REF!');
      var x = sh.cells[addr(r, c)];
      if (!x) return null;
      if (x.f) return value(sheet, r, c);
      return x.v;
    }
    function value(sheet, r, c) {
      var key = sheet + '!' + addr(r, c);
      if (key in memo) return memo[key];
      var sh = book.sheets[sheet], x = sh && sh.cells[addr(r, c)];
      if (!x || !x.f) return raw(sheet, r, c);
      if (busy[key]) return ERR('#CYCLE');
      busy[key] = true;
      var out;
      try {
        var ast = parsed[x.f] || (parsed[x.f] = parse(x.f));
        out = ev(ast, sheet);
        if (out && out.range) out = cellOf(out, 0, 0);
      } catch (e) { out = { err: '#CALC', why: e.message, keep: true }; }
      busy[key] = false;
      memo[key] = out;
      return out;
    }
    function cellOf(rg, i, j) { return raw(rg.sheet, rg.r0 + i, rg.c0 + j); }
    function each(v, fn) {
      if (v && v.range) { for (var i = 0; i <= v.r1 - v.r0; i++) for (var j = 0; j <= v.c1 - v.c0; j++) fn(cellOf(v, i, j), true); }
      else fn(v, false);
    }
    function scalar(v) { return v && v.range ? cellOf(v, 0, 0) : v; }
    function num(v) { return toNum(scalar(v)); }
    var F = {
      SUM: function (a) { var s = 0, e = null; a.forEach(function (x) { each(x, function (v, inRange) { if (isErr(v)) e = e || v; else if (typeof v === 'number') s += v; else if (!inRange && v != null) { var n = toNum(v); if (isErr(n)) e = e || n; else s += n; } }); }); return e || s; },
      MIN: function (a) { var s = null; a.forEach(function (x) { each(x, function (v) { if (typeof v === 'number') s = s == null ? v : Math.min(s, v); }); }); return s || 0; },
      MAX: function (a) { var s = null; a.forEach(function (x) { each(x, function (v) { if (typeof v === 'number') s = s == null ? v : Math.max(s, v); }); }); return s || 0; },
      ABS: function (a) { var n = num(a[0]); return isErr(n) ? n : Math.abs(n); },
      N: function (a) { var v = scalar(a[0]); return typeof v === 'number' ? v : typeof v === 'boolean' ? (v ? 1 : 0) : isErr(v) ? v : 0; },
      ROUND: function (a) { var n = num(a[0]), d = num(a[1]); if (isErr(n)) return n; var f = Math.pow(10, d || 0); return Math.round(n * f + (n >= 0 ? 1e-9 : -1e-9)) / f; },
      AND: function (a) { var r = true; a.forEach(function (x) { each(x, function (v) { var b = toBool(v); if (isErr(b)) r = b; else if (r === true && !b) r = false; }); }); return r; },
      OR: function (a) { var r = false; a.forEach(function (x) { each(x, function (v) { var b = toBool(v); if (isErr(b)) { if (r === false) r = b; } else if (b) r = true; }); }); return r; },
      NOT: function (a) { var b = toBool(scalar(a[0])); return isErr(b) ? b : !b; },
      LEN: function (a) { return toStr(scalar(a[0])).length; },
      TRIM: function (a) { return toStr(scalar(a[0])).replace(/\s+/g, ' ').trim(); },
      VALUE: function (a) { return toNum(scalar(a[0])); },
      DATE: function (a) { var d = new Date(num(a[0]), num(a[1]) - 1, num(a[2])); return Math.round((d - new Date(1899, 11, 30)) / 864e5); },
      EDATE: function (a) { var b = new Date(new Date(1899, 11, 30).getTime() + num(a[0]) * 864e5); var d = new Date(b.getFullYear(), b.getMonth() + num(a[1]), b.getDate()); return Math.round((d - new Date(1899, 11, 30)) / 864e5); },
      INDEX: function (a) { var rg = a[0]; if (!rg || !rg.range) return rg; var r = num(a[1]) || 1, c = a.length > 2 ? num(a[2]) || 1 : 1; if (rg.r1 === rg.r0 && a.length === 2) { c = r; r = 1; } if (r - 1 > rg.r1 - rg.r0 || c - 1 > rg.c1 - rg.c0) return ERR('#REF!'); return cellOf(rg, r - 1, c - 1); },
      MATCH: function (a) { var v = scalar(a[0]), rg = a[1], found = ERR('#N/A'), k = 0; if (!rg || !rg.range) return found; each(rg, function (x) { k++; if (isErr(found) && compare(x, v, '=') && !(x == null && v !== '' && v != null)) found = k; }); return found; }
    };
    function ifsAgg(a, sumIdx, startIdx, count) {
      var sumRg = sumIdx != null ? a[sumIdx] : null, pairs = [];
      for (var i = startIdx; i + 1 < a.length; i += 2) pairs.push({ rg: a[i], f: makeCrit(scalar(a[i + 1])) });
      if (!pairs.length || !pairs[0].rg || !pairs[0].rg.range) return ERR('#VALUE!');
      var base = pairs[0].rg, H = base.r1 - base.r0, W = base.c1 - base.c0, s = 0;
      for (var y = 0; y <= H; y++) for (var x = 0; x <= W; x++) {
        var ok = true;
        for (var q = 0; q < pairs.length && ok; q++) ok = pairs[q].f(cellOf(pairs[q].rg, y, x));
        if (!ok) continue;
        if (count) s++; else { var v = cellOf(sumRg, y, x); if (typeof v === 'number') s += v; }
      }
      return s;
    }
    F.SUMIFS = function (a) { return ifsAgg(a, 0, 1, false); };
    F.COUNTIFS = function (a) { return ifsAgg(a, null, 0, true); };
    F.SUMIF = function (a) { return ifsAgg([a.length > 2 ? a[2] : a[0], a[0], a[1]], 0, 1, false); };
    F.COUNTIF = function (a) { return ifsAgg(a, null, 0, true); };
    function ev(n, sheet) {
      switch (n.k) {
        case 'lit': return n.v;
        case 'ref': { var sh = n.sheet || sheet, rg = rangeOf(n.a); if (rg.r0 === rg.r1 && rg.c0 === rg.c1 && n.a.indexOf(':') < 0) return raw(sh, rg.r0, rg.c0); rg.range = true; rg.sheet = sh; return rg; }
        case 'neg': { var v = num(ev(n.x, sheet)); return isErr(v) ? v : -v; }
        case 'pct': { var p = num(ev(n.x, sheet)); return isErr(p) ? p : p / 100; }
        case 'bin': {
          var l = scalar(ev(n.l, sheet)), r = scalar(ev(n.r, sheet));
          if (isErr(l)) return l; if (isErr(r)) return r;
          if (n.o === '&') return toStr(l) + toStr(r);
          if (/^(=|<>|<|>|<=|>=)$/.test(n.o)) return compare(l, r, n.o);
          var x = toNum(l), y = toNum(r); if (isErr(x)) return x; if (isErr(y)) return y;
          if (n.o === '+') return x + y; if (n.o === '-') return x - y; if (n.o === '*') return x * y;
          if (n.o === '/') return y === 0 ? ERR('#DIV/0!') : x / y; return Math.pow(x, y);
        }
        case 'fn': {
          if (n.name === 'IF') { var c = toBool(scalar(ev(n.args[0], sheet))); if (isErr(c)) return c; return c ? ev(n.args[1], sheet) : (n.args.length > 2 ? ev(n.args[2], sheet) : false); }
          if (n.name === 'IFERROR') { var v1 = scalar(ev(n.args[0], sheet)); return isErr(v1) ? ev(n.args[1], sheet) : v1; }
          var f = F[n.name];
          if (!f) throw new Error('この関数は計算できません：' + n.name);
          return f(n.args.map(function (x) { return ev(x, sheet); }));
        }
      }
      throw new Error('式の形が違います');
    }
    return { value: value, raw: raw };
  }

  return { tokenize: tokenize, parse: parse, makeCalc: makeCalc, makeCrit: makeCrit, cellRC: cellRC, addr: addr, colName: colName, colNum: colNum, isErr: isErr };
});
