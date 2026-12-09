"""
SharedMasters (SharePoint) から必要なCSV/TXTをダウンロードして data/ に保存する。

GitHub Actions から実行するときは、環境変数に以下が必要:
  AZURE_TENANT_ID     - 花岡車輌テナントID
  AZURE_CLIENT_ID     - 花岡車輌 業務アプリ_daemon の Client ID
  AZURE_CLIENT_SECRET - 同上の Client Secret (GitHub Secrets)

RPA専用機（SharedMasters を OneDrive で同期している PC）では、
  python scripts/download_shared_masters.py --from-dir <SharedMasters の同期フォルダ>
とすると、SharePoint へは問い合わせず、同期フォルダから同じファイルを data/ に写す。
更新日時（現在庫基準日・工数の入力元日時）は、同期フォルダのファイルの更新日時を使う。
このときは AZURE_* も msal も要らない。

Drive ID: SharedMasters ライブラリ
"""

from __future__ import annotations

import argparse
import os
import re
import shutil
import sys
import json
from pathlib import Path

import requests

# ---- 設定 ----------------------------------------------------------------

DRIVE_ID = "b!JT-BVyiLrECv-h59BtVoApKOQutjbKlGoUT2oig6LyO5ej8pUQ4QQIYH904CzeZ8"

# 必須ファイル（1つでもダウンロード失敗したら警告。404は許容してスキップ）
REQUIRED_FILES = [
    "未確定_購買手配データ.csv",
    "確定済_工程手配一覧.csv",
    "確定済_購買発注一覧.csv",
    "製造指図出力.csv",
    "受注明細出力.csv",
    "売上明細出力.csv",
    "受入明細出力.csv",
    "構成マスタ.csv",
    "工程マスタ.csv",
    "品目手順マスタ.csv",
    "製造実績明細出力.csv",
    "仕入先マスタ.csv",
    "作業区マスタ.csv",
    "生産計画出力.csv",
    "有効在庫一覧表.csv",
]

# 任意ファイル（なくても続行）
OPTIONAL_FILES = [
    "dashboard_facts.json",
    "inventory_manual.csv",
    "品目マスタ.csv",
    "品目マスタ.txt",
    "製番マスタ.csv",
    "製番マスタ.txt",
    "value_analysis.json",
]

STANDARD_COST_FOLDER = "standard-cost"
STANDARD_COST_FILE = re.compile(r"^standard_cost_\d{6}\.(?:csv|xlsx|txt)$", re.IGNORECASE)
LEGACY_STANDARD_COST_FILE = re.compile(r"^品目別積上原価一覧表.*\.(?:csv|xlsx|txt)$", re.IGNORECASE)

# --------------------------------------------------------------------------

BASE = Path(__file__).resolve().parent.parent
DATA = BASE / "data"

# --from-dir のときの同期フォルダ。None なら SharePoint（Graph）から取る。
LOCAL_DIR: Path | None = None


def local_modified_jst(path: Path) -> str:
    """同期フォルダのファイルの更新日時(JST)を、Graph の lastModifiedDateTime と同じ形で返す。"""
    from datetime import datetime, timedelta, timezone

    dt = datetime.fromtimestamp(path.stat().st_mtime, tz=timezone.utc)
    return dt.astimezone(timezone(timedelta(hours=9))).strftime("%Y-%m-%d %H:%M")


def get_token(tenant_id: str, client_id: str, client_secret: str) -> str:
    import msal  # RPA専用機（--from-dir）では使わないので、使うときだけ読み込む

    app = msal.ConfidentialClientApplication(
        client_id,
        authority=f"https://login.microsoftonline.com/{tenant_id}",
        client_credential=client_secret,
    )
    result = app.acquire_token_for_client(
        scopes=["https://graph.microsoft.com/.default"]
    )
    if "access_token" not in result:
        raise RuntimeError(
            f"トークン取得失敗: {result.get('error')} / {result.get('error_description')}"
        )
    return result["access_token"]


def get_file_last_modified(token: str, filename: str) -> str:
    """SharePoint上のファイルのlastModifiedDateTime(JST)を返す。取得失敗時は空文字。"""
    if LOCAL_DIR is not None:
        path = LOCAL_DIR / filename
        return local_modified_jst(path) if path.is_file() else ""
    encoded = requests.utils.quote(filename, safe="/")
    url = f"https://graph.microsoft.com/v1.0/drives/{DRIVE_ID}/root:/{encoded}"
    try:
        res = requests.get(url, headers={"Authorization": f"Bearer {token}"}, timeout=30)
    except requests.RequestException:
        return ""
    if res.status_code == 200:
        from datetime import timezone, timedelta
        dt_str = res.json().get("lastModifiedDateTime", "")
        if dt_str:
            from datetime import datetime
            dt_utc = datetime.fromisoformat(dt_str.replace("Z", "+00:00"))
            dt_jst = dt_utc.astimezone(timezone(timedelta(hours=9)))
            return dt_jst.strftime("%Y-%m-%d %H:%M")
    return ""


