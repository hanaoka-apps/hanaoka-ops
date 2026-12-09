#!/usr/bin/env python3
"""FUJIN 日次ビルドの「データを作る」手順を、決まった順番で動かす。

GitHub Actions（.github/workflows/fujin-daily.yml）と RPA専用機（scripts/fujin_local_build.py）の
両方がこれを使う。手順を1か所にまとめて、2つの場所で中身がずれないようにするため。

前提:
  - リポジトリのルートで動かす（data/ に SharedMasters の入力が入っていること。
    download_shared_masters.py が用意する）
  - 出力は data/ の JSON（upload_fujin_data.py が SharePoint／同期フォルダへ置く）と、
    auth_dist/・infer/ の画面用ファイル（Actions だけが fujin/ に写して公開する）

保護された入力（環境変数。どれも無くてよい）:
  VALUE_ANALYSIS_CONFIRMED_HISTORY_B64 と APPLY_CONFIRMED_HISTORY=true … 月次確定値を一度だけ反映
  VALUE_ANALYSIS_CONFIRMED_SALES_B64 … 工場別売上の確定配賦
  FINALIZE_THROUGH（YYYYMM）… その月までを月次確定済みにする

失敗の扱いは、今までの Actions と同じ:
  ふつうの手順 … 失敗したらそこで止める（終了コード 1）
  warn の手順 … 失敗しても続ける（[WARN] を出す。前日のデータのままになるだけ）
"""
from __future__ import annotations

import os
import subprocess
import sys
import time
import zipfile
from pathlib import Path

BASE = Path(__file__).resolve().parent.parent
DATA = BASE / "data"
SCRIPTS = BASE / "scripts"


def run(label: str, args: list[str], *, warn: bool = False, env: dict | None = None) -> bool:
    """scripts/ の Python を1つ動かす。成功したら True。"""
    print(f"\n===== {label} =====", flush=True)
    started = time.monotonic()
    proc = subprocess.run([sys.executable, *args], cwd=BASE, env=env)
    seconds = time.monotonic() - started
    if proc.returncode == 0:
        print(f"----- {label}: OK ({seconds:.0f}秒)", flush=True)
        return True
    if warn:
        print(f"[WARN] {label} が失敗しました（終了コード {proc.returncode}）。続けます", flush=True)
        return False
    raise SystemExit(f"[ERROR] {label} が失敗しました（終了コード {proc.returncode}）")


def exists(name: str) -> bool:
    return (SCRIPTS / name).is_file()


def unpack_build_inputs() -> None:
    """手配判定の入力一式（case_packets/・infer/）を展開する。無ければ何もしない。"""
    zip_path = BASE / "fujin_build_inputs.zip"
    print("\n===== 手配判定の入力一式を展開 =====", flush=True)
    if not zip_path.is_file():
        print("[WARN] fujin_build_inputs.zip が無いため results_production の生成をスキップします")
        return
    with zipfile.ZipFile(zip_path) as zf:
        zf.extractall(BASE)
    packets = len(list((BASE / "case_packets").glob("case_*.txt")))
    results = len(list((BASE / "infer" / "results").glob("*.json")))
    print(f"展開完了: case_packets {packets}件 / infer/results {results}件")


def standard_cost_files() -> list[str]:
    """月次積上原価のファイル（standard-cost/ の統一名を優先。無ければ旧名）。"""
    files: list[Path] = []
    for pattern in ("standard_cost_*.csv", "standard_cost_*.xlsx", "standard_cost_*.txt"):
        files += sorted(DATA.glob(pattern))
    if not files:
        for pattern in ("品目別積上原価一覧表*.csv", "品目別積上原価一覧表*.xlsx", "品目別積上原価一覧表*.txt"):
            files += sorted(DATA.glob(pattern))
    return [str(p.relative_to(BASE)).replace("\\", "/") for p in files]


