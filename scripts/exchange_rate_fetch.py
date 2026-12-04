#!/usr/bin/env python3
"""
社内為替レートの下書きを作る（RPA専用機で、毎月の最初の営業日の 11:30 に動かす想定）。

三井住友銀行の公表レート（店頭・電話。ログイン不要）を読み、決めた通貨の TTB／TTS から
社内レート（輸出＝TTB×(1+輸出の掛値)、輸入＝TTS×(1+輸入の掛値)、小数第2位で四捨五入）を計算して、
下書きの JSON を書く。確定（SharePoint のリスト「社内為替レート」への書き込み）は人がページで行う。

設定（掛値・通貨）はリポジトリに置かない。SharedMasters の設定ファイルから読む：
  <SharedMasters>/_exchange_rate/settings.json
  {
    "currencies": ["USD", "EUR", "SGD"],
    "markupExport": -0.01,
    "markupImport": 0.01,
    "minHour": 11,                    … 銀行ページの「現在」がこの時刻より前なら、まだ当日の値でないとみなす
    "forward": {                      … 先物の参考値（省略すると先物は出さない）
      "ratesAsOf": "2026-12",         … 金利を見直した月（画面に「○年○月時点」と出る）
      "rates": { "JPY": 0.75, "USD": 3.75, "EUR": 2.00, "SGD": 1.50 },  … 年利（%）。政策金利など。変わったら書き換える
      "adjust": { "USD": 0.35, "EUR": 0.25, "SGD": 0.60 }               … 省略可。外貨の金利に足す調整幅（%）。
                                                                          政策金利だけだと銀行の先物より差が小さく出るので、i-Deal と見比べて決める
    }
  }

先物の参考値（金利差方式）:
  仲値 S＝(TTB＋TTS)÷2（1単位あたり）、期間 t＝m÷12（m＝1・2・3か月）として
    スワップ＝S×(1＋円金利×t)÷(1＋外貨金利×t)−S   （小数第2位で四捨五入。輸出・輸入とも同じ値）
  ページが（公表TTB／TTS＋スワップ）×（1＋掛値）で先物の参考値を出す。

祝日：内閣府の「国民の祝日」CSV（syukujitsu.csv。1列目が 2026/1/1 の形）を --holidays で渡す。
銀行の休業日（12/31・1/2・1/3）と土日はこのスクリプトが足す。

使い方:
  python exchange_rate_fetch.py --shared-dir <SharedMasters> --holidays <syukujitsu.csv> --first-business-day-only
    … 今日がその月の最初の営業日でなければ何もしない（毎日の定時で呼んでよい）
  python exchange_rate_fetch.py --html saved.html --settings settings.json --out draft.json --today 2026-12-01
    … 保存した HTML で試す（通信しない）

出力（下書き）:
  { "kind": "exchange_rate_draft", "version": 1, "targetMonth": "2026-12",
    "validFrom": "2026-12-01", "validTo": "2026-12-31",
    "rateAsOf": "2026-12-01T11:00:00+09:00", "source": "三井住友銀行 公表レート（店頭・電話）", "sourceUrl": "…",
    "markupExport": -0.01, "markupImport": 0.01, "createdAt": "…",
    "rates": [ { "currency": "USD", "unit": 1, "pubTTB": 159.81, "pubTTS": 161.81,
                 "exportRate": 158.21, "importRate": 163.43,
                 "swaps": { "1": -0.40, "2": -0.79, "3": -1.19 }, "swapAsOf": "2026-12" }, … ] }
    （swaps・swapAsOf は forward の設定があるときだけ。リストの Swap1mExp〜Swap3mImp・SwapAsOf に入れる）

終了コード: 0＝下書きを書いた、または今日は対象日でないので何もしなかった／1＝取得・読み取りに失敗／2＝設定・引数の不備
標準出力の最後の行が結果の説明（通知や常駐スクリプトのログに使う）。
"""
import argparse
import calendar
import csv
import json
import os
import re
import sys
from datetime import date, datetime, timedelta, timezone
from decimal import Decimal, ROUND_HALF_UP
from pathlib import Path

