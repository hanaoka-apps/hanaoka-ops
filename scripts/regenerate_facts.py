#!/usr/bin/env python3
"""
SharedMasters のCSVから dashboard_facts.json を自動生成・アップロード（最適化版）

GitHub Actions から毎日実行される想定。

入力 (SharedMasters):
  - dashboard_facts_history.json  ← 過去年度の事実データ（不変、prep_history で1回作成）
  - 売上明細出力.csv               ← 当期の売上（SMILEが毎日更新）
  - 受注明細出力.csv               ← 当期の受注（SMILEが毎日更新）
  - 目標_部門目標出力.csv          ← 部門別月次目標（RPAが毎日更新）
  - 目標_担当者目標出力.csv        ← 担当者別月次目標（RPAが毎日更新）

出力 (SharedMasters):
  - dashboard_facts.json (上書き)
    {
      "rows": [...],
      "order_rows": [...],
      "dept_monthly_targets": { "全社": {"202504": 200000000, ...}, ... },
      "rep_monthly_targets":  { "000067": {"202504": 4800000, ...}, ... },
      "build_meta": {...}
    }

環境変数:
  AZURE_TENANT_ID    - テナントID
  AZURE_CLIENT_ID    - アプリクライアントID
  AZURE_CLIENT_SECRET - クライアントシークレット
  SHARED_MASTERS_DIR - (任意) OneDrive同期済みの SharedMasters フォルダのパス。
                       設定するとGraph APIを使わず、このフォルダのCSVを直接読み、
                       JSONも同じフォルダに書き出す(アップロードはOneDrive同期に任せる)。
                       この場合 AZURE_* は不要。RPA用PCの監視スクリプトから使う。
"""
import os
import sys
import io
import csv
import json
import re
import time
import unicodedata
import requests
from datetime import datetime, timezone, timedelta

# ---------- 設定 ----------
LOCAL_DIR = os.environ.get('SHARED_MASTERS_DIR') or None
if LOCAL_DIR:
    TENANT_ID = CLIENT_ID = CLIENT_SECRET = None
else:
    TENANT_ID = os.environ['AZURE_TENANT_ID']
    CLIENT_ID = os.environ['AZURE_CLIENT_ID']
    CLIENT_SECRET = os.environ['AZURE_CLIENT_SECRET']

SITE_ID = "hanaokacorp.sharepoint.com,57813f25-8b28-40ac-affa-1e7d06d56802,eb428e92-6c63-46a9-a144-f6a2283a2f23"
DRIVE_ID = "b!JT-BVyiLrECv-h59BtVoApKOQutjbKlGoUT2oig6LyO5ej8pUQ4QQIYH904CzeZ8"

HISTORY_JSON = 'dashboard_facts_history.json'
INPUT_CSVS = {
    'sales_curr':   '売上明細出力.csv',
    'orders':       '受注明細出力.csv',
    'dept_targets': '目標_部門目標出力.csv',
    'rep_targets':  '目標_担当者目標出力.csv',
    # --- 営業訪問実績 (新設 2026-07) ---
    'daily_reports': 'daily_reports.csv',
    'web_logs':      'web_tracking_logs.csv',
    'web_readers':   'web_tracking_readers.csv',
}
OUTPUT_JSON = 'dashboard_facts.json'
# HANAOKA HUB の「会社の現在地」専用の軽量版。dashboard_facts.json と同じ形式・
# 同じ列位置のまま、直近の行とHUBが使う列だけに絞る(スマホで数MBを毎回
# 読み込ませないため)。
HUB_OUTPUT_JSON = 'hub_kpi_facts.json'
# HUBが当月・前月の集計に使う列 (ym, voucher_date, base, sales_div, item_nm,
# qty, amount, unit_price, kind, kikou)。それ以外は null にして列位置だけ残す。
# 6=小分類名 / 16=大分類名 / 18=品目コード は、朝礼 読み上げモードの「新製品関連」(特記新製品リストの
# キーで照合)に使う
HUB_KEEP_COLS = (0, 6, 7, 14, 15, 16, 18, 19, 20, 21, 22, 23, 27)
HUB_ROW_LEN = 28
# ビルド月の何か月前から残すか。HUBは当月と前月を見るので、月をまたいで
# ビルドが遅れても前月分が欠けないよう1か月余分に持つ。
HUB_WINDOW_MONTHS = 2

# 営業訪問実績で採用する 表示テンプレート
VISIT_TEMPLATE = '【営業・業務】訪問・来社・WEBMTG報告'


# ---------- 認証 ----------
def get_token():
    url = f"https://login.microsoftonline.com/{TENANT_ID}/oauth2/v2.0/token"
    data = {
        'grant_type': 'client_credentials',
        'client_id': CLIENT_ID,
        'client_secret': CLIENT_SECRET,
        'scope': 'https://graph.microsoft.com/.default',
    }
    r = requests.post(url, data=data, timeout=30)
    r.raise_for_status()
    return r.json()['access_token']


# ---------- Graph API ----------
def graph_get(token, path, retries=3):
    url = path if path.startswith('http') else f"https://graph.microsoft.com/v1.0{path}"
    last = None
    for i in range(retries):
        r = requests.get(url, headers={'Authorization': f'Bearer {token}'}, timeout=120)
        if r.ok: return r
        last = r
        if r.status_code in (429, 502, 503, 504):
            time.sleep(2 ** i); continue
        break
    last.raise_for_status()


def fetch_bytes(token, filename):
    if LOCAL_DIR:
        with open(os.path.join(LOCAL_DIR, filename), 'rb') as f:
            return f.read()
    enc_name = requests.utils.quote(filename, safe='')
    url = f"/drives/{DRIVE_ID}/root:/{enc_name}:/content"
    return graph_get(token, url).content


def download_json(token, filename):
    print(f"  📥 {filename} を取得中...", flush=True)
    return json.loads(fetch_bytes(token, filename))


