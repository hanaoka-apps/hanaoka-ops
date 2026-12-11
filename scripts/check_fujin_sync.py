#!/usr/bin/env python3
"""公開している fujin/ が、画面の元ファイルと一致しているかを確かめる（2026-12-11）。

画面の元ファイルを変えた PR で fujin/ の作り直しを忘れると、古い画面が残る。
以前は日次ビルド（Actions）が fujin/ を作り直して main に直接コミットしていたが、
それは「main の変更はすべて PR」の検査で公開を止めてしまう（2026-12-06 #673）。
いまは、このスクリプトで「ずれていないか」を確かめるだけにする。
  - PR ごと（.github/workflows/fujin-sync-check.yml）：ずれていたら失敗にする（マージ前に気づく）
  - main へのマージのあと・定時（.github/workflows/fujin-daily.yml）：同じ確かめ。ずれていたら失敗にする

元ファイルと fujin/ の対応（日次ビルドが以前していたことと同じ）
  - fujin/FUJIN.html ← scripts/fujin_shell.template.html を build_shell.py → auth_wrapper.py に通したもの
  - fujin/results_production.html ← scripts/build_enhanced_summary.py の html_tpl（そのまま書き出している）
  - fujin/<名前> ← static/<名前>（フォルダの中も）
どれもデータ（CSV）は要らない。HTML に日付・データは入っていない（2026-12-01 から）。

使い方
  python scripts/check_fujin_sync.py          … 確かめるだけ（ずれていたら終了コード 1）
  python scripts/check_fujin_sync.py --fix    … fujin/ を元ファイルどおりに作り直す（そのあと PR に入れる）
"""
from __future__ import annotations

import argparse
import ast
import os
import shutil
import subprocess
import sys
import tempfile
from pathlib import Path

REPO = Path(__file__).resolve().parent.parent
FUJIN = REPO / "fujin"
STATIC = REPO / "static"

# 公開しないファイル（以前の日次ビルドが fujin/ から消していたもの）。static/ にあっても fujin/ には置かない
NOT_PUBLISHED = {
    "item_history.js", "item_history.json", "yama_data.js", "yama_data.json", "reverse_data.js",
    "seiban_progress.js", "seiban_progress.json", "seiban_gantt.js", "seiban_gantt.json",
    "work_instructions.js", "work_instructions.json", "orphan_items.js", "phase2_diff.json",
    "value_analysis.json", "plan_ledger.json", "today.html",
}
NOT_PUBLISHED_DIRS = {"stock_snapshots"}
# 元ファイルが無くても fujin/ にあってよいもの
ALLOWED_EXTRA = {".nojekyll"}


def normalize(data: bytes) -> bytes:
    """改行の違い（Windows の作業コピーは CRLF）は、ずれとみなさない。"""
    return data.replace(b"\r\n", b"\n")


def results_production_html() -> bytes:
    src = (REPO / "scripts" / "build_enhanced_summary.py").read_text(encoding="utf-8")
    for node in ast.parse(src).body:
        if isinstance(node, ast.Assign) and any(getattr(t, "id", "") == "html_tpl" for t in node.targets):
            return ast.literal_eval(node.value).encode("utf-8")
    raise SystemExit("[ERROR] build_enhanced_summary.py に html_tpl が見つかりません")


def fujin_html() -> bytes:
    """build_shell.py → auth_wrapper.py を、リポジトリの外（一時フォルダ）で動かして FUJIN.html を作る。"""
    with tempfile.TemporaryDirectory(prefix="fujin_sync_") as tmp:
        work = Path(tmp)
        shutil.copytree(REPO / "scripts", work / "scripts",
                        ignore=shutil.ignore_patterns("__pycache__", "*.pyc"))
        env = dict(os.environ, PYTHONIOENCODING="utf-8")
        for script in ("build_shell.py", "auth_wrapper.py"):
            r = subprocess.run([sys.executable, str(work / "scripts" / script)], cwd=work, env=env,
                               capture_output=True, text=True, encoding="utf-8", errors="replace")
            if r.returncode != 0:
                print(r.stdout[-2000:])
                print(r.stderr[-2000:])
                raise SystemExit(f"[ERROR] {script} が失敗しました")
        out = work / "auth_dist" / "FUJIN.html"
        if not out.exists():
            raise SystemExit("[ERROR] auth_wrapper.py が FUJIN.html を作りませんでした")
        return out.read_bytes()


def expected_files() -> dict[str, bytes]:
    files: dict[str, bytes] = {
        "FUJIN.html": fujin_html(),
        "results_production.html": results_production_html(),
    }
    # static/ は最後にそのまま重ねる（以前の日次ビルドの rsync static/ fujin/ と同じ）
    if STATIC.exists():
        for p in sorted(STATIC.rglob("*")):
            if not p.is_file():
                continue
            rel = p.relative_to(STATIC).as_posix()
            if rel in NOT_PUBLISHED or rel.split("/")[0] in NOT_PUBLISHED_DIRS:
                continue
            files[rel] = p.read_bytes()
    return files


def main() -> int:
    ap = argparse.ArgumentParser(description="fujin/ が画面の元ファイルと一致しているかを確かめる")
    ap.add_argument("--fix", action="store_true", help="fujin/ を元ファイルどおりに作り直す")
    args = ap.parse_args()

    expected = expected_files()
    differ, missing = [], []
    for rel, data in expected.items():
        target = FUJIN / rel
        if not target.exists():
            missing.append(rel)
        elif normalize(target.read_bytes()) != normalize(data):
            differ.append(rel)
    extra = sorted(
        p.relative_to(FUJIN).as_posix() for p in FUJIN.rglob("*")
        if p.is_file() and p.relative_to(FUJIN).as_posix() not in expected
        and p.relative_to(FUJIN).as_posix() not in ALLOWED_EXTRA
    ) if FUJIN.exists() else []

    if args.fix:
        for rel in differ + missing:
            target = FUJIN / rel
            target.parent.mkdir(parents=True, exist_ok=True)
            target.write_bytes(normalize(expected[rel]))
            print(f"[作り直し] fujin/{rel}")
        if not (differ or missing):
            print("fujin/ は元ファイルと一致しています（作り直すものはありません）")
        for rel in extra:
            print(f"[参考] fujin/{rel} は元ファイルにありません（消すかどうかは担当者が決める）")
        return 0

    if extra:
        for rel in extra:
            print(f"[参考] fujin/{rel} は元ファイルにありません（公開は続く。要らなければ消す）")
    if not (differ or missing):
        print(f"OK：fujin/ は画面の元ファイルと一致しています（{len(expected)} ファイル）")
        return 0

    for rel in differ:
        print(f"::error file=fujin/{rel}::fujin/{rel} が元ファイルとずれています")
    for rel in missing:
        print(f"::error file=fujin/{rel}::fujin/{rel} がありません（元ファイルにはあります）")
    print()
    print("fujin/ が画面の元ファイル（scripts/fujin_shell.template.html・build_shell.py・auth_wrapper.py・")
    print("build_enhanced_summary.py の html_tpl・static/）とずれています。")
    print("直し方：同じ PR で  python scripts/check_fujin_sync.py --fix  を動かし、変わった fujin/ のファイルもコミットする。")
    return 1


if __name__ == "__main__":
    sys.exit(main())