def download_file(
    token: str,
    filename: str,
    dest_dir: Path,
    required: bool,
    *,
    remote_path: str | None = None,
) -> bool:
    """ファイルをダウンロードして dest_dir に保存。成功したら True を返す。"""
    source_path = remote_path or filename
    if LOCAL_DIR is not None:
        src = LOCAL_DIR / source_path
        if not src.is_file():
            print(f"  [WARN] {source_path} が SharedMasters に見つかりません (スキップ)")
            return False
        # 同期中に書き換わっても途中のファイルを残さないよう、一時ファイルに写してから置き換える
        dest = dest_dir / filename
        tmp = dest.with_name(dest.name + ".part")
        shutil.copyfile(src, tmp)
        os.replace(tmp, dest)
        print(f"  [OK] {source_path} -> {filename} ({dest.stat().st_size / 1024:.0f} KB)")
        return True
    encoded = requests.utils.quote(source_path, safe="/")
    url = f"https://graph.microsoft.com/v1.0/drives/{DRIVE_ID}/root:/{encoded}:/content"
    res = requests.get(url, headers={"Authorization": f"Bearer {token}"}, timeout=60)

    if res.status_code == 200:
        dest = dest_dir / filename
        dest.write_bytes(res.content)
        size_kb = len(res.content) / 1024
        print(f"  [OK] {source_path} -> {filename} ({size_kb:.0f} KB)")
        return True
    elif res.status_code == 404:
        print(f"  [WARN] {source_path} が SharedMasters に見つかりません (スキップ)")
        return False
    else:
        raise RuntimeError(
            f"ダウンロード失敗 {source_path}: HTTP {res.status_code} / {res.text[:200]}"
        )


def list_folder_files(token: str, folder: str = "") -> list[str]:
    """SharedMasters内の指定フォルダ直下にあるファイル名を返す。"""
    if LOCAL_DIR is not None:
        target = LOCAL_DIR / folder if folder else LOCAL_DIR
        if not target.is_dir():
            raise RuntimeError(f"SharedMasters一覧取得失敗: HTTP 404 / {folder or '(ルート)'} がありません")
        return sorted(p.name for p in target.iterdir() if p.is_file())
    if folder:
        encoded_folder = requests.utils.quote(folder, safe="/")
        url = f"https://graph.microsoft.com/v1.0/drives/{DRIVE_ID}/root:/{encoded_folder}:/children"
    else:
        url = f"https://graph.microsoft.com/v1.0/drives/{DRIVE_ID}/root/children"
    params = {"$select": "name,file", "$top": "999"}
    names: list[str] = []
    while url:
        res = requests.get(url, headers={"Authorization": f"Bearer {token}"}, params=params, timeout=60)
        if res.status_code != 200:
            raise RuntimeError(f"SharedMasters一覧取得失敗: HTTP {res.status_code} / {res.text[:200]}")
        payload = res.json()
        for item in payload.get("value", []):
            name = str(item.get("name") or "")
            if item.get("file"):
                names.append(name)
        url = payload.get("@odata.nextLink", "")
        params = None
    return sorted(set(names))


def list_standard_cost_files(token: str) -> list[tuple[str, str]]:
    """月次標準原価を検出する。新フォルダを優先し、未整備時だけ旧配置へ戻る。"""
    try:
        canonical = [
            name
            for name in list_folder_files(token, STANDARD_COST_FOLDER)
            if STANDARD_COST_FILE.fullmatch(name)
        ]
    except RuntimeError as exc:
        if "HTTP 404" not in str(exc):
            raise
        canonical = []
    if canonical:
        return [(f"{STANDARD_COST_FOLDER}/{name}", name) for name in canonical]

    legacy = [
        name
        for name in list_folder_files(token)
        if LEGACY_STANDARD_COST_FILE.fullmatch(name)
    ]
    return [(name, name) for name in legacy]