def main() -> int:
    os.chdir(BASE)
    # 子のスクリプトが日本語や絵文字を出しても止まらないように
    env = dict(os.environ, PYTHONIOENCODING="utf-8")
    os.environ["PYTHONIOENCODING"] = "utf-8"

    unpack_build_inputs()

    # build_yama.py / build_item_history.py は auth_dist/ があるかを見るので先に作る
    (BASE / "auth_dist").mkdir(exist_ok=True)

    run("山リスト (build_yama)", ["scripts/build_yama.py"])
    run("品目出入り (build_item_history)", ["scripts/build_item_history.py"])
    # value_analysis.json がまだ無い初回だけ、空の安全な土台を作る（既存の確定値は上書きしない）
    run("付加価値の土台 (init_value_analysis)", ["scripts/init_value_analysis.py"])

    cost_files = standard_cost_files()
    if cost_files:
        run("月次積上原価 (import_standard_cost_snapshots)", ["scripts/import_standard_cost_snapshots.py", *cost_files])
    else:
        print("\n[WARN] 月次積上原価ファイルが無いため原価履歴の更新をスキップ")

    run("売上明細の反映 (merge_value_analysis_sales)", ["scripts/merge_value_analysis_sales.py"])
    run("仕入の反映 (merge_value_analysis_purchases)", ["scripts/merge_value_analysis_purchases.py"])
    run("月末在庫の反映 (merge_value_analysis_inventory)", ["scripts/merge_value_analysis_inventory.py"])

    if os.environ.get("APPLY_CONFIRMED_HISTORY", "").lower() == "true":
        if not os.environ.get("VALUE_ANALYSIS_CONFIRMED_HISTORY_B64"):
            raise SystemExit("[ERROR] 月次確定値の反映を指定されましたが、保護入力がありません")
        run("月次確定値の反映 (merge_value_analysis_confirmed_history)", ["scripts/merge_value_analysis_confirmed_history.py"], env=env)

    if os.environ.get("VALUE_ANALYSIS_CONFIRMED_SALES_B64"):
        run(
            "工場別売上の確定配賦 (merge_value_analysis_confirmed_history --env)",
            ["scripts/merge_value_analysis_confirmed_history.py", "--env", "VALUE_ANALYSIS_CONFIRMED_SALES_B64"],
            env=env,
        )
    else:
        print("\n確定売上配賦の保護入力は未設定（value_analysis.json に入っている確定済みの月はそのまま保つ）")

    finalize_through = os.environ.get("FINALIZE_THROUGH", "").strip()
    if finalize_through:
        run("月次確定状態 (set_value_analysis_close_status)", ["scripts/set_value_analysis_close_status.py", "--finalize-through", finalize_through])
    else:
        print("\n月次確定状態の変更指定なし（既存状態を保持）")

    run("構成マスタの反映 (merge_value_analysis_bom)", ["scripts/merge_value_analysis_bom.py"])
    run("工数の反映 (merge_value_analysis_labor)", ["scripts/merge_value_analysis_labor.py"])
    # 新しい集計なので、失敗しても止めない（重点品目の完成数が更新されないだけ）
    run("品目別完成報告 (build_value_analysis_production_results)", ["scripts/build_value_analysis_production_results.py"], warn=True)

    if exists("build_plan_ledger.py"):
        run("納期確認 (build_plan_ledger)", ["scripts/build_plan_ledger.py"], warn=True)
    else:
        print("\n[WARN] scripts/build_plan_ledger.py が無いためスキップ")

    # ヘッダーの日付（data/fujin_build_meta.json）もここで作られる
    run("画面の外枠と基準日 (build_shell)", ["scripts/build_shell.py"])

    (BASE / "infer").mkdir(exist_ok=True)
    if exists("build_enhanced_summary.py"):
        run("手配確定・構成ツリー (build_enhanced_summary)", ["scripts/build_enhanced_summary.py"])
    else:
        print("\n[WARN] scripts/build_enhanced_summary.py が無いためスキップ")

    for script, label, warn in (
        ("build_seiban_progress.py", "製番進捗 (build_seiban_progress)", False),
        ("build_seiban_gantt.py", "製番 製造スケジュール (build_seiban_gantt)", False),
        ("build_work_instructions.py", "構成印刷・作業指示 (build_work_instructions)", True),
        ("build_orphan_data.py", "構成なし・登録漏れ品目 (build_orphan_data)", True),
    ):
        if exists(script):
            run(label, [f"scripts/{script}"], warn=warn)
        else:
            print(f"\n[WARN] scripts/{script} が無いためスキップ")

    run("付加価値の保護データの検証 (validate_value_analysis_build)", ["scripts/validate_value_analysis_build.py"])
    run("HUB 仕入カード用の軽量データ (build_hub_purchase_facts)", ["scripts/build_hub_purchase_facts.py"])

    print("\n[OK] FUJIN のデータを作り終えました")
    return 0


if __name__ == "__main__":
    sys.exit(main())
