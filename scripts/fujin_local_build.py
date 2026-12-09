#!/usr/bin/env python3
"""RPA専用機で FUJIN 日次ビルドの「データ作り」を動かす（GitHub Actions の代わり）。

常駐スクリプト（rpa_queue_worker.ps1）が、ジョブ fujin_build の後処理として動かす。
  python fujin_local_build.py --repo <hanaoka-ops の複製>           … ビルドする
  python fujin_local_build.py --repo <複製> --check --min-interval 60 … 入力が差し替えられていればビルドを依頼する

ビルドの流れ（Actions の fujin-daily.yml と同じ手順。手順の本体は scripts/build_fujin_data.py）:
  1. 複製の origin/main の中身を、作業フォルダ（同期しない %LOCALAPPDATA%）に書き出す
  2. download_shared_masters.py --from-dir … SharedMasters の同期フォルダから data/ へ写す
  3. build_fujin_data.py … データを作る
  4. upload_fujin_data.py --to-dir … できた JSON を同期フォルダへ置く（SharePoint へは OneDrive が送る）
  画面（HTML）を作って公開するのは今までどおり Actions の仕事。ここでは作らない。
  SharePoint のシークレットも GitHub のトークンも使わない。

差し替え検知（--check）:
  Actions の「FUJIN 差し替え検知」（watch_shared_masters.py）と同じファイルを、同期フォルダの更新日時で見る。
  前回のビルドを始めた時刻より後に更新されたファイルがあり、前回から --min-interval 分たっていれば、
  _rpa_queue\\pending にジョブ fujin_build の依頼を置く（すでに待っている・動いているときは置かない）。

記録:
  作業フォルダ  %LOCALAPPDATA%\\hanaoka-rpa\\fujin_build\\（--work で変えられる）
    state.json   前回のビルドの開始・終了・結果
    logs\\        ビルドの詳しい出力（14日で消す。同期しない）
    protected\\confirmed_sales.b64  あれば、工場別売上の確定配賦として使う（Actions の Secret と同じ中身。無くてよい）
  失敗したら Teams「自動処理アラート」（環境変数 ALERT_TEAMS_WEBHOOK_URL）へ知らせる。URL は出さない。
"""
from __future__ import annotations

import argparse
import importlib.util
import json
import os
import shutil
import subprocess
import sys
import tempfile
import time
import urllib.request
import zipfile
from datetime import datetime, timedelta, timezone
from pathlib import Path

JST = timezone(timedelta(hours=9))
JOB = "fujin_build"
WEBHOOK_ENV = "ALERT_TEAMS_WEBHOOK_URL"
# ビルド自身が置く出力や、別のジョブが頻繁に作るファイルは見ない（watch_shared_masters.py と同じ）
NOT_WATCHED = {"value_analysis.json", "dashboard_facts.json"}
LOG_KEEP_DAYS = 14
LOCK_STALE = timedelta(hours=2)


def now_jst() -> datetime:
    return datetime.now(JST)


def default_work_dir() -> Path:
    base = os.environ.get("LOCALAPPDATA") or str(Path.home())
    return Path(base) / "hanaoka-rpa" / "fujin_build"


def read_state(work: Path) -> dict:
    try:
        return json.loads((work / "state.json").read_text(encoding="utf-8"))
    except (OSError, ValueError):
        return {}


def write_state(work: Path, state: dict) -> None:
    work.mkdir(parents=True, exist_ok=True)
    tmp = work / "state.json.tmp"
    tmp.write_text(json.dumps(state, ensure_ascii=False, indent=1), encoding="utf-8")
    os.replace(tmp, work / "state.json")


def parse_time(text: str | None) -> datetime | None:
    if not text:
        return None
    try:
        return datetime.fromisoformat(text)
    except ValueError:
        return None


def webhook_url() -> str:
    url = (os.environ.get(WEBHOOK_ENV) or "").strip()
    if url or os.name != "nt":
        return url
    # 常駐スクリプトの起動後に設定したユーザー環境変数も読む
    try:
        import winreg

        with winreg.OpenKey(winreg.HKEY_CURRENT_USER, "Environment") as key:
            return str(winreg.QueryValueEx(key, WEBHOOK_ENV)[0]).strip()
    except OSError:
        return ""


