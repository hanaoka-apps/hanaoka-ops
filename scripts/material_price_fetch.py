#!/usr/bin/env python3
"""
資材価格ウォッチ（material_price.html）の「市況」のファイルを作る（RPA専用機で、毎日1回動かす想定）。

日本銀行の時系列統計データ検索サイトの API（API キー不要）から、企業物価指数（DB＝PR01）の
決めた系列の月次の値を取り、SharedMasters の _material_price/index.json に書く。
企業物価指数は原則として翌月の第8営業日の朝 8:50 ごろに出るので、毎日動かしても、
値が変わっていなければファイルは書き直さない（API への問い合わせは1日1回で、多すぎる問い合わせにはならない）。

追う系列はリポジトリに置かない。SharedMasters の設定ファイルから読む：
  <SharedMasters>/_material_price/settings.json
  {
    "startMonth": "2016-01",          … この月から取る（省略すると 2016-01）
    "series": [
      { "code": "PRCG20_2200950005",  … 日銀の系列コード（企業物価指数の時系列データ検索で見られる。DB 名「PR01'」は付けない）
        "name": "厚中板",             … 画面に出す名前
        "group": "鋼材",              … 画面でまとめる見出し（鋼材・副資材 など）
        "note": "厚い鋼板（PL）",     … 省略可。画面に小さく出す説明
        "featured": true },           … 省略可。true の系列は画面の最初のグラフに出す
      …
    ],
    "comment": { "month": "2026-10", "text": "鋼板が上がり続けています。…", "by": "購買" }
                                      … 省略可。画面の上に出す、その月のひとこと（400字まで）
  }

出力（index.json）:
  { "kind": "material_price_index", "version": 1,
    "source": "日本銀行 企業物価指数（国内企業物価指数・2020年基準）",
    "sourceUrl": "https://www.stat-search.boj.or.jp/",
    "credit": "このサービスは、日本銀行時系列統計データ検索サイトの API 機能を使用しています。…",
    "fetchedAt": "2026-12-05T09:00:00+09:00", "lastUpdate": "2026-11-12", "latestMonth": "2026-10",
    "series": [ { "code": "…", "name": "厚中板", "group": "鋼材", "note": "…", "featured": true,
                  "unit": "2020年=100", "start": "2016-01", "values": [ 98.1, 98.3, …, null, … ] }, … ],
    "comment": { "month": "2026-10", "text": "…", "by": "購買" } }   … 設定にあるときだけ。ないときは null
    （values は start の月から1か月ずつ。値がない月は null）

使い方:
  python material_price_fetch.py --shared-dir <SharedMasters>
  python material_price_fetch.py --json saved.json --settings settings.json --out index.json
    … 保存した API の応答で試す（通信しない）

終了コード: 0＝書いた、または値が変わっていないので書かなかった／1＝取得・読み取りに失敗／2＝設定・引数の不備
標準出力の最後の行が結果の説明（通知や常駐スクリプトのログに使う）。新しい月が入ったときは「新しい月」と書く。
"""
import argparse
import gzip
import json
import os
import re
import sys
import urllib.parse
import urllib.request
from datetime import datetime, timedelta, timezone
from pathlib import Path

JST = timezone(timedelta(hours=9))
API = 'https://www.stat-search.boj.or.jp/api/v1/getDataCode'
DB = 'PR01'
MAX_CODES = 250          # 1回の問い合わせで指定できる系列の数の上限（日銀 API の決まり）
SOURCE = '日本銀行 企業物価指数（国内企業物価指数・2020年基準）'
SOURCE_URL = 'https://www.stat-search.boj.or.jp/'
CREDIT = ('このサービスは、日本銀行時系列統計データ検索サイトの API 機能を使用しています。'
          'サービスの内容は日本銀行によって保証されたものではありません。')
USER_AGENT = 'hanaoka-internal-material-price/1'
CODE_RE = re.compile(r'^[A-Za-z0-9_@.\-]{3,40}$')
YM_RE = re.compile(r'^(\d{4})-(\d{2})$')


class ConfigError(Exception):
    pass


class FetchError(Exception):
    pass


# ---------- 年月 ----------
def ym_to_int(ym):
    m = YM_RE.match(ym or '')
    if not m or not 1 <= int(m.group(2)) <= 12:
        raise ConfigError(f'年月の形が違います: {ym}（YYYY-MM）')
    return int(m.group(1)) * 12 + int(m.group(2)) - 1


def int_to_ym(n):
    return f'{n // 12:04d}-{n % 12 + 1:02d}'


def survey_to_ym(v):
    s = str(v)
    if not re.fullmatch(r'\d{6}', s) or not 1 <= int(s[4:]) <= 12:
        raise FetchError(f'応答の年月の形が違います: {v}')
    return f'{s[:4]}-{s[4:]}'