def download_csv(token, filename):
    print(f"  📥 {filename} を取得中...", flush=True)
    raw = fetch_bytes(token, filename)
    text = None
    tried = []
    # Phase 1: 厳密デコード ＋ 文字化け率0.5%以下なら採用
    for enc in ('utf-8-sig', 'utf-8', 'shift_jis', 'cp932'):
        try:
            candidate = raw.decode(enc)
            bad = candidate.count('\ufffd')
            ratio = bad / max(len(candidate), 1)
            tried.append(f"{enc}:OK化け{bad}({ratio*100:.3f}%)")
            if ratio < 0.005:
                text = candidate
                print(f"     エンコーディング: {enc}" + (f" (化け文字 {bad}文字)" if bad else ""), flush=True)
                break
        except UnicodeDecodeError as e:
            tried.append(f"{enc}:UnicodeDecodeError@byte{e.start}")
            continue
    # Phase 2: 厳密失敗時は cp932(replace) でフォールバック
    if text is None:
        print(f"     [警告] 厳密判別失敗。試行: {tried}", flush=True)
        try:
            candidate = raw.decode('cp932', errors='replace')
            bad = candidate.count('\ufffd')
            ratio = bad / max(len(candidate), 1)
            print(f"     [フォールバック] cp932(replace): 不正バイト率 {ratio*100:.2f}% ({bad}/{len(candidate)})", flush=True)
            if ratio < 0.05:
                text = candidate
        except Exception as e:
            print(f"     [エラー] cp932(replace)失敗: {e}", flush=True)
    if text is None:
        raise RuntimeError(f"{filename} のエンコーディング判別失敗 (試行: {tried})")

    # === 区切り文字を自動検出 (CSV/TSV/セミコロン/パイプ対応) ===
    # 先頭4KBを使って判定
    sample = text[:4096]
    delim = None
    try:
        dialect = csv.Sniffer().sniff(sample, delimiters=',\t;|')
        delim = dialect.delimiter
    except csv.Error:
        # Sniffer 失敗時: 1行目に含まれる候補のうち最多のものを採用
        first_line = sample.split('\n')[0]
        counts = {d: first_line.count(d) for d in [',', '\t', ';', '|']}
        delim = max(counts, key=counts.get) if max(counts.values()) > 0 else ','
    delim_label = {',':'カンマ','\t':'タブ',';':'セミコロン','|':'パイプ'}.get(delim, repr(delim))
    print(f"     区切り文字: {delim_label}", flush=True)

    reader = csv.reader(io.StringIO(text), delimiter=delim)
    rows = list(reader)
    if not rows:
        raise RuntimeError(f"{filename} が空")
    print(f"     {len(rows) - 1} 行 / {len(rows[0])} 列")
    return rows[0], rows[1:]


def upload_json(token, filename, data):
    body = json.dumps(data, ensure_ascii=False, separators=(',', ':')).encode('utf-8')
    if LOCAL_DIR:
        print(f"  💾 {filename} を書き出し中... ({len(body) / 1024 / 1024:.2f} MB)", flush=True)
        # 書きかけのファイルをOneDriveが同期しないよう、一時ファイルに書いてから置き換える
        path = os.path.join(LOCAL_DIR, filename)
        tmp = path + '.tmp'
        with open(tmp, 'wb') as f:
            f.write(body)
        os.replace(tmp, path)
        return None
    enc_name = requests.utils.quote(filename, safe='')
    url = f"https://graph.microsoft.com/v1.0/drives/{DRIVE_ID}/root:/{enc_name}:/content"
    print(f"  📤 {filename} をアップロード中... ({len(body) / 1024 / 1024:.2f} MB)", flush=True)
    r = requests.put(url, headers={
        'Authorization': f'Bearer {token}',
        'Content-Type': 'application/json',
    }, data=body, timeout=300)
    r.raise_for_status()
    return r.json()


# ============================================================
# CSV型検証 (RPA命名ミス・人為差替え対策)
# ============================================================
def detect_csv_type(header):
    """先頭20列のヘッダ文字列を見て、CSVがどの種類かを判定して返す。
    返り値: "uriage"/"juchu"/"hachu"/"mokuhyo_bumon"/"mokuhyo_tanto"/"unknown"
    """
    cleaned = [str(h).replace('﻿', '').strip() for h in header[:20]]
    head_str = ",".join(cleaned)
    has_cust    = "得意先" in head_str
    has_supplier= ("仕入先" in head_str or "取引先" in head_str)
    # 売上明細・受注明細・発注明細
    is_uriage = ("伝票日付" in head_str and "明細区分" in head_str and has_cust)
    is_juchu  = (("受注日付" in head_str or "受注№" in head_str or "受注No" in head_str) and has_cust)
    is_hachu  = (("発注日付" in head_str or "発注№" in head_str or "発注No" in head_str) and has_supplier)
    # 目標CSV (部門/担当者)
    has_taisho_ym = "対象年月度" in head_str
    has_jun_uriage = "純売上金額" in head_str
    has_bumon_cd  = ("部門コード"  in head_str or "部門ｺｰﾄﾞ"  in head_str)
    has_tanto_cd  = ("担当者コード" in head_str or "担当者ｺｰﾄﾞ" in head_str)
    is_mokuhyo_bumon = (has_taisho_ym and has_jun_uriage and has_bumon_cd and "部門名" in head_str)
    is_mokuhyo_tanto = (has_taisho_ym and has_jun_uriage and has_tanto_cd and "担当者名" in head_str)
    # 優先順位
    if is_mokuhyo_bumon: return "mokuhyo_bumon"
    if is_mokuhyo_tanto: return "mokuhyo_tanto"
    if is_hachu and not (is_uriage or is_juchu): return "hachu"
    if is_juchu and not is_uriage:               return "juchu"
    if is_uriage:                                return "uriage"
    return "unknown"


def verify_csv_type(filename, header, expected_type):
    actual = detect_csv_type(header)
    type_label = {
        "uriage": "売上明細",
        "juchu":  "受注明細",
        "hachu":  "発注明細",
        "mokuhyo_bumon": "目標_部門目標",
        "mokuhyo_tanto": "目標_担当者目標",
        "unknown":"不明",
    }
    print(f"     型判定: {type_label.get(actual, actual)} (期待: {type_label.get(expected_type, expected_type)})", flush=True)
    if actual != expected_type:
        raise RuntimeError(
            f"❌ {filename} の中身が期待と違います!\n"
            f"   期待: {type_label.get(expected_type, expected_type)} ({expected_type})\n"
            f"   実際: {type_label.get(actual, actual)} ({actual})\n"
            f"   先頭ヘッダ20列: {','.join(str(h).strip() for h in header[:20])}\n"
            f"   → RPA出力ミスの可能性。SharedMasters の CSV を確認してください。\n"
            f"   → 安全のため処理を中断します（古い dashboard_facts.json は上書きされません）。"
        )