def notify(title: str, *lines: str) -> None:
    """Teams「自動処理アラート」へ知らせる（check_nightly_outputs.py と同じ形）。URL は出さない。"""
    url = webhook_url()
    if not url:
        print(f"知らせ先（環境変数 {WEBHOOK_ENV}）が未設定のため、知らせません: {title}")
        return
    esc = lambda s: str(s).replace("&", "&amp;").replace("<", "&lt;").replace(">", "&gt;")
    text = "<b>" + esc(title) + "</b>" + "".join("<br>" + esc(t) for t in lines)
    req = urllib.request.Request(
        url,
        data=json.dumps({"title": title, "text": text}).encode("utf-8"),
        headers={"Content-Type": "application/json"},
    )
    try:
        with urllib.request.urlopen(req, timeout=30):
            pass
    except Exception as e:  # 例外の文に URL が入ることがあるので、種類だけ
        print(f"知らせに失敗しました（{type(e).__name__}）")


def git(repo: Path, *args: str) -> subprocess.CompletedProcess:
    return subprocess.run(["git", "-C", str(repo), *args], capture_output=True)


def load_download_module(repo: Path, ref: str, work: Path):
    """main の download_shared_masters.py を読み込む（見るファイルの一覧を Actions と同じにするため）。"""
    res = git(repo, "show", f"{ref}:scripts/download_shared_masters.py")
    if res.returncode != 0:
        raise RuntimeError("download_shared_masters.py を取り出せませんでした: " + res.stderr.decode("utf-8", "replace").strip())
    work.mkdir(parents=True, exist_ok=True)
    path = work / "_download_shared_masters_for_check.py"
    path.write_bytes(res.stdout)
    spec = importlib.util.spec_from_file_location("dsm_for_check", path)
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)  # type: ignore[union-attr]
    return module


def watched_files(shared: Path, dsm) -> list[tuple[str, datetime]]:
    """watch_shared_masters.py の watched_files と同じファイルを、同期フォルダの更新日時で返す。"""
    names = (set(dsm.REQUIRED_FILES) | set(dsm.OPTIONAL_FILES)) - NOT_WATCHED
    out: list[tuple[str, datetime]] = []
    for name in sorted(names):
        path = shared / name
        if path.is_file():
            out.append((name, datetime.fromtimestamp(path.stat().st_mtime, JST)))
    folder = shared / dsm.STANDARD_COST_FOLDER
    if folder.is_dir():
        for path in sorted(folder.iterdir()):
            if path.is_file() and (dsm.STANDARD_COST_FILE.fullmatch(path.name) or dsm.LEGACY_STANDARD_COST_FILE.fullmatch(path.name)):
                out.append((f"{dsm.STANDARD_COST_FOLDER}/{path.name}", datetime.fromtimestamp(path.stat().st_mtime, JST)))
    return out


def job_waiting(queue: Path) -> bool:
    for sub in ("pending", "running"):
        folder = queue / sub
        if folder.is_dir() and any(folder.glob(f"*_{JOB}_*.json")):
            return True
    return False


def queue_build(queue: Path, requested_by: str) -> str:
    now_utc = datetime.now(timezone.utc)
    name = f"{now_utc:%Y%m%dT%H%M%S}{now_utc.microsecond // 1000:03d}Z_{JOB}_{os.urandom(2).hex()}.json"
    body = {
        "job": JOB,
        "requestedBy": requested_by,
        "requestedAt": now_utc.isoformat().replace("+00:00", "Z"),
        "app": "RPA専用機の差し替え検知",
    }
    pending = queue / "pending"
    pending.mkdir(parents=True, exist_ok=True)
    tmp = pending / (name + ".tmp")
    tmp.write_text(json.dumps(body, ensure_ascii=False), encoding="utf-8")
    os.replace(tmp, pending / name)
    return name


def check(args, shared: Path, work: Path) -> int:
    queue = shared / "_rpa_queue"
    if job_waiting(queue):
        print("[skip] FUJIN のビルドは、もう待っているか動いています")
        return 0
    state = read_state(work)
    last = parse_time(state.get("lastStartedAt"))
    now = now_jst()
    if last and now - last < timedelta(minutes=args.min_interval):
        print(f"[skip] 前回のビルドから{args.min_interval}分たっていません（開始 {last:%m/%d %H:%M}）")
        return 0
    dsm = load_download_module(Path(args.repo), args.ref, work)
    changed = [(n, t) for n, t in watched_files(shared, dsm) if last is None or t > last]
    if not changed:
        print(f"[ok] 差し替えなし（前回のビルド開始 {last:%m/%d %H:%M}）" if last else "[ok] 差し替えなし")
        return 0
    names = "、".join(n for n, _ in sorted(changed, key=lambda x: x[1])[:5])
    more = f" ほか{len(changed) - 5}件" if len(changed) > 5 else ""
    name = queue_build(queue, f"差し替え検知（{names}{more}）")
    print(f"[queue] FUJIN のビルドを依頼しました: {name}（差し替え {len(changed)}件）")
    return 0