def main():
    global LOCAL_DIR
    parser = argparse.ArgumentParser(description=__doc__.splitlines()[1])
    parser.add_argument("--from-dir", help="SharePoint ではなく、この同期フォルダ(SharedMasters)から写す")
    args = parser.parse_args()

    if args.from_dir:
        LOCAL_DIR = Path(args.from_dir)
        if not LOCAL_DIR.is_dir():
            print(f"[ERROR] 同期フォルダがありません: {LOCAL_DIR}")
            sys.exit(1)
        tenant_id = client_id = client_secret = ""
    else:
        tenant_id = os.environ.get("AZURE_TENANT_ID", "").strip()
        client_id = os.environ.get("AZURE_CLIENT_ID", "").strip()
        client_secret = os.environ.get("AZURE_CLIENT_SECRET", "").strip()

        if not all([tenant_id, client_id, client_secret]):
            print("[ERROR] 環境変数 AZURE_TENANT_ID / AZURE_CLIENT_ID / AZURE_CLIENT_SECRET が未設定です")
            sys.exit(1)

    DATA.mkdir(parents=True, exist_ok=True)
    print(f"出力先: {DATA}")
    print()

    if LOCAL_DIR is not None:
        token = ""
        print(f"同期フォルダから写します: {LOCAL_DIR}")
    else:
        print("トークン取得中...")
        token = get_token(tenant_id, client_id, client_secret)
        print("  [OK] 認証成功")
    print()

    print("=== 必須ファイル ===")
    missing_required = []
    downloaded = set()
    for f in REQUIRED_FILES:
        try:
            ok = download_file(token, f, DATA, required=True)
            if ok:
                downloaded.add(f)
            if not ok:
                missing_required.append(f)
        except RuntimeError as e:
            print(f"  [ERROR] {e}")
            missing_required.append(f)

    print()
    print("=== 任意ファイル ===")
    for f in OPTIONAL_FILES:
        try:
            if download_file(token, f, DATA, required=False):
                downloaded.add(f)
        except RuntimeError as e:
            print(f"  [WARN] {e}")

    print()
    print("=== 月次積上原価ファイル（自動検出） ===")
    cost_files = []
    try:
        cost_files = list_standard_cost_files(token)
        if not cost_files:
            print("  [WARN] 品目別積上原価一覧表のCSV/XLSXが見つかりません")
        for remote_path, filename in cost_files:
            if download_file(
                token,
                filename,
                DATA,
                required=False,
                remote_path=remote_path,
            ):
                downloaded.add(filename)
    except RuntimeError as e:
        print(f"  [WARN] {e}")

    # 有効在庫一覧表.csv の SharePoint 側 lastModifiedDateTime を保存
    # → build_shell.py が現在庫基準日として使用する
    print()
    print("=== 現在庫基準日メタデータ取得 ===")
    stock_mtime = get_file_last_modified(token, "有効在庫一覧表.csv")
    if stock_mtime:
        (DATA / "_stock_mtime.txt").write_text(stock_mtime, encoding="utf-8")
        print(f"  [OK] 有効在庫一覧表.csv の最終更新: {stock_mtime} (JST) → data/_stock_mtime.txt")
    else:
        print("  [WARN] 有効在庫一覧表.csv のメタデータ取得失敗")

    # 工数の引き渡しメタデータとして、SharePoint上の正規マスタ更新日時を保存する。
    # CSV本体や値はログに出さず、工数統合後の保護JSONにだけ反映する。
    labor_source_metadata = {
        "actuals_updated_at": get_file_last_modified(token, "製造実績明細出力.csv"),
        "routes_updated_at": get_file_last_modified(token, "品目手順マスタ.csv"),
        "bom_updated_at": get_file_last_modified(token, "構成マスタ.csv"),
        "sales_updated_at": get_file_last_modified(token, "売上明細出力.csv"),
        "sales_facts_updated_at": get_file_last_modified(token, "dashboard_facts.json"),
        "purchases_updated_at": get_file_last_modified(token, "受入明細出力.csv"),
        "standard_cost_updated_at": {
            name[14:20]: get_file_last_modified(token, remote_path)
            for remote_path, name in cost_files
            if STANDARD_COST_FILE.fullmatch(name)
        },
        "required_sources_downloaded": {
            name: name in downloaded
            for name in ("売上明細出力.csv", "受入明細出力.csv", "製造実績明細出力.csv", "品目手順マスタ.csv", "構成マスタ.csv", "dashboard_facts.json")
        },
        "standard_cost_downloaded_months": sorted(
            name[14:20] for name in downloaded if STANDARD_COST_FILE.fullmatch(name)
        ),
    }
    (DATA / "_value_analysis_labor_sources.json").write_text(
        json.dumps(labor_source_metadata, ensure_ascii=False), encoding="utf-8"
    )

    print()
    if missing_required:
        print(f"[WARN] 以下のファイルが取得できませんでした: {', '.join(missing_required)}")
        print("       ビルドは継続しますが、出力が不完全になる可能性があります。")
    else:
        print("[OK] 全必須ファイルのダウンロード完了")


if __name__ == "__main__":
    main()
