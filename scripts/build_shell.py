#!/usr/bin/env python3
"""FUJIN 統合シェルHTML生成 (白ヘッダ版 / テンプレート方式)

2026-06-10 改修:
  これまで build_shell.py は HTML を Python 内の文字列で組み立てていたが、
  雅さんが 2026-05-31〜06-02 に作り込んだ「白コンパクトヘッダ版」(山リスト追加・
  Tablerアイコン・逆引き検証一時非公開・最終更新ホバー툴팁・戻るボタン) が
  git履歴(fujin/FUJIN.html @ 1a6e8ef)にしか残っておらず、日次ビルドの旧版build_shell.py
  (青verbose・4タブ)が毎朝それを上書きしていた。
  → 白版 FUJIN.html を scripts/fujin_shell.template.html としてテンプレ化し、
    日付プレースホルダだけ差し込んで出力する方式に変更。これで日次ビルドが
    白版を出し続ける。HTML本体(タブ構成・デザイン)はテンプレ側を編集すればよい。

  ヘッダーの日付（2026-12-01〜 HTML には埋め込まず data/fujin_build_meta.json に書く）:
    lastUpdate  最終更新 (MM-DD)
    dataBasis   データ基準日 (未確定_購買手配データ.csv mtime)
    stockBasis  現在庫基準日 (有効在庫一覧表.csv / _stock_mtime.txt)
    genTime     統合版生成 (このビルド時刻)
  画面（テンプレの _loadBuildMeta）が SharePoint の fujin_build_meta.json を読んで表示する。
"""
from __future__ import annotations
from pathlib import Path
from datetime import datetime, date

# GitHub Actions のコンピューターの時計は世界標準時。日付・時刻は日本時間で作る（2026-12-01）。
# 世界標準時のままだと、ヘッダーの「データ基準日」「統合版生成」が9時間前の時刻になっていた。
# （手元の Windows はもともと日本時間なので何もしない）
# Windows では TZ に "Asia/Tokyo" を入れると読めずに世界標準時になってしまうので、
# tzset がある Linux（Actions）のときだけ入れる（2026-12-09。RPA専用機でビルドするようになって分かった）
import os as _os, time as _time
if hasattr(_time, "tzset"):
    _os.environ["TZ"] = "Asia/Tokyo"
    _time.tzset()

ROOT = Path(__file__).resolve().parent
if ROOT.name == "scripts":
    ROOT = ROOT.parent

TEMPLATE_PATH = ROOT / "scripts" / "fujin_shell.template.html"

# ---- データ基準日: OneDrive直読 → data/ → 今日 の順で解決 ----
# (=「未確定_購買手配データ.csv」の更新時刻。SMILE→SharedMastersのRPA出力鮮度を表す。)
_shared_candidates = [
    Path.home() / "Library/CloudStorage/OneDrive-花岡車輌株式会社/花岡車輌 - SharedMasters",
    ROOT / "data",  # GitHub Actions フォールバック
]
SHARED = next((p for p in _shared_candidates if p.exists()), ROOT / "data")
shared_csv = SHARED / "未確定_購買手配データ.csv"
data_csv = ROOT / "data" / "未確定_購買手配データ.csv"
data_basis_full = ""
for _p in [shared_csv, data_csv]:
    if _p.exists():
        _dt = datetime.fromtimestamp(_p.stat().st_mtime)
        data_basis_full = _dt.strftime("%Y-%m-%d %H:%M")
        break
else:
    data_basis_full = date.today().isoformat()

# ---- 現在庫基準日: GitHub Actions では download_shared_masters.py が保存した
# data/_stock_mtime.txt（SharePoint の lastModifiedDateTime JST）を優先。
# ローカル実行時は 有効在庫一覧表.csv の mtime を直接使用。----
_stock_mtime_file = ROOT / "data" / "_stock_mtime.txt"
_stock_csv_shared = SHARED / "有効在庫一覧表.csv"
stock_basis_full = ""
if _stock_mtime_file.exists():
    _s = _stock_mtime_file.read_text(encoding="utf-8").strip()
    if _s:
        stock_basis_full = _s