SOURCE_URL = 'https://www.smbc.co.jp/ex/ExchangeServlet?ScreenID=tento'
SOURCE_NAME = '三井住友銀行 公表レート（店頭・電話）'
JST = timezone(timedelta(hours=9))
TIMEOUT = 30
SETTINGS_REL = ('_exchange_rate', 'settings.json')
DRAFT_DIR_REL = ('_exchange_rate',)
BANK_HOLIDAYS_MD = {(12, 31), (1, 2), (1, 3)}   # 銀行の休業日（祝日 CSV に無いもの）


class FetchError(Exception):
    """取得・読み取りの失敗（終了コード 1）"""


class ConfigError(Exception):
    """設定・引数の不備（終了コード 2）"""


def out(msg):
    print(msg, flush=True)


# ---------------------------------------------------------------- 読み取り

ROW_RE = re.compile(r'<tr\b[^>]*>(.*?)</tr>', re.S | re.I)
CELL_RE = re.compile(r'<t([hd])\b[^>]*>(.*?)</t[hd]>', re.S | re.I)
TAG_RE = re.compile(r'<[^>]+>')
UNIT_RE = re.compile(r'[（(]\s*(\d+)\s+([A-Z]{3})\s*[）)]')
NUM_RE = re.compile(r'^\d+(?:\.\d+)?$')
ASOF_RE = re.compile(r'(\d{4})年(\d{1,2})月(\d{1,2})日\s*(午前|午後)?\s*(\d{1,2})時(\d{1,2})分\s*現在')


def _text(s):
    return re.sub(r'\s+', ' ', TAG_RE.sub(' ', s).replace('&nbsp;', ' ')).strip()


def decode_html(raw):
    """銀行ページは Shift_JIS。cp932 で読めなければ UTF-8 を試す"""
    if isinstance(raw, str):
        return raw
    for enc in ('cp932', 'utf-8'):
        try:
            return raw.decode(enc)
        except UnicodeDecodeError:
            continue
    raise FetchError('ページの文字コードを読めませんでした')


def parse_rates(html):
    """{ 'USD': {'unit': 1, 'ttb': Decimal, 'tts': Decimal}, … } を返す。表の形が違えば FetchError"""
    rates = {}
    for row in ROW_RE.findall(html):
        cells = CELL_RE.findall(row)
        if len(cells) < 3:
            continue
        m = UNIT_RE.search(_text(cells[0][1]))
        if not m:
            continue
        nums = [_text(c[1]).replace(',', '') for c in cells[1:3]]
        if not all(NUM_RE.match(n) for n in nums):
            continue
        code = m.group(2)
        rates[code] = {'unit': int(m.group(1)), 'ttb': Decimal(nums[0]), 'tts': Decimal(nums[1])}
    if not rates:
        raise FetchError('レートの表が見つかりませんでした（銀行ページの形が変わった可能性）')
    return rates


def parse_as_of(html):
    """「（2026年12月2日 午前11時00分 現在）」→ 日本時間の datetime"""
    m = ASOF_RE.search(_text(html))
    if not m:
        raise FetchError('「○時○分 現在」の表示が見つかりませんでした（銀行ページの形が変わった可能性）')
    y, mo, d, ampm, h, mi = m.groups()
    h = int(h)
    if ampm == '午後' and h < 12:
        h += 12
    if ampm == '午前' and h == 12:
        h = 0
    return datetime(int(y), int(mo), int(d), h, int(mi), tzinfo=JST)


# ---------------------------------------------------------------- 計算

def round2(x):
    return Decimal(x).quantize(Decimal('0.01'), rounding=ROUND_HALF_UP)


def internal_rates(ttb, tts, unit, markup_export, markup_import):
    """1通貨あたりに直してから掛値をかけ、小数第2位で四捨五入する（タイバーツなど 100 単位の表示も 1 単位に直す）"""
    u = Decimal(unit)
    exp = round2(Decimal(ttb) / u * (Decimal(1) + Decimal(str(markup_export))))
    imp = round2(Decimal(tts) / u * (Decimal(1) + Decimal(str(markup_import))))
    return exp, imp