# ---------- 変換ヘルパー ----------
def find_idx(header, name, fallback=None):
    cleaned = [h.replace('﻿', '').strip() for h in header]
    if name in cleaned:
        return cleaned.index(name)
    return fallback


def find_first_idx(header, *names):
    """複数候補のヘッダ名を順に試し、最初にヒットしたindexを返す"""
    for name in names:
        i = find_idx(header, name)
        if i is not None:
            return i
    return None


def find_all_idx(header, name):
    """完全一致する全ての列indexをリストで返す"""
    cleaned = [h.replace('﻿', '').strip() for h in header]
    return [i for i, h in enumerate(cleaned) if h == name]


def find_partial_idx(header, keyword):
    """部分一致で最初にヒットしたindexを返す"""
    cleaned = [h.replace('﻿', '').strip() for h in header]
    for i, h in enumerate(cleaned):
        if keyword in h:
            return i
    return None


def find_partial_all_idx(header, keyword):
    """部分一致する全ての列indexをリストで返す"""
    cleaned = [h.replace('﻿', '').strip() for h in header]
    return [i for i, h in enumerate(cleaned) if keyword in h]


def pick_japanese_name_col(rows, candidates, sample_size=50):
    """候補列のうち、日本語文字を最も多く含む列indexを返す
    ID列(ad0xxxxxx形式)ではなく名前列(日本語)を優先するため
    """
    if not candidates:
        return None
    if len(candidates) == 1:
        return candidates[0]
    scores = {i: 0 for i in candidates}
    for row in rows[:sample_size]:
        for i in candidates:
            if i >= len(row):
                continue
            val = str(row[i] or '').strip()
            for c in val:
                # ひらがな・カタカナ・漢字
                if '぀' <= c <= 'ヿ' or '一' <= c <= '鿿':
                    scores[i] += 1
    # 全部0なら最後の列を選択（表示名は右側にあることが多い）
    if max(scores.values()) == 0:
        return candidates[-1]
    return max(scores, key=scores.get)


def to_float(s):
    try: return float(s)
    except (ValueError, TypeError): return 0.0

def to_int(s):
    try: return int(s)
    except (ValueError, TypeError): return 0

def normalize_zenkaku(s):
    if not s: return s
    return s.replace('ｿﾘｭｰｼｮﾝ', 'ソリューション')

def normalize_rep_code(s):
    """担当者コードを6桁0埋めに正規化（販売明細と整合させる）"""
    if not s: return ""
    s = str(s).strip()
    if not s: return ""
    # 数値のみなら6桁0埋め
    if s.isdigit():
        return s.zfill(6)
    return s

def fy_from_ym(ym):
    if not ym or ym < 100000:
        return 0
    y, m = ym // 100, ym % 100
    return y if m >= 4 else y - 1


# ---------- 売上明細変換 ----------
def transform_sales(header, rows):
    h = header
    idx = {
        'voucher_date': find_idx(h, '伝票日付'),
        'ym':           find_idx(h, '年月度'),
        'meisai_kbn':   find_idx(h, '明細区分'),
        'cust_cd':      find_idx(h, '得意先ｺｰﾄﾞ'),
        'cust_abbr':    find_idx(h, '得意先名略称'),
        'genre':        find_idx(h, '得意先ｼﾞｬﾝﾙ名'),
        'new_kind':     find_idx(h, '新規/掘起し名'),
        'sho_bunrui':   find_idx(h, '小分類名'),
        'deliver_cd':   find_idx(h, '納品先ｺｰﾄﾞ'),
        'deliver_nm':   find_idx(h, '納品先名'),
        'rep_cd':       find_idx(h, '担当者ｺｰﾄﾞ'),
        'rep_nm':       find_idx(h, '担当者名'),
        'bumon':        find_idx(h, '部門名'),
        'chu_bumon':    find_idx(h, '中部門名'),
        'sales_div':    find_idx(h, '売上営業/ｿﾘｭ名'),
        'base':         find_idx(h, '売上部門別名'),
        'dai_bunrui':   find_idx(h, '大分類名'),
        'chu_bunrui':   find_idx(h, '中分類名'),
        'item_cd':      find_idx(h, '品目ｺｰﾄﾞ'),
        'item_nm':      find_idx(h, '品目名'),
        'qty':          find_idx(h, '数量'),
        'amount':       find_idx(h, '金額'),
        'unit_price':   find_idx(h, '単価'),
        # 付加価値分析の「最低売価」は、集計値ではなく売上明細の同一行を
        # 表示する。ヘッダーは最新の売上明細CSVで確認済みの正式表記を使う。
        'sales_no':     find_idx(h, '売上№'),
        'remark1':      find_idx(h, '行摘要１'),
        'remark2':      find_idx(h, '行摘要２'),
        'order_no':     find_idx(h, '受注№'),
        'order_line':   find_idx(h, '受注行'),
        'return_type':  find_idx(h, '返品区分'),
    }
    missing = [k for k, v in idx.items() if v is None]
    if missing:
        raise RuntimeError(f"列が見つからない: {missing}")
    out = []
    for source_index, row in enumerate(rows):
        if len(row) < max(idx.values()) + 1: continue
        ym = to_int(row[idx['ym']])
        if ym == 0: continue
        fy = fy_from_ym(ym)
        sd_name = (row[idx['sales_div']] or '').strip()
        if '国内営業' in sd_name: sales_div = '国内営業部'
        elif 'ｿﾘｭｰｼｮﾝ' in sd_name: sales_div = 'ソリューション営業部'
        else: sales_div = ''
        if sales_div == '国内営業部': chu_bumon = '国内営業'
        elif sales_div == 'ソリューション営業部': chu_bumon = 'ｿﾘｭｰｼｮﾝ営業部'
        else: chu_bumon = (row[idx['chu_bumon']] or '').strip()
        base = normalize_zenkaku((row[idx['base']] or '').strip())
        meisai = to_int(row[idx['meisai_kbn']])
        kind = 2 if meisai == 2 else 1
        cust_abbr = row[idx['cust_abbr']]
        genre = row[idx['genre']]
        out.append([
            ym, fy,
            row[idx['cust_cd']], cust_abbr, genre,
            row[idx['new_kind']] or '',
            row[idx['sho_bunrui']] or '',
            row[idx['voucher_date']],
            row[idx['deliver_cd']], row[idx['deliver_nm']],
            row[idx['rep_cd']], row[idx['rep_nm']],
            row[idx['bumon']], chu_bumon, base, sales_div,
            row[idx['dai_bunrui']], row[idx['chu_bunrui']],
            row[idx['item_cd']], row[idx['item_nm']],
            to_float(row[idx['qty']]),
            to_float(row[idx['amount']]),
            to_float(row[idx['unit_price']]),
            kind,
            cust_abbr, genre, '',
            # 既存の27列は他のダッシュボードとの互換のため変更しない。
            # 末尾だけを追加し、付加価値分析が明細1行を復元できるようにする。
            row[idx['sales_no']] or '',
            row[idx['remark1']] or '',
            row[idx['remark2']] or '',
            row[idx['order_no']] or '',
            row[idx['order_line']] or '',
            row[idx['return_type']] or '',
            source_index,
        ])
    return out


