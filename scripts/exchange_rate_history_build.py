#!/usr/bin/env python3
"""
過去の公表レート（銀行の対顧客公表相場の月中平均）を、社内為替レートのページが読む JSON に直す。

元の Excel：「為替公表レート_過去10年_2016-2026.xlsx」の「月次」シート
  見出しの行（年・月・TTB・TTS・TTM…）の下に、1行＝1か月で 年・月・米ドル TTB/TTS/TTM・ユーロ…・シンガポールドル… が並ぶ形。
  通貨の並びは見出しの1つ上の行（「米ドル（USD）」など）の括弧の中のコードで判断する。TTM は書き出さない（ページが (TTB＋TTS)÷2 で出す）。

書き出す先：SharedMasters の _exchange_rate/history.json（ページは SharePoint からサインインした人の権限で読む。リポジトリには置かない）
  {
    "kind": "exchange_rate_history", "version": 1,
    "source": "三菱UFJ銀行 公表相場（月中平均）", "sourceUrl": "https://www.murc-kawasesouba.jp/fx/monthend/",
    "basis": "月中平均", "unit": "円／1通貨", "builtAt": "…", "currencies": ["USD", "EUR", "SGD"],
    "months": [ { "ym": "2016-01", "USD": [117.34, 119.34], "EUR": [126.99, 129.99], "SGD": [81.8, 83.46] }, … ]
  }

使い方:
  python exchange_rate_history_build.py --xlsx 為替公表レート_過去10年_2016-2026.xlsx --out history.json
  python exchange_rate_history_build.py --xlsx 新しい月.xlsx --merge 今の history.json --out history.json
    … 今のファイルに新しい月を足す（同じ月は新しい値で置き換える）

終了コード: 0＝書いた／2＝入力の不備
"""
import argparse
import json
import os
import re
import sys
from datetime import datetime, timedelta, timezone
from pathlib import Path

JST = timezone(timedelta(hours=9))
SOURCE = '三菱UFJ銀行 公表相場（月中平均）'
SOURCE_URL = 'https://www.murc-kawasesouba.jp/fx/monthend/'
SHEET = '月次'


class InputError(Exception):
    pass


def _num(v):
    if isinstance(v, bool) or v is None:
        return None
    if isinstance(v, (int, float)):
        return round(float(v), 4)
    s = str(v).replace(',', '').strip()
    return round(float(s), 4) if re.fullmatch(r'-?\d+(\.\d+)?', s) else None


def read_rows(rows):
    """シートの行（値のタプル）→ (通貨の並び, 月の一覧)。見出しの形が違えば InputError"""
    rows = [tuple(r) for r in rows]
    head = next((i for i, r in enumerate(rows) if len(r) > 3 and r[0] == '年' and r[1] == '月'), None)
    if head is None or head == 0:
        raise InputError('「年」「月」の見出しの行が見つかりません')
    labels, sub = rows[head - 1], rows[head]
    cols = {}   # 通貨コード → {'TTB': 列, 'TTS': 列}
    cur = None
    for j in range(2, len(sub)):
        lab = labels[j] if j < len(labels) else None
        if lab:
            m = re.search(r'[（(]([A-Z]{3})[）)]', str(lab))
            cur = m.group(1) if m else None
        if cur and sub[j] in ('TTB', 'TTS'):
            cols.setdefault(cur, {})[sub[j]] = j
    currencies = [c for c, v in cols.items() if 'TTB' in v and 'TTS' in v]
    if not currencies:
        raise InputError('通貨の列（「米ドル（USD）」の下の TTB・TTS）が見つかりません')
    months = []
    for r in rows[head + 1:]:
        if not r or not isinstance(r[0], (int, float)) or not isinstance(r[1], (int, float)):
            continue
        y, mo = int(r[0]), int(r[1])
        if not (1990 <= y <= 2100 and 1 <= mo <= 12):
            continue
        item = {'ym': f'{y:04d}-{mo:02d}'}
        for c in currencies:
            b, s = _num(r[cols[c]['TTB']]), _num(r[cols[c]['TTS']])
            if b is not None and s is not None:
                if b > s:
                    raise InputError(f'{item["ym"]} の {c} が TTB＞TTS になっています')
                item[c] = [b, s]
        if len(item) > 1:
            months.append(item)
    if not months:
        raise InputError('月の行がありません')
    return currencies, months


def merge(old, currencies, months):
    by = {m['ym']: dict(m) for m in (old.get('months') or [])}
    for m in months:
        by.setdefault(m['ym'], {'ym': m['ym']}).update(m)
    cur = list(old.get('currencies') or [])
    for c in currencies:
        if c not in cur:
            cur.append(c)
    return cur, [by[k] for k in sorted(by)]


def build(currencies, months, now=None):
    return {
        'kind': 'exchange_rate_history', 'version': 1,
        'source': SOURCE, 'sourceUrl': SOURCE_URL, 'basis': '月中平均', 'unit': '円／1通貨',
        'builtAt': (now or datetime.now(JST)).isoformat(timespec='seconds'),
        'currencies': currencies, 'months': months,
    }


def main(argv=None):
    ap = argparse.ArgumentParser(description='過去の公表レートの JSON を作る')
    ap.add_argument('--xlsx', required=True)
    ap.add_argument('--out', required=True)
    ap.add_argument('--merge', help='今の history.json（新しい月を足すとき）')
    a = ap.parse_args(argv)
    try:
        try:
            import openpyxl
        except ImportError:
            raise InputError('openpyxl が入っていません（pip install openpyxl）')
        if not Path(a.xlsx).exists():
            raise InputError(f'Excel がありません: {Path(a.xlsx).name}')
        wb = openpyxl.load_workbook(a.xlsx, data_only=True, read_only=True)
        if SHEET not in wb.sheetnames:
            raise InputError(f'「{SHEET}」シートがありません')
        currencies, months = read_rows(wb[SHEET].iter_rows(values_only=True))
        if a.merge:
            old = json.loads(Path(a.merge).read_text(encoding='utf-8-sig'))
            if old.get('kind') != 'exchange_rate_history':
                raise InputError('--merge のファイルが過去レートの JSON ではありません')
            currencies, months = merge(old, currencies, months)
        data = build(currencies, months)
        p = Path(a.out)
        p.parent.mkdir(parents=True, exist_ok=True)
        tmp = p.with_name(p.name + '.tmp')
        tmp.write_text(json.dumps(data, ensure_ascii=False, separators=(',', ':')), encoding='utf-8')
        os.replace(tmp, p)
    except InputError as e:
        print(f'入力の不備: {e}', flush=True)
        return 2
    print(f'{months[0]["ym"]}〜{months[-1]["ym"]}（{len(months)}か月、{"・".join(currencies)}）を書きました', flush=True)
    return 0


if __name__ == '__main__':
    sys.exit(main())