def forward_swap(ttb, tts, unit, rate_jpy, rate_foreign, months):
    """金利差から計算したスワップ（1単位あたり、円）。rate_* は年利の %。小数第2位で四捨五入"""
    s = (Decimal(ttb) + Decimal(tts)) / 2 / Decimal(unit)
    t = Decimal(months) / Decimal(12)
    rj = Decimal(str(rate_jpy)) / 100
    rf = Decimal(str(rate_foreign)) / 100
    return round2(s * (1 + rj * t) / (1 + rf * t) - s)


# ---------------------------------------------------------------- 営業日

def load_holidays(path):
    """内閣府の syukujitsu.csv（cp932、1列目が 2026/1/1）→ date の集合。ほかの CSV でも 1列目が日付なら読める"""
    p = Path(path)
    if not p.exists():
        raise ConfigError(f'祝日のファイルがありません: {p.name}')
    raw = p.read_bytes()
    for enc in ('cp932', 'utf-8-sig'):
        try:
            text = raw.decode(enc)
            break
        except UnicodeDecodeError:
            continue
    else:
        raise ConfigError('祝日のファイルの文字コードを読めませんでした')
    days = set()
    for row in csv.reader(text.splitlines()):
        if not row:
            continue
        m = re.match(r'^\s*(\d{4})[/-](\d{1,2})[/-](\d{1,2})', row[0])
        if m:
            days.add(date(int(m.group(1)), int(m.group(2)), int(m.group(3))))
    if not days:
        raise ConfigError('祝日のファイルに日付がありませんでした')
    return days


def is_business_day(d, holidays):
    return d.weekday() < 5 and d not in holidays and (d.month, d.day) not in BANK_HOLIDAYS_MD


def first_business_day(year, month, holidays):
    d = date(year, month, 1)
    while not is_business_day(d, holidays):
        d += timedelta(days=1)
    return d


def holidays_cover(holidays, year):
    """祝日の表がその年を含んでいるか（年1回の差し替え忘れに気づくため）"""
    return any(h.year == year for h in holidays)


# ---------------------------------------------------------------- 設定

def load_settings(path):
    p = Path(path)
    if not p.exists():
        raise ConfigError(f'設定ファイルがありません: {"/".join(SETTINGS_REL)}')
    try:
        s = json.loads(p.read_text(encoding='utf-8-sig'))
    except Exception as e:
        raise ConfigError(f'設定ファイルを読めませんでした（{type(e).__name__}）')
    cur = s.get('currencies')
    if not isinstance(cur, list) or not cur or not all(isinstance(c, str) and re.fullmatch(r'[A-Z]{3}', c) for c in cur):
        raise ConfigError('設定の currencies は ["USD", …] の形で書いてください')
    for k in ('markupExport', 'markupImport'):
        v = s.get(k)
        if not isinstance(v, (int, float)) or isinstance(v, bool) or abs(v) >= 0.2:
            raise ConfigError(f'設定の {k} は -0.2〜0.2 の数で書いてください（例：-0.01）')
    mh = s.get('minHour', 11)
    if not isinstance(mh, int) or not 0 <= mh <= 23:
        raise ConfigError('設定の minHour は 0〜23 の整数で書いてください')
    fwd = s.get('forward')
    if fwd is not None:
        if not isinstance(fwd, dict):
            raise ConfigError('設定の forward は { "ratesAsOf": "YYYY-MM", "rates": {…} } の形で書いてください')
        if not isinstance(fwd.get('ratesAsOf'), str) or not re.fullmatch(r'\d{4}-\d{2}', fwd['ratesAsOf']):
            raise ConfigError('設定の forward.ratesAsOf は "2026-12" の形で書いてください（金利を見直した月）')
        rates = fwd.get('rates')
        if not isinstance(rates, dict):
            raise ConfigError('設定の forward.rates は { "JPY": 0.75, "USD": 3.75, … } の形で書いてください')
        for c in ['JPY', *cur]:
            v = rates.get(c)
            if not isinstance(v, (int, float)) or isinstance(v, bool) or not -5 <= v <= 30:
                raise ConfigError(f'設定の forward.rates に {c} の金利（年利の %。例 3.75）がありません')
        adjust = fwd.get('adjust') or {}
        if not isinstance(adjust, dict):
            raise ConfigError('設定の forward.adjust は { "USD": 0.35, … } の形で書いてください（省略可）')
        for k, v in adjust.items():
            if not isinstance(v, (int, float)) or isinstance(v, bool) or not -3 <= v <= 3:
                raise ConfigError(f'設定の forward.adjust の {k} は -3〜3 の数（年利の %）で書いてください')
        # 外貨の金利に調整幅を足した値で計算する（銀行の先物と政策金利の差を埋めるため。i-Deal の値と見比べて決める）
        fwd = {'ratesAsOf': fwd['ratesAsOf'],
               'rates': {k: rates[k] + (adjust.get(k, 0) if k != 'JPY' else 0) for k in ['JPY', *cur]}}
    return {'currencies': cur, 'markupExport': s['markupExport'], 'markupImport': s['markupImport'], 'minHour': mh,
            'forward': fwd}