# ---------- 受注明細変換 ----------
def transform_orders(header, rows):
    h = header
    idx = {
        'voucher_date': find_idx(h, '受注日付'),
        'ym':           find_idx(h, '年月度'),
        'cust_cd':      find_idx(h, '得意先ｺｰﾄﾞ'),
        'cust_abbr':    find_idx(h, '得意先名略称'),
        'genre':        find_idx(h, '得意先ｼﾞｬﾝﾙ名'),
        'new_kind':     find_idx(h, '新規/掘起し名'),
        'sho_bunrui':   find_idx(h, '小分類名'),
        'deliver_cd':   find_idx(h, '納品先ｺｰﾄﾞ'),
        'deliver_nm':   find_idx(h, '納品先名'),
        'rep_cd':       find_idx(h, '担当者ｺｰﾄﾞ'),
        'rep_nm':       find_idx(h, '担当者名'),
        'bumon':        find_idx(h, '部門名'),
        'chu_bumon':    find_idx(h, '中部門名'),
        'sales_div':    find_idx(h, '売上営業/ｿﾘｭ名'),
        'base':         find_idx(h, '売上部門別名'),
        'dai_bunrui':   find_idx(h, '大分類名'),
        'chu_bunrui':   find_idx(h, '中分類名'),
        'item_cd':      find_idx(h, '品目ｺｰﾄﾞ'),
        'item_nm':      find_idx(h, '品目名'),
        'qty':          find_idx(h, '数量'),
        'amount':       find_idx(h, '金額'),
        'unit_price':   find_idx(h, '単価'),
        'kikou':        find_idx(h, '納期'),
    }
    missing = [k for k, v in idx.items() if v is None]
    if missing:
        raise RuntimeError(
            f"列が見つからない (orders): {missing}\n"
            f"  ヘッダ実際 ({len(header)}列): {header}"
        )
    # 画面の「注残」判定用に、受注No(28)と売上状況=完納区分名(29)を末尾に足す（既存の列位置は変えない）
    no_idx = find_order_no_idx(h)
    st_idx, st_kind = find_order_status_idx(h)
    if st_idx is not None:
        ORDER_STATUS.clear()
        ORDER_STATUS.update({'kind': st_kind, 'col': str(h[st_idx]).strip()})
        print(f"     [orders] 売上状況の列: '{str(h[st_idx]).strip()}' ({st_kind})", flush=True)
    else:
        print("     [情報] 受注CSVに売上状況(完納区分・受注残数など)の列なし → 画面の「注残」は使えません", flush=True)
    if no_idx is None:
        print("     [警告] 受注No列が見つからない (受注No は空欄で出力)", flush=True)
    out = []
    for row in rows:
        if len(row) < max(idx.values()) + 1: continue
        ym = to_int(row[idx['ym']])
        if ym == 0: continue
        fy = fy_from_ym(ym)
        sd_name = (row[idx['sales_div']] or '').strip()
        if '国内営業' in sd_name: sales_div = '国内営業部'
        elif 'ｿﾘｭｰｼｮﾝ' in sd_name: sales_div = 'ソリューション営業部'
        else: sales_div = ''
        if sales_div == '国内営業部': chu_bumon = '国内営業'
        elif sales_div == 'ソリューション営業部': chu_bumon = 'ｿﾘｭｰｼｮﾝ営業部'
        else: chu_bumon = (row[idx['chu_bumon']] or '').strip()
        base = normalize_zenkaku((row[idx['base']] or '').strip())
        cust_abbr = row[idx['cust_abbr']]
        genre = row[idx['genre']]
        out.append([
            ym, fy,
            row[idx['cust_cd']], cust_abbr, genre,
            row[idx['new_kind']] or '',
            row[idx['sho_bunrui']] or '',
            row[idx['voucher_date']],
            row[idx['deliver_cd']], row[idx['deliver_nm']],
            row[idx['rep_cd']], row[idx['rep_nm']],
            row[idx['bumon']], chu_bumon, base, sales_div,
            row[idx['dai_bunrui']], row[idx['chu_bunrui']],
            row[idx['item_cd']], row[idx['item_nm']],
            to_float(row[idx['qty']]),
            to_float(row[idx['amount']]),
            to_float(row[idx['unit_price']]),
            1,
            cust_abbr, genre, '',
            row[idx['kikou']] or '',  # index 27: 納期(納品予定日)。年月度は受注時点で
            # 固定されるが納期は後から何度も変更されるため、月次の累計集計は
            # こちらを使う必要がある(ダッシュボードの受注集計ロジック側で使用)。
            str(row[no_idx] or '').strip() if (no_idx is not None and no_idx < len(row)) else '',   # index 28: 受注No
            str(row[st_idx] or '').strip() if (st_idx is not None and st_idx < len(row)) else '',   # index 29: 売上状況(完納区分名など)
        ])
    return out


# ---------- 受注の 受注No・売上状況(完納区分) の列探し ----------
ORDER_STATUS = {}   # 売上状況に使った列 (build_meta.order_status。画面が「注残」を判定するのに使う)


def _nfkc_headers(header):
    return [unicodedata.normalize('NFKC', str(h).replace('\ufeff', '')).strip() for h in header]


def find_order_no_idx(header):
    """受注明細CSVの「受注№」列の位置。見つからなければ None（受注Noは空欄で出す）"""
    cleaned = _nfkc_headers(header)
    for name in ['受注№', '受注No', '受注NO', '受注No.', '受注番号', '受注伝票№', '受注伝票No', '受注伝票番号']:
        n = unicodedata.normalize('NFKC', name)
        if n in cleaned:
            return cleaned.index(n)
    return None