# ---------- 設定 ----------
def load_settings(path):
    p = Path(path)
    if not p.exists():
        raise ConfigError(f'設定ファイルがありません: {p}')
    try:
        s = json.loads(p.read_text(encoding='utf-8-sig'))
    except json.JSONDecodeError as e:
        raise ConfigError(f'設定ファイルが JSON として読めません: {e}')
    start = s.get('startMonth') or '2016-01'
    ym_to_int(start)
    series = s.get('series')
    if not isinstance(series, list) or not series:
        raise ConfigError('settings.json の series がありません')
    seen = set()
    out = []
    for i, x in enumerate(series):
        if not isinstance(x, dict):
            raise ConfigError(f'series の {i + 1} 番目の形が違います')
        code = str(x.get('code') or '').strip()
        name = str(x.get('name') or '').strip()
        if not CODE_RE.match(code) or "'" in code:
            raise ConfigError(f'series の {i + 1} 番目の code が正しくありません: {code!r}（DB 名「PR01\'」は付けない）')
        if not name:
            raise ConfigError(f'series の {code} に name がありません')
        if code in seen:
            raise ConfigError(f'series に同じ code が2つあります: {code}')
        seen.add(code)
        out.append({'code': code, 'name': name, 'group': str(x.get('group') or 'その他').strip(),
                    'note': str(x.get('note') or '').strip(), 'featured': bool(x.get('featured'))})
    if len(out) > MAX_CODES:
        raise ConfigError(f'series が多すぎます（{MAX_CODES} まで）')
    comment = None
    c = s.get('comment')
    if c:
        if not isinstance(c, dict) or not str(c.get('text') or '').strip():
            raise ConfigError('comment は { "month": "YYYY-MM", "text": "…", "by": "…" } の形で書いてください')
        ym_to_int(str(c.get('month') or ''))
        text = str(c['text']).strip()
        if len(text) > 400:
            raise ConfigError('comment の text は400字までにしてください')
        comment = {'month': c['month'], 'text': text, 'by': str(c.get('by') or '').strip()}
    return {'startMonth': start, 'series': out, 'comment': comment}


# ---------- API ----------
def build_url(codes, start_month, start_position=None):
    q = {'format': 'json', 'lang': 'jp', 'db': DB, 'startDate': start_month.replace('-', ''), 'code': ','.join(codes)}
    if start_position:
        q['startPosition'] = str(start_position)
    return API + '?' + urllib.parse.urlencode(q, safe=',')


def fetch_url(url, timeout=60):
    req = urllib.request.Request(url, headers={'User-Agent': USER_AGENT, 'Accept-Encoding': 'gzip'})
    try:
        with urllib.request.urlopen(req, timeout=timeout) as r:
            body = r.read()
            if r.headers.get('Content-Encoding') == 'gzip':
                body = gzip.decompress(body)
    except Exception as e:   # 通信の失敗はまとめて「取得失敗」にする
        raise FetchError(f'日本銀行の API に接続できませんでした: {e}')
    try:
        return json.loads(body.decode('utf-8'))
    except (UnicodeDecodeError, json.JSONDecodeError) as e:
        raise FetchError(f'日本銀行の API の応答が JSON ではありません: {e}')


def parse_response(d):
    """API の応答 → ({code: {'unit', 'lastUpdate', 'points': {ym: 値}}}, NEXTPOSITION)"""
    if not isinstance(d, dict):
        raise FetchError('応答の形が違います')
    status = d.get('STATUS')
    msgid = str(d.get('MESSAGEID') or '')
    msg = str(d.get('MESSAGE') or '')
    if status != 200:
        if msgid in ('M181013E', 'M181014E'):   # 系列コードがない・頻度が違う＝設定の誤り
            raise ConfigError(f'settings.json の系列コードを確かめてください（日銀 API：{msg}）')
        raise FetchError(f'日本銀行の API がエラーを返しました（{status} {msgid} {msg}）')
    out = {}
    for r in d.get('RESULTSET') or []:
        code = str(r.get('SERIES_CODE') or '')
        if not code:
            continue
        if str(r.get('FREQUENCY') or '').upper() != 'MONTHLY':
            raise ConfigError(f'{code} は月次の系列ではありません（{r.get("FREQUENCY")}）')
        v = r.get('VALUES') or {}
        dates, vals = v.get('SURVEY_DATES') or [], v.get('VALUES') or []
        if len(dates) != len(vals):
            raise FetchError(f'{code} の年月と値の数が合いません')
        pts = {}
        for dt, val in zip(dates, vals):
            if val is None:
                continue
            if isinstance(val, bool) or not isinstance(val, (int, float)):
                raise FetchError(f'{code} の値が数字ではありません: {val!r}')
            pts[survey_to_ym(dt)] = round(float(val), 4)
        lu = str(r.get('LAST_UPDATE') or '')
        out[code] = {'unit': str(r.get('UNIT_J') or ''), 'lastUpdate': f'{lu[:4]}-{lu[4:6]}-{lu[6:8]}' if re.fullmatch(r'\d{8}', lu) else '',
                     'points': pts}
    return out, d.get('NEXTPOSITION')