# ---------------------------------------------------------------- 下書き

def build_draft(html, settings, today, now=None):
    rates = parse_rates(html)
    as_of = parse_as_of(html)
    if as_of.date() != today:
        raise FetchError(f'銀行ページがまだ {as_of:%Y-%m-%d} の値です（今日 {today:%Y-%m-%d} の値ではありません）')
    if as_of.hour < settings['minHour']:
        raise FetchError(f'銀行ページの値が {as_of:%H:%M} 現在です（{settings["minHour"]}時の更新の前）')
    missing = [c for c in settings['currencies'] if c not in rates]
    if missing:
        raise FetchError('銀行ページに次の通貨がありませんでした: ' + '、'.join(missing))
    rows = []
    for c in settings['currencies']:
        r = rates[c]
        exp, imp = internal_rates(r['ttb'], r['tts'], r['unit'], settings['markupExport'], settings['markupImport'])
        row = {'currency': c, 'unit': r['unit'], 'pubTTB': float(r['ttb']), 'pubTTS': float(r['tts']),
               'exportRate': float(exp), 'importRate': float(imp)}
        fwd = settings.get('forward')
        if fwd:
            row['swaps'] = {str(m): float(forward_swap(r['ttb'], r['tts'], r['unit'], fwd['rates']['JPY'], fwd['rates'][c], m))
                            for m in (1, 2, 3)}
            row['swapAsOf'] = fwd['ratesAsOf']
        rows.append(row)
    last = calendar.monthrange(today.year, today.month)[1]
    return {
        'kind': 'exchange_rate_draft', 'version': 1,
        'targetMonth': f'{today:%Y-%m}',
        'validFrom': f'{today:%Y-%m}-01', 'validTo': f'{today:%Y-%m}-{last:02d}',
        'rateAsOf': as_of.isoformat(), 'source': SOURCE_NAME, 'sourceUrl': SOURCE_URL,
        'markupExport': settings['markupExport'], 'markupImport': settings['markupImport'],
        'createdAt': (now or datetime.now(JST)).isoformat(timespec='seconds'),
        'rates': rows,
    }


def write_json(path, data):
    """一時ファイルに書いてから置き換える（途中で失敗しても前のファイルは壊れない）"""
    p = Path(path)
    p.parent.mkdir(parents=True, exist_ok=True)
    tmp = p.with_name(p.name + '.tmp')
    try:
        tmp.write_text(json.dumps(data, ensure_ascii=False, indent=1), encoding='utf-8')
        os.replace(tmp, p)
    finally:
        if tmp.exists():
            try:
                tmp.unlink()
            except OSError:
                pass