def find_order_status_idx(header):
    """受注明細CSVで「出荷済みか・注残か」を判定できる列を探す。
    1) 完納区分名（「完納」= 出荷済み・空 = 注残・「取消」= 取消）  2) 受注残数・残数量（数値, 0以下=出荷済み）
    3) そのほかの完了/出荷済みなどの区分。見つからなければ (None, None)"""
    cleaned = _nfkc_headers(header)
    for i, h in enumerate(cleaned):
        if h == '完納区分名':
            return i, 'flag'
    for i, h in enumerate(cleaned):
        if '残' in h and ('数' in h or '量' in h) and '金額' not in h:
            return i, 'remain'
    for i, h in enumerate(cleaned):
        if any(k in h for k in ['完了区分', '完納区分', '完納', '売上済', '売上区分', '出荷済', '出荷区分', '納品済', '受注状況', '状態', 'ステータス']):
            return i, 'flag'
    return None, None


# ---------- 目標_部門目標 変換 ----------
def transform_dept_targets(header, rows):
    """部門目標CSV を {部門名: {年月: 金額}, ...} に変換
    F列「変更後純売上」を採用（変更なしの時は D=F、変更時は F が現行目標）
    """
    h = header
    # 列名は半角カナ・全角カナ両対応
    idx = {
        'bumon_cd':   find_idx(h, '部門コード') if find_idx(h, '部門コード') is not None else find_idx(h, '部門ｺｰﾄﾞ'),
        'bumon_nm':   find_idx(h, '部門名'),
        'ym':         find_idx(h, '対象年月度'),
        'orig_amt':   find_idx(h, '純売上金額'),
        'cur_amt':    find_idx(h, '変更後純売上金額') if find_idx(h, '変更後純売上金額') is not None else find_idx(h, '変更後純売上'),
    }
    missing = [k for k, v in idx.items() if v is None]
    if missing:
        raise RuntimeError(f"列が見つからない (dept_targets): {missing}")
    out = {}
    for row in rows:
        if len(row) < max(idx.values()) + 1: continue
        ym = to_int(row[idx['ym']])
        if ym == 0: continue
        scope = (row[idx['bumon_nm']] or '').strip()
        scope = normalize_zenkaku(scope)
        if not scope: continue
        # F列 変更後 を優先、空なら D列 純売上
        cur = to_float(row[idx['cur_amt']])
        orig = to_float(row[idx['orig_amt']])
        amount = cur if cur > 0 else orig
        if scope not in out: out[scope] = {}
        out[scope][str(ym)] = amount
    return out


# ---------- 目標_担当者目標 変換 ----------
def transform_rep_targets(header, rows):
    """担当者目標CSV を {担当者コード(6桁0埋め): {年月: 金額}, ...} に変換"""
    h = header
    # 列名は半角カナ・全角カナ両対応
    idx = {
        'rep_cd':     find_idx(h, '担当者コード') if find_idx(h, '担当者コード') is not None else find_idx(h, '担当者ｺｰﾄﾞ'),
        'rep_nm':     find_idx(h, '担当者名'),
        'ym':         find_idx(h, '対象年月度'),
        'orig_amt':   find_idx(h, '純売上金額'),
        'cur_amt':    find_idx(h, '変更後純売上金額') if find_idx(h, '変更後純売上金額') is not None else find_idx(h, '変更後純売上'),
    }
    missing = [k for k, v in idx.items() if v is None]
    if missing:
        raise RuntimeError(f"列が見つからない (rep_targets): {missing}")
    out = {}
    for row in rows:
        if len(row) < max(idx.values()) + 1: continue
        ym = to_int(row[idx['ym']])
        if ym == 0: continue
        rep_cd = normalize_rep_code(row[idx['rep_cd']])
        if not rep_cd: continue
        cur = to_float(row[idx['cur_amt']])
        orig = to_float(row[idx['orig_amt']])
        amount = cur if cur > 0 else orig
        if rep_cd not in out: out[rep_cd] = {}
        out[rep_cd][str(ym)] = amount
    return out