elif _stock_csv_shared.exists():
    _sdt = datetime.fromtimestamp(_stock_csv_shared.stat().st_mtime)
    stock_basis_full = _sdt.strftime("%Y-%m-%d %H:%M")
if not stock_basis_full:
    stock_basis_full = "—"

# ---- ビルド時刻 ----
_now_dt = datetime.now()
now = _now_dt.strftime("%Y-%m-%d %H:%M")
last_update = _now_dt.strftime("%m-%d")  # 「最終更新 MM-DD」表記用

# ---- テンプレ読込 → 日付差込 → 出力 ----
if not TEMPLATE_PATH.exists():
    raise SystemExit(f"[ERROR] テンプレートが見つかりません: {TEMPLATE_PATH}")

html = TEMPLATE_PATH.read_text(encoding="utf-8")
# 2026-12-01: 日付は HTML に埋め込まない（埋め込むとビルドのたびに fujin/FUJIN.html が変わって
# main に書き込みが入り、新しい公開先の「main の変更はすべて PR」の検査で公開が止まるため）。
# data/fujin_build_meta.json に書き、upload_fujin_data.py が SharePoint に置く。画面は開いたときに読む。
# 古いテンプレの印が残っていても日付が入らないよう、念のため「—」にする。
html = (
    html.replace("__LAST_UPDATE__", "—")
        .replace("__DATA_BASIS__", "—")
        .replace("__STOCK_BASIS__", "—")
        .replace("__GEN_TIME__", "—")
)

out_path = ROOT / "FUJIN.html"
out_path.write_text(html, encoding="utf-8")
print(f"出力: {out_path}")
print(f"テンプレ: {TEMPLATE_PATH.name} ({len(html):,} chars)")

import json as _json
_meta_path = ROOT / "data" / "fujin_build_meta.json"
_meta_path.parent.mkdir(parents=True, exist_ok=True)
# 当日入力率の「ひと目でわかる数字」（上部の小さな表示用。割合だけ。2026-12）。失敗してもシェルのビルドは止めない
try:
    import sys as _sys
    _sys.path.insert(0, str(Path(__file__).resolve().parent))
    from same_day_summary import build as _build_same_day
    _same_day = _build_same_day(ROOT / "data")
except Exception as _e:
    print(f"[WARN] 当日入力率のまとめを作れませんでした（上部の表示は出ません）: {_e}")
    _same_day = None
_meta_path.write_text(_json.dumps({
    "lastUpdate": last_update,
    "dataBasis": data_basis_full,
    "stockBasis": stock_basis_full,
    "genTime": now,
    "sameDay": _same_day,
}, ensure_ascii=False), encoding="utf-8")
print(f"最終更新: {last_update} / データ基準日: {data_basis_full} / 現在庫基準日: {stock_basis_full} / 生成: {now} → {_meta_path.name}")

# ── 静的タブHTMLを auth_dist/ にコピー ──────────────────────────────────
# auth_wrapper.py はROOT直下のファイルをコピーするが、GitHub Actions では
# ROOTに静的HTMLがない。build_shell.py 時点でまとめてコピーすることで確実に配置する。
import shutil as _shutil
_auth_dist = ROOT / "auth_dist"
_static_dir = ROOT / "static"
if _auth_dist.exists() and _static_dir.exists():
    print(f"\n[静的ファイルコピー] {_static_dir} → {_auth_dist}")
    _copied = 0
    for _item in _static_dir.iterdir():
        if _item.name.startswith('.'):
            _dst = _auth_dist / _item.name
            _shutil.copy2(_item, _dst)
            _copied += 1
            continue
        if _item.is_file():
            _dst = _auth_dist / _item.name
            _shutil.copy2(_item, _dst)
            _copied += 1
        elif _item.is_dir():
            _dst = _auth_dist / _item.name
            if _dst.exists():
                _shutil.rmtree(_dst)
            _shutil.copytree(_item, _dst)
            _copied += 1
    print(f"  コピー完了: {_copied} 件")
    _nojekyll = _auth_dist / ".nojekyll"
    if not _nojekyll.exists():
        _nojekyll.touch()
        print(f"  .nojekyll 作成")
elif not _static_dir.exists():
    print(f"[WARN] static/ フォルダが存在しません: {_static_dir}")