def fetch_html(session=None):
    try:
        import requests
    except ImportError:
        raise ConfigError('requests が入っていません（pip install requests）')
    s = session or requests.Session()
    try:
        r = s.get(SOURCE_URL, timeout=TIMEOUT, headers={'User-Agent': 'Mozilla/5.0 (compatible; internal-rate-fetch)'})
    except Exception as e:
        raise FetchError(f'銀行ページに接続できませんでした（{type(e).__name__}）')
    if r.status_code != 200:
        raise FetchError(f'銀行ページの取得に失敗しました（HTTP {r.status_code}）')
    return decode_html(r.content)


# ---------------------------------------------------------------- 実行

def run(argv=None, now=None, fetch=fetch_html):
    ap = argparse.ArgumentParser(description='社内為替レートの下書きを作る')
    ap.add_argument('--shared-dir', default=os.environ.get('SHARED_MASTERS_DIR'), help='SharedMasters のフォルダ（省略時は環境変数 SHARED_MASTERS_DIR）')
    ap.add_argument('--settings', help='設定ファイル（省略時は <SharedMasters>/_exchange_rate/settings.json）')
    ap.add_argument('--out', help='下書きの出力先（省略時は <SharedMasters>/_exchange_rate/draft_YYYY-MM.json）')
    ap.add_argument('--html', help='保存した銀行ページの HTML で試す（通信しない）')
    ap.add_argument('--holidays', help='祝日の CSV（--first-business-day-only のとき必須）')
    ap.add_argument('--first-business-day-only', action='store_true', help='今日がその月の最初の営業日でなければ何もしない')
    ap.add_argument('--force', action='store_true', help='同じ月の下書きがあっても書き直す')
    ap.add_argument('--today', help='今日の日付を指定する（試すとき。YYYY-MM-DD）')
    a = ap.parse_args(argv)

    now = now or datetime.now(JST)
    today = date.fromisoformat(a.today) if a.today else now.date()

    if a.first_business_day_only:
        if not a.holidays:
            raise ConfigError('--first-business-day-only には --holidays（祝日の CSV）が必要です')
        hol = load_holidays(a.holidays)
        if not holidays_cover(hol, today.year):
            raise ConfigError(f'祝日のファイルに {today.year} 年の祝日がありません（新しい年の CSV に差し替えてください）')
        fbd = first_business_day(today.year, today.month, hol)
        if today != fbd:
            return 0, f'今日は対象日ではありません（{today:%Y-%m} の最初の営業日は {fbd:%m/%d}）'

    shared = Path(a.shared_dir) if a.shared_dir else None
    settings_path = a.settings or (shared.joinpath(*SETTINGS_REL) if shared else None)
    if not settings_path:
        raise ConfigError('--settings か --shared-dir（または環境変数 SHARED_MASTERS_DIR）を指定してください')
    settings = load_settings(settings_path)
    out_path = Path(a.out) if a.out else (shared.joinpath(*DRAFT_DIR_REL, f'draft_{today:%Y-%m}.json') if shared else None)
    if not out_path:
        raise ConfigError('--out か --shared-dir を指定してください')
    if out_path.exists() and not a.force:
        return 0, f'{today:%Y-%m} の下書きはもうあります（書き直すときは --force）'

    if a.html:
        p = Path(a.html)
        if not p.exists():
            raise ConfigError(f'HTML のファイルがありません: {p.name}')
        html = decode_html(p.read_bytes())
    else:
        html = fetch()
    draft = build_draft(html, settings, today, now)
    write_json(out_path, draft)
    summary = '、'.join(f'{r["currency"]} 輸出{r["exportRate"]:.2f}／輸入{r["importRate"]:.2f}' for r in draft['rates'])
    return 0, f'{draft["targetMonth"]} の下書きを作りました（{summary}）'


def main(argv=None):
    try:
        code, msg = run(argv)
    except ConfigError as e:
        code, msg = 2, f'設定の不備: {e}'
    except FetchError as e:
        code, msg = 1, f'取得できませんでした: {e}'
    except Exception as e:   # 想定外でも理由を1行で残す（中身の値は出さない）
        code, msg = 1, f'想定外の失敗: {type(e).__name__}'
    out(msg)
    return code


if __name__ == '__main__':
    sys.exit(main())