# ============================================================
# 営業訪問実績: daily_reports.csv
# ============================================================
def transform_daily_reports(header, rows):
    """daily_reports.csv を営業訪問実績用のコンパクトな配列に変換
    出力: [id, 会社名, 会社ID, 相手先担当者, 相手先担当者ID,
           対応日時開始, 対応日時終了, 主な商材, 営業担当者(表示名),
           社内同席者, 対応内容, CheckList, ルート営業, 訪問種別, ルート工場]
    フィルタ: 表示テンプレート == VISIT_TEMPLATE
    """
    h = header

    # 表示テンプレート列（フィルタ用）
    template_idx = find_first_idx(h, '表示テンプレート', '表示テンプレート名')

    # 営業担当者列: 複数存在する可能性あり (所属/ID/表示名)
    tanto_candidates = find_all_idx(h, '営業担当者')
    if not tanto_candidates:
        # 部分一致で拾う
        tanto_candidates = find_partial_all_idx(h, '営業担当')

    # 相手先担当者列
    aite_candidates = find_all_idx(h, '相手先担当者')
    if not aite_candidates:
        aite_candidates = find_all_idx(h, '相手先担当者(リード)')
    if not aite_candidates:
        aite_candidates = find_partial_all_idx(h, '相手先担当')

    # ルート(営業) / ルート(工場)
    # 「ルート(営)」「ルート(営業)」など表記ゆれ対応
    route_ei_idx = find_first_idx(h, 'ルート(営業)', 'ルート(営)', 'ルート（営業）', 'ルート（営）')
    if route_ei_idx is None:
        for i, hh in enumerate([c.replace('﻿', '').strip() for c in h]):
            if 'ルート' in hh and ('営' in hh) and '工場' not in hh:
                route_ei_idx = i
                break

    route_koujou_idx = find_first_idx(h, 'ルート(工場)', 'ルート（工場）')
    if route_koujou_idx is None:
        for i, hh in enumerate([c.replace('﻿', '').strip() for c in h]):
            if 'ルート' in hh and '工場' in hh:
                route_koujou_idx = i
                break

    # 訪問種別
    houmon_idx = find_first_idx(h, '訪問種別')

    # 商材(複数チェック) 列 - AL列 相当
    # 「主な商材」(I列) とは別の、複数選択チェックボックスの列
    main_shozai_idx = find_first_idx(h, '主な商材')
    shozai_multi_idx = None
    # まず完全一致で '商材' 単独の列を探す
    all_shozai = find_partial_all_idx(h, '商材')
    for i in all_shozai:
        if i == main_shozai_idx:
            continue  # 主な商材は除外
        hdr = str(h[i]).replace('﻿', '').strip()
        # ヘッダが '商材' か、'商材(...)' 系ならOK
        if hdr == '商材' or hdr.startswith('商材(') or hdr.startswith('商材（'):
            shozai_multi_idx = i
            break
    # 上記で見つからなければ 商材 を含む最初の列 (主な商材以外)
    if shozai_multi_idx is None:
        for i in all_shozai:
            if i != main_shozai_idx:
                shozai_multi_idx = i
                break
    if shozai_multi_idx is not None:
        print(f"     [商材(複数)] 採用列{shozai_multi_idx}: '{str(h[shozai_multi_idx]).strip()}'", flush=True)
    else:
        print(f"     [警告] 商材(複数選択)列が見つからない", flush=True)

    # Check List 列 (表記ゆれ・全半角括弧・別名対応)
    checklist_idx = None
    checklist_candidates_exact = [
        'Check List（次回確認事項）', 'Check List(次回確認事項)',
        'CheckList（次回確認事項）', 'CheckList(次回確認事項)',
        'チェックリスト（次回確認事項）', 'チェックリスト(次回確認事項)',
        'Check List', 'CheckList', 'チェックリスト',
        '次回確認事項', '次回確認', 'ToDo', 'TODO', 'Todo', 'todo',
    ]
    for cand in checklist_candidates_exact:
        i = find_idx(h, cand)
        if i is not None:
            checklist_idx = i
            break
    # 部分一致フォールバック
    if checklist_idx is None:
        for kw in ['Check List', 'CheckList', 'チェックリスト', '次回確認事項', 'ToDo', 'TODO']:
            i = find_partial_idx(h, kw)
            if i is not None:
                checklist_idx = i
                print(f"     [checklist] 部分一致で発見: '{kw}' → 列{i} ('{h[i]}')", flush=True)
                break
    if checklist_idx is not None:
        print(f"     [checklist] 採用列{checklist_idx}: '{h[checklist_idx].strip()}'", flush=True)
    else:
        print(f"     [警告] Check List列が見つからない (先頭ヘッダ抜粋: {[str(x).strip() for x in h[:30]]})", flush=True)

    idx = {
        'id':          find_first_idx(h, 'id', 'ID', 'Id'),
        'title':       find_first_idx(h, '題名', 'タイトル'),
        'company_nm':  find_first_idx(h, '会社名'),
        'company_id':  find_first_idx(h, '会社ID', '会社Id'),
        'start':       find_first_idx(h, '対応日時 開始', '対応日時開始', '対応日時_開始'),
        'end':         find_first_idx(h, '対応日時 終了', '対応日時終了', '対応日時_終了'),
        'shozai':      find_first_idx(h, '主な商材'),
        'douseki':     find_first_idx(h, '社内同席者'),
        'content':     find_first_idx(h, '対応内容'),
        'template':    template_idx,
        'checklist':   checklist_idx,  # ← 上書き
        'route_ei':    route_ei_idx,
        'route_koujou':route_koujou_idx,
        'houmon':      houmon_idx,
        'shozai_multi':shozai_multi_idx,
    }

    # 開始日必須
    if idx['start'] is None:
        raise RuntimeError(f"daily_reports: 対応日時 開始 列が見つからない。ヘッダ先頭20列: {header[:20]}")
    if template_idx is None:
        print(f"     [警告] daily_reports: 表示テンプレート列が見つからないためフィルタなし", flush=True)

    # 営業担当者: 日本語名が入っている列を選択
    tanto_idx = pick_japanese_name_col(rows, tanto_candidates) if tanto_candidates else None
    # 相手先担当者: 日本語名が入っている列を選択
    aite_idx = pick_japanese_name_col(rows, aite_candidates) if aite_candidates else None

    print(f"     daily_reports 列決定: 営業担当者={tanto_idx} 相手先担当者={aite_idx} "
          f"訪問種別={houmon_idx} ルート営業={route_ei_idx} ルート工場={route_koujou_idx}", flush=True)

    out = []
    filtered_count = 0
    kept_count = 0
    for row in rows:
        # 表示テンプレートフィルタ
        if template_idx is not None:
            tmpl = str(row[template_idx] or '').strip() if template_idx < len(row) else ''
            if tmpl != VISIT_TEMPLATE:
                filtered_count += 1
                continue

        def g(i):
            if i is None or i >= len(row):
                return ''
            return str(row[i] or '').strip()

        start = g(idx['start'])
        if not start:
            continue  # 開始日なしはスキップ

        out.append([
            g(idx['id']),               # 0: id
            g(idx['company_nm']),       # 1: 会社名
            g(idx['company_id']),       # 2: 会社ID
            g(aite_idx),                # 3: 相手先担当者(表示名)
            '',                         # 4: 相手先担当者ID (今回不使用、将来拡張用)
            start,                      # 5: 対応日時開始
            g(idx['end']),              # 6: 対応日時終了
            g(idx['shozai']),           # 7: 主な商材
            g(tanto_idx),               # 8: 営業担当者(表示名)
            g(idx['douseki']),          # 9: 社内同席者
            g(idx['content']),          # 10: 対応内容
            g(idx['checklist']),        # 11: Check List
            g(idx['route_ei']),         # 12: ルート(営業)
            g(idx['houmon']),           # 13: 訪問種別
            g(idx['route_koujou']),     # 14: ルート(工場)
            g(idx['shozai_multi']),     # 15: 商材(複数選択) - AL列
        ])
        kept_count += 1
    print(f"     daily_reports 抽出: {kept_count}件 (テンプレフィルタ除外 {filtered_count}件)", flush=True)
    return out