class Lock:
    def __init__(self, path: Path):
        self.path = path

    def __enter__(self):
        self.path.parent.mkdir(parents=True, exist_ok=True)
        if self.path.exists():
            age = datetime.now() - datetime.fromtimestamp(self.path.stat().st_mtime)
            if age < LOCK_STALE:
                raise SystemExit("[ERROR] ほかの FUJIN のビルドが動いています（lock）")
            self.path.unlink(missing_ok=True)
        fd = os.open(self.path, os.O_CREAT | os.O_EXCL | os.O_WRONLY)
        os.write(fd, str(os.getpid()).encode())
        os.close(fd)
        return self

    def __exit__(self, *exc):
        self.path.unlink(missing_ok=True)


def export_tree(repo: Path, ref: str, dest: Path) -> str:
    """複製の ref（origin/main）の中身を dest に書き出す。書き出したコミットを返す。"""
    sha = git(repo, "rev-parse", "--short", ref)
    if sha.returncode != 0:
        raise RuntimeError(f"{ref} が見つかりません: " + sha.stderr.decode("utf-8", "replace").strip())
    if dest.exists():
        shutil.rmtree(dest)
    dest.mkdir(parents=True)
    zip_path = dest.parent / "src.zip"
    res = git(repo, "archive", "--format=zip", "-o", str(zip_path), ref)
    if res.returncode != 0:
        raise RuntimeError("git archive に失敗しました: " + res.stderr.decode("utf-8", "replace").strip())
    with zipfile.ZipFile(zip_path) as zf:
        zf.extractall(dest)
    zip_path.unlink(missing_ok=True)
    return sha.stdout.decode().strip()


def run_step(label: str, cmd: list[str], cwd: Path, env: dict, log) -> None:
    log.write(f"\n########## {label} ##########\n")
    log.flush()
    started = time.monotonic()
    proc = subprocess.run(cmd, cwd=cwd, env=env, stdout=log, stderr=subprocess.STDOUT)
    log.write(f"########## {label}: 終了コード {proc.returncode}（{time.monotonic() - started:.0f}秒）\n")
    log.flush()
    if proc.returncode != 0:
        raise RuntimeError(f"{label} が失敗しました（終了コード {proc.returncode}）")


def last_error_line(log_path: Path) -> str:
    """詳しいログから、失敗の理由らしい最後の行を拾う（画面・Teams に出す1行）。"""
    try:
        lines = log_path.read_text(encoding="utf-8", errors="replace").splitlines()
    except OSError:
        return ""
    for line in reversed(lines):
        text = line.strip()
        if text.startswith("[ERROR]") or "Error" in text or "エラー" in text:
            return text[:200]
    return ""


def remove_old_logs(logs: Path) -> None:
    limit = time.time() - LOG_KEEP_DAYS * 86400
    for path in logs.glob("build_*.log"):
        try:
            if path.stat().st_mtime < limit:
                path.unlink()
        except OSError:
            pass