def fetch_all(settings, fetch=fetch_url):
    codes = [x['code'] for x in settings['series']]
    got, pos, rounds = {}, None, 0
    while True:
        rounds += 1
        if rounds > 20:
            raise FetchError('NEXTPOSITION が続きすぎます')
        part, nxt = parse_response(fetch(build_url(codes, settings['startMonth'], pos)))
        for k, v in part.items():
            if k in got:   # 続きの問い合わせで同じ系列の残りが来たとき
                got[k]['points'].update(v['points'])
            else:
                got[k] = v
        if not nxt:
            return got
        pos = int(nxt)


# ---------- 出力 ----------
def build_index(settings, got, now):
    missing = [x['code'] for x in settings['series'] if x['code'] not in got or not got[x['code']]['points']]
    if missing:
        raise FetchError('値が取れなかった系列があります: ' + ', '.join(missing))
    start_i = ym_to_int(settings['startMonth'])
    latest_i = max(ym_to_int(ym) for x in settings['series'] for ym in got[x['code']]['points'])
    series = []
    for x in settings['series']:
        pts = got[x['code']]['points']
        first_i = max(start_i, min(ym_to_int(ym) for ym in pts))
        series.append({**x, 'unit': got[x['code']]['unit'], 'start': int_to_ym(first_i),
                       'values': [pts.get(int_to_ym(i)) for i in range(first_i, latest_i + 1)]})
    return {
        'kind': 'material_price_index', 'version': 1,
        'source': SOURCE, 'sourceUrl': SOURCE_URL, 'credit': CREDIT,
        'fetchedAt': now.isoformat(timespec='seconds'),
        'lastUpdate': max((got[x['code']]['lastUpdate'] for x in settings['series']), default=''),
        'latestMonth': int_to_ym(latest_i),
        'series': series,
        'comment': settings.get('comment'),
    }


def same_content(old, new):
    """取得した時刻以外が同じなら True（書き直さない）"""
    if not isinstance(old, dict):
        return False
    strip = lambda d: {k: v for k, v in d.items() if k != 'fetchedAt'}
    return strip(old) == strip(new)


def write_json(path, data):
    p = Path(path)
    p.parent.mkdir(parents=True, exist_ok=True)
    tmp = p.with_name(p.name + '.tmp')
    tmp.write_text(json.dumps(data, ensure_ascii=False, separators=(',', ':')), encoding='utf-8')
    os.replace(tmp, p)


def run(argv=None, now=None, fetch=fetch_url):
    ap = argparse.ArgumentParser(description='資材価格ウォッチの市況ファイルを作る（日本銀行 企業物価指数）')
    ap.add_argument('--shared-dir', default=os.environ.get('SHARED_MASTERS_DIR'), help='SharedMasters のフォルダ（OneDrive の同期先）')
    ap.add_argument('--settings', help='設定ファイル（省略時 <shared-dir>/_material_price/settings.json）')
    ap.add_argument('--out', help='出力先（省略時 <shared-dir>/_material_price/index.json）')
    ap.add_argument('--json', help='保存した API の応答で試す（通信しない）')
    ap.add_argument('--force', action='store_true', help='値が同じでも書き直す')
    a = ap.parse_args(argv)
    now = now or datetime.now(JST)
    try:
        base = Path(a.shared_dir) / '_material_price' if a.shared_dir else None
        if not a.settings and not base:
            raise ConfigError('--shared-dir か --settings を指定してください')
        if not a.out and not base:
            raise ConfigError('--shared-dir か --out を指定してください')
        settings = load_settings(a.settings or base / 'settings.json')
        out = Path(a.out) if a.out else base / 'index.json'
        if a.json:
            saved = json.loads(Path(a.json).read_text(encoding='utf-8-sig'))
            got = fetch_all(settings, fetch=lambda url: saved)
        else:
            got = fetch_all(settings, fetch=fetch)
        data = build_index(settings, got, now)
        old = None
        if out.exists():
            try:
                old = json.loads(out.read_text(encoding='utf-8-sig'))
            except (json.JSONDecodeError, UnicodeDecodeError):
                old = None
        if not a.force and same_content(old, data):
            print(f'変わりありません（{data["latestMonth"]} 分まで。日銀の更新 {data["lastUpdate"]}）', flush=True)
            return 0
        write_json(out, data)
        old_latest = old.get('latestMonth') if isinstance(old, dict) else None
        new_month = '（新しい月）' if old_latest != data['latestMonth'] else ''
        print(f'{data["latestMonth"]} 分まで書きました{new_month}（{len(data["series"])} 系列、日銀の更新 {data["lastUpdate"]}）', flush=True)
        return 0
    except ConfigError as e:
        print(f'設定の不備: {e}', flush=True)
        return 2
    except FetchError as e:
        print(f'取得に失敗: {e}', flush=True)
        return 1


if __name__ == '__main__':
    sys.exit(run())