# ============================================================
# 営業訪問実績: web_tracking_logs.csv
# ============================================================
def transform_web_logs(header, rows):
    """HP閲覧ログを配列化
    出力: [リードID, 日付, 氏名, 会社名, 部署, 役職, 都道府県,
           重要顧客, エンドユーザ, 販売店, 営業担当者,
           ページタイトル, URL, 滞在時間]
    """
    h = header
    idx = {
        'lead_id':   find_first_idx(h, 'リードID', 'リードId', 'Lead ID', 'LeadID'),
        'date':      find_first_idx(h, '日付', 'Date'),
        'name':      find_first_idx(h, '氏名'),
        'company':   find_first_idx(h, '会社名'),
        'busho':     find_first_idx(h, '部署'),
        'yakushoku': find_first_idx(h, '役職'),
        'todofuken': find_first_idx(h, '都道府県'),
        'juuyou':    find_first_idx(h, '重要顧客'),
        'endyu':     find_first_idx(h, 'エンドユーザー', 'エンドユーザ'),
        'hanbai':    find_first_idx(h, '販売店'),
        'tanto':     find_first_idx(h, '営業担当者'),
        'page':      find_first_idx(h, 'ページタイトル', 'ページ'),
        'url':       find_first_idx(h, 'URL', 'url'),
        'taizai':    find_first_idx(h, '滞在時間'),
    }
    out = []
    for row in rows:
        def g(i):
            if i is None or i >= len(row):
                return ''
            return str(row[i] or '').strip()
        date = g(idx['date'])
        if not date:
            continue
        out.append([
            g(idx['lead_id']),
            date,
            g(idx['name']),
            g(idx['company']),
            g(idx['busho']),
            g(idx['yakushoku']),
            g(idx['todofuken']),
            g(idx['juuyou']),
            g(idx['endyu']),
            g(idx['hanbai']),
            g(idx['tanto']),
            g(idx['page']),
            g(idx['url']),
            g(idx['taizai']),
        ])
    return out


# ============================================================
# 営業訪問実績: web_tracking_readers.csv
# ============================================================
def transform_web_readers(header, rows):
    """HP閲覧者集計を配列化
    出力: [リードID, 氏名, 会社名, 部署, 役職, 都道府県,
           重要顧客, エンドユーザ, 販売店, 営業担当者,
           アクション数, 最終閲覧日]
    """
    h = header
    idx = {
        'lead_id':   find_first_idx(h, 'リードID', 'リードId', 'Lead ID', 'LeadID'),
        'name':      find_first_idx(h, '氏名'),
        'company':   find_first_idx(h, '会社名'),
        'busho':     find_first_idx(h, '部署'),
        'yakushoku': find_first_idx(h, '役職'),
        'todofuken': find_first_idx(h, '都道府県'),
        'juuyou':    find_first_idx(h, '重要顧客'),
        'endyu':     find_first_idx(h, 'エンドユーザー', 'エンドユーザ'),
        'hanbai':    find_first_idx(h, '販売店'),
        'tanto':     find_first_idx(h, '営業担当者'),
        'action':    find_first_idx(h, 'アクション数', 'アクション'),
        'last_view': find_first_idx(h, '最終閲覧日', '最終アクセス日'),
    }
    out = []
    for row in rows:
        def g(i):
            if i is None or i >= len(row):
                return ''
            return str(row[i] or '').strip()
        lead_id = g(idx['lead_id'])
        if not lead_id:
            continue
        # アクション数は数値化
        action_raw = g(idx['action'])
        try:
            action_num = int(float(action_raw)) if action_raw else 0
        except (ValueError, TypeError):
            action_num = 0
        out.append([
            lead_id,
            g(idx['name']),
            g(idx['company']),
            g(idx['busho']),
            g(idx['yakushoku']),
            g(idx['todofuken']),
            g(idx['juuyou']),
            g(idx['endyu']),
            g(idx['hanbai']),
            g(idx['tanto']),
            action_num,
            g(idx['last_view']),
        ])
    return out


# ---------- HUB用 軽量ファクト ----------
def date_ym(raw):
    """伝票日付・納期の表記ゆれ（"26/09/03" "2026/09/03" "2026-09-03" "20260903"）
    から年月(YYYYMM)を返す。HUB側の parseVoucherDay と同じ判定。読めなければ0。"""
    s = str(raw or '').strip()
    m = re.match(r'^(\d{2,4})[/\-](\d{1,2})[/\-](\d{1,2})', s)
    if not m:
        m = re.match(r'^(\d{4})(\d{2})(\d{2})$', s)
    if not m:
        return 0
    y = int(m.group(1))
    if y < 100:
        y += 2000
    return y * 100 + int(m.group(2))


def build_hub_kpi_facts(rows, orders, dept_targets, build_date):
    """dashboard_facts.json から HUB の「会社の現在地」に要る分だけを抜き出す。

    年月度・伝票日付・納期のどれかが窓の開始月以降なら残す（受注は納期で
    月を判定し、「当日」は最新の伝票日付で決めるため、3つとも見る）。"""
    y, m = build_date.year, build_date.month - HUB_WINDOW_MONTHS
    while m < 1:
        y, m = y - 1, m + 12
    start_ym = y * 100 + m

    def slim(r):
        out = [None] * HUB_ROW_LEN
        for i in HUB_KEEP_COLS:
            if i < len(r):
                out[i] = r[i]
        return out

    def recent(r, kikou=False):
        if to_int(r[0]) >= start_ym or date_ym(r[7]) >= start_ym:
            return True
        return kikou and len(r) > 27 and date_ym(r[27]) >= start_ym

    return {
        'rows': [slim(r) for r in rows if recent(r)],
        'order_rows': [slim(r) for r in orders if recent(r, kikou=True)],
        'dept_monthly_targets': dept_targets,
        'build_meta': {
            'window_start_ym': start_ym,
            'keep_cols': list(HUB_KEEP_COLS),
            'updated_at': build_date.isoformat(),
        },
    }