def build(args, shared: Path, work: Path) -> int:
    repo = Path(args.repo)
    logs = work / "logs"
    logs.mkdir(parents=True, exist_ok=True)
    remove_old_logs(logs)
    started = now_jst()
    log_path = logs / f"build_{started:%Y%m%d_%H%M%S}.log"
    state = read_state(work)
    state.update({"lastStartedAt": started.isoformat(timespec="seconds"), "lastReason": args.reason or "", "running": True})
    write_state(work, state)

    src = work / "src"
    out_dir = work / "dry_run_out"
    ok = False
    message = ""
    commit = ""
    try:
        with Lock(work / "lock"), log_path.open("w", encoding="utf-8") as log:
            commit = export_tree(repo, args.ref, src)
            log.write(f"書き出したコミット: {commit}\n同期フォルダ: {shared}\n")
            env = dict(os.environ, PYTHONIOENCODING="utf-8", PYTHONUTF8="1")
            # Actions の Secret にだけある入力は、ここでは使わない（あれば専用機の保護フォルダから読む）
            for key in ("VALUE_ANALYSIS_CONFIRMED_HISTORY_B64", "APPLY_CONFIRMED_HISTORY", "FINALIZE_THROUGH", "VALUE_ANALYSIS_CONFIRMED_SALES_B64"):
                env.pop(key, None)
            protected = work / "protected" / "confirmed_sales.b64"
            if protected.is_file():
                env["VALUE_ANALYSIS_CONFIRMED_SALES_B64"] = protected.read_text(encoding="utf-8").strip()
                log.write("工場別売上の確定配賦: 保護フォルダのファイルを使います\n")
            py = sys.executable
            run_step("入力を写す (download_shared_masters --from-dir)", [py, "scripts/download_shared_masters.py", "--from-dir", str(shared)], src, env, log)
            run_step("データを作る (build_fujin_data)", [py, "scripts/build_fujin_data.py"], src, env, log)
            if args.dry_run:
                if out_dir.exists():
                    shutil.rmtree(out_dir)
                out_dir.mkdir(parents=True)
                run_step("できたデータを試しの出力先へ置く (upload_fujin_data --to-dir)", [py, "scripts/upload_fujin_data.py", "--to-dir", str(out_dir)], src, env, log)
            else:
                run_step("できたデータを同期フォルダへ置く (upload_fujin_data --to-dir)", [py, "scripts/upload_fujin_data.py", "--to-dir", str(shared)], src, env, log)
        ok = True
    except SystemExit as e:
        message = str(e)
    except Exception as e:
        message = str(e)
    finished = now_jst()
    minutes = (finished - started).total_seconds() / 60
    state = read_state(work)
    state.update({
        "running": False,
        "lastFinishedAt": finished.isoformat(timespec="seconds"),
        "lastOk": ok,
        "lastCommit": commit,
        "lastLog": log_path.name,
        "lastDryRun": bool(args.dry_run),
    })
    if ok:
        state["lastSuccessAt"] = finished.isoformat(timespec="seconds")
    write_state(work, state)
    if ok:
        where = f"試しの出力先 {out_dir}" if args.dry_run else "同期フォルダ"
        print(f"FUJIN のデータを作りました（{minutes:.1f}分・{commit}・{where}）")
        return 0
    detail = last_error_line(log_path)
    print(f"[ERROR] FUJIN のビルドに失敗しました: {message}" + (f" / {detail}" if detail else ""))
    if not args.dry_run:
        notify(
            "【失敗】FUJIN 日次ビルド（RPA専用機）",
            message,
            detail,
            f"詳しい記録: RPA専用機の {log_path}",
            "FUJIN の画面は前回のデータのままです。続くときは Actions に切り替えられます（新PC引き継ぎ.md）。",
        )
    return 1


def main() -> int:
    ap = argparse.ArgumentParser(description="RPA専用機で FUJIN 日次ビルド（データ作り）を動かす")
    ap.add_argument("--repo", required=True, help="hanaoka-ops の複製（origin/main を使う）")
    ap.add_argument("--shared", default=os.environ.get("SHARED_MASTERS_DIR", ""), help="SharedMasters の同期フォルダ")
    ap.add_argument("--work", default="", help="作業フォルダ（既定 %%LOCALAPPDATA%%\\hanaoka-rpa\\fujin_build）")
    ap.add_argument("--ref", default="origin/main")
    ap.add_argument("--check", action="store_true", help="差し替えを確かめて、必要ならビルドを依頼するだけ")
    ap.add_argument("--min-interval", type=int, default=60, help="--check で、前回のビルドからこの分数は依頼しない")
    ap.add_argument("--dry-run", action="store_true", help="できたデータを同期フォルダではなく作業フォルダに置く（試し用。Teams にも知らせない）")
    ap.add_argument("--reason", default="", help="記録に残す、動かした理由")
    args = ap.parse_args()

    if not args.shared:
        print("[ERROR] SharedMasters の同期フォルダ（--shared か SHARED_MASTERS_DIR）がありません")
        return 1
    shared = Path(args.shared)
    if not shared.is_dir():
        print(f"[ERROR] 同期フォルダがありません: {shared}")
        return 1
    work = Path(args.work) if args.work else default_work_dir()
    if args.check:
        return check(args, shared, work)
    return build(args, shared, work)


if __name__ == "__main__":
    sys.exit(main())