# ---------- メイン ----------
def main():
    started = time.time()
    jst = timezone(timedelta(hours=9))
    print(f"🚀 開始 [{datetime.now(jst).strftime('%Y-%m-%d %H:%M:%S JST')}]", flush=True)

    if LOCAL_DIR:
        print(f"\n📁 ローカルの SharedMasters を使用: {LOCAL_DIR}", flush=True)
        token = None
    else:
        print("\n🔑 アクセストークン取得中...", flush=True)
        token = get_token()

    print("\n📥 履歴データ取得...", flush=True)
    history = download_json(token, HISTORY_JSON)
    history_rows = history.get('rows', [])
    print(f"  履歴 rows: {len(history_rows):,}件 (FY {history.get('build_meta', {}).get('historical_fy_max', '?')} まで)")

    print("\n📥 当期 CSV ダウンロード & 型検証...", flush=True)
    h_curr, r_curr = download_csv(token, INPUT_CSVS['sales_curr'])
    verify_csv_type(INPUT_CSVS['sales_curr'], h_curr, "uriage")
    h_ord, r_ord = download_csv(token, INPUT_CSVS['orders'])
    verify_csv_type(INPUT_CSVS['orders'], h_ord, "juchu")
    h_dt, r_dt = download_csv(token, INPUT_CSVS['dept_targets'])
    verify_csv_type(INPUT_CSVS['dept_targets'], h_dt, "mokuhyo_bumon")
    h_rt, r_rt = download_csv(token, INPUT_CSVS['rep_targets'])
    verify_csv_type(INPUT_CSVS['rep_targets'], h_rt, "mokuhyo_tanto")

    print("\n🔧 当期データ変換中...", flush=True)
    sales_curr = transform_sales(h_curr, r_curr)
    print(f"  当期売上: {len(sales_curr):,}件")
    try:
        orders = transform_orders(h_ord, r_ord)
        print(f"  当期受注: {len(orders):,}件")
    except Exception as e:
        print(f"  ⚠️ 受注明細処理エラー: {e}", flush=True)
        print(f"  → 受注データは空として続行（売上ダッシュボードは動作可能）", flush=True)
        orders = []

    print("\n🎯 目標データ変換中...", flush=True)
    dept_targets = transform_dept_targets(h_dt, r_dt)
    rep_targets = transform_rep_targets(h_rt, r_rt)
    dept_total_keys = sum(len(v) for v in dept_targets.values())
    rep_total_keys  = sum(len(v) for v in rep_targets.values())
    print(f"  部門目標: {len(dept_targets)} 部門 / {dept_total_keys} レコード")
    print(f"  担当者目標: {len(rep_targets)} 担当者 / {rep_total_keys} レコード")

    # --- 営業訪問実績用CSV (新設 2026-07) ---
    daily_reports = []
    web_logs = []
    web_readers = []
    print("\n📥 営業訪問実績CSV取り込み...", flush=True)
    try:
        h_dr, r_dr = download_csv(token, INPUT_CSVS['daily_reports'])
        daily_reports = transform_daily_reports(h_dr, r_dr)
        print(f"  訪問報告: {len(daily_reports):,}件")
    except Exception as e:
        print(f"  ⚠️ daily_reports.csv 処理エラー: {e}", flush=True)
        print(f"  → 訪問報告は空として続行", flush=True)
    try:
        h_wl, r_wl = download_csv(token, INPUT_CSVS['web_logs'])
        web_logs = transform_web_logs(h_wl, r_wl)
        print(f"  HP閲覧ログ: {len(web_logs):,}件")
    except Exception as e:
        print(f"  ⚠️ web_tracking_logs.csv 処理エラー: {e}", flush=True)
        print(f"  → HP閲覧ログは空として続行", flush=True)
    try:
        h_wr, r_wr = download_csv(token, INPUT_CSVS['web_readers'])
        web_readers = transform_web_readers(h_wr, r_wr)
        print(f"  HP閲覧者: {len(web_readers):,}件")
    except Exception as e:
        print(f"  ⚠️ web_tracking_readers.csv 処理エラー: {e}", flush=True)
        print(f"  → HP閲覧者は空として続行", flush=True)

    # マージ
    rows = history_rows + sales_curr
    yms = [r[0] for r in rows if r[0]]
    facts = {
        'rows': rows,
        'order_rows': orders,
        'dept_monthly_targets': dept_targets,
        'rep_monthly_targets':  rep_targets,
        'build_meta': {
            'sales_count': len(rows),
            'orders_count': len(orders),
            'dept_targets_count': dept_total_keys,
            'rep_targets_count':  rep_total_keys,
            'daily_reports_count': len(daily_reports),
            'web_logs_count':      len(web_logs),
            'web_readers_count':   len(web_readers),
            'ym_min': min(yms) if yms else 0,
            'ym_max': max(yms) if yms else 0,
            'history_count': len(history_rows),
            'current_count': len(sales_curr),
            'order_status': dict(ORDER_STATUS) or None,   # 画面の「注残」判定に使う列（受注行の29列目）
            'updated_at': datetime.now(jst).isoformat(),
        }
    }

    print(f"\n📊 集計:")
    print(f"  rows total: {len(rows):,} (履歴 {len(history_rows):,} + 当期 {len(sales_curr):,})")
    print(f"  order_rows: {len(orders):,}")
    print(f"  dept_monthly_targets: {dept_total_keys:,} keys")
    print(f"  rep_monthly_targets:  {rep_total_keys:,} keys")
    print(f"  daily_reports (訪問):  {len(daily_reports):,}件")
    print(f"  web_logs (HP閲覧):     {len(web_logs):,}件")
    print(f"  web_readers (HP閲覧者):{len(web_readers):,}件")
    print(f"  ym range:   {facts['build_meta']['ym_min']} 〜 {facts['build_meta']['ym_max']}")

    # === 訪問実績を別ファイルにアップロード (ログイン高速化のため分離) ===
    visits_facts = {
        'daily_reports': daily_reports,
        'web_logs':      web_logs,
        'web_readers':   web_readers,
        'build_meta': facts['build_meta'],
    }
    print(f"\n📤 dashboard_visits.json をアップロード...", flush=True)
    upload_json(token, 'dashboard_visits.json', visits_facts)

    print(f"\n📤 dashboard_facts.json をアップロード...", flush=True)
    upload_json(token, OUTPUT_JSON, facts)

    # 本体と中身がずれないよう、本体のアップロード成功後に出す
    hub_facts = build_hub_kpi_facts(rows, orders, dept_targets, datetime.fromisoformat(facts['build_meta']['updated_at']))
    print(f"\n📤 {HUB_OUTPUT_JSON} をアップロード... "
          f"(売上 {len(hub_facts['rows']):,}件 / 受注 {len(hub_facts['order_rows']):,}件, "
          f"{hub_facts['build_meta']['window_start_ym']} 以降)", flush=True)
    upload_json(token, HUB_OUTPUT_JSON, hub_facts)

    elapsed = time.time() - started
    print(f"\n✅ 完了 ({elapsed:.1f}秒)", flush=True)


if __name__ == '__main__':
    try:
        main()
    except Exception as e:
        print(f"\n❌ エラー: {e}", file=sys.stderr)
        import traceback
        traceback.print_exc()
        sys.exit(1)
