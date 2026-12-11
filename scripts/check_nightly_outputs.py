#!/usr/bin/env python3
"""
SMILE の業務予定（毎日 0:00 のマスタ出力）が、ちゃんと今日の分を出したかを確かめる。
出ていなければ、Teams「自動処理アラート」へ知らせる。

なぜ：
  業務予定は SMILE が開いていないと動かない。2026-12-01 は、前の晩 22:30 に Windows Update が PC を再起動し、
  SMILE が閉じたまま 0:00 を過ぎて出力が抜けた。ダッシュボードなどは古い CSV のまま作られ、昼まで誰も気づかなかった。

動かし方:
  RPA専用機の常駐スクリプト（rpa_queue_worker.ps1）が、後処理 check_nightly_outputs として、毎回 GitHub の main から取得して実行する。
    - 毎日 0:40（rpa_jobs.json の schedules。0:00 の出力が終わったあと、1:00 の作り直しの前）
  同期フォルダ（環境変数 SHARED_MASTERS_DIR）のファイルの更新時刻を見るだけ。中身は読まない・書かない。

確かめるファイル（NIGHTLY_FILES）:
  毎晩 0:00 に必ず出るものだけ。日中にも出し直すもの（受注明細・出荷明細・納品先マスタは 8:10〜19:10 の毎時）も、
  0:40 の時点では前の晩 19:10 より新しくなっているはずなので、同じように確かめられる。
  曜日によって出ないもの（生産のマスタなど）は、SMILE の業務予定の曜日の設定を確かめてから足す。

知らせ:
  送り先の URL は専用機の環境変数 ALERT_TEAMS_WEBHOOK_URL にだけ置く（build_fax_lookup.py と同じ。リポジトリ・ログ・画面に出さない）。
  ログ：%USERPROFILE%\\nightly_check.log（ファイル名・更新時刻・結果だけ）。

終了コード: 0＝すべて今日の分／古いものがあり、知らせた
            1＝古いものがあるのに知らせられなかった（常駐スクリプトの依頼が「失敗」になり、アプリの画面で見える）
手で試す: python check_nightly_outputs.py --dry-run （知らせを送らず、結果だけ表示する）
"""
import argparse
import ctypes
import json
import os
import sys
import urllib.request
from datetime import datetime, timedelta, timezone

NIGHTLY_FILES = [
    '得意先マスタ.csv',
    '仕入先マスタ.csv',
    '受注明細出力.csv',
    '出荷明細出力.txt',
    '納品先マスタ.csv',
    # 2026-12-11 に足した：夜の 0:00 にしか出ないもの（日中の出力で上書きされないので、止まったことがすぐ分かる）。
    # 12/10・12/11 の 0:00 に出力が止まったとき、上の5つは日中の出力に隠れて気づきにくかった（FUJIN の画面が12/9のままになった）。
    # 業務予定「マスタ出力」は毎日（曜日の指定なし）。受入明細・製造実績明細は日中にボタンで出し直すこともある（fujin_source）
    '品目マスタ.csv',
    '構成マスタ.csv',
    '生産計画出力.csv',
    '製造指図出力.csv',
    '受入明細出力.csv',
    '製造実績明細出力.csv',
    '請求明細出力.txt',
]

WEBHOOK_ENV = 'ALERT_TEAMS_WEBHOOK_URL'
JST = timezone(timedelta(hours=9))


def log_path():
    return os.environ.get('NIGHTLY_CHECK_LOG') or os.path.join(os.path.expanduser('~'), 'nightly_check.log')


def write_log(msg):
    line = '[%s] %s' % (datetime.now(JST).strftime('%Y-%m-%d %H:%M:%S'), msg)
    print(line, flush=True)
    try:
        with open(log_path(), 'a', encoding='utf-8') as f:
            f.write(line + '\n')
    except OSError:
        pass


def notify(title, *lines):
    """Teams「自動処理アラート」（Power Automate の Webhook フロー。{title, text}）へ知らせる。URL は出さない。"""
    url = (os.environ.get(WEBHOOK_ENV) or '').strip()
    if not url:
        write_log('知らせ先（環境変数 %s）が未設定のため、知らせません: %s' % (WEBHOOK_ENV, title))
        return False
    esc = lambda s: str(s).replace('&', '&amp;').replace('<', '&lt;').replace('>', '&gt;')
    text = '<b>' + esc(title) + '</b>' + ''.join('<br>' + esc(t) for t in lines)
    req = urllib.request.Request(url, data=json.dumps({'title': title, 'text': text}).encode('utf-8'),
                                 headers={'Content-Type': 'application/json'})
    try:
        with urllib.request.urlopen(req, timeout=30):
            pass
        return True
    except Exception as e:   # 例外の文に URL が入ることがあるので、種類だけ
        write_log('知らせに失敗しました（%s）' % type(e).__name__)
        return False


def boot_time(now):
    """PC が起動した時刻（Windows だけ。分からなければ None）。"""
    try:
        ms = ctypes.windll.kernel32.GetTickCount64
        ms.restype = ctypes.c_ulonglong
        return now - timedelta(milliseconds=ms())
    except Exception:
        return None


def find_stale(folder, files, since):
    """since より前に更新されたファイルと、見つからないファイルを返す。[(名前, 更新時刻 or None)]"""
    stale = []
    for name in files:
        path = os.path.join(folder, name)
        try:
            mtime = datetime.fromtimestamp(os.path.getmtime(path), JST)
        except OSError:
            stale.append((name, None))
            continue
        if mtime < since:
            stale.append((name, mtime))
    return stale


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument('--dry-run', action='store_true', help='知らせを送らない')
    args = ap.parse_args()

    folder = os.environ.get('SHARED_MASTERS_DIR')
    if not folder or not os.path.isdir(folder):
        write_log('SHARED_MASTERS_DIR のフォルダが見つかりません')
        return 1

    now = datetime.now(JST)
    since = now.replace(hour=0, minute=0, second=0, microsecond=0)
    stale = find_stale(folder, NIGHTLY_FILES, since)
    if not stale:
        write_log('夜間の出力はすべて今日の分です（%d ファイル）' % len(NIGHTLY_FILES))
        return 0

    lines = ['%s（%s）' % (n, m.strftime('%m-%d %H:%M') if m else 'ファイルがありません') for n, m in stale]
    write_log('今日の分でないファイルがあります: ' + '・'.join(lines))

    title = '【要対応】SMILE の夜間の出力（0:00）が止まっています（%d ファイルが古い。FUJIN・ダッシュボードが古いまま）' % len(stale)
    body = ['今日の分でないファイル：'] + lines
    bt = boot_time(now)
    if bt and bt > since - timedelta(hours=4):
        body.append('RPA専用機は %s に起動しています。夜に再起動して、0:00 に SMILE が閉じていた可能性があります。' % bt.strftime('%m-%d %H:%M'))
    body.append('SMILE の業務予定「マスタ出力」を手で実行してください（業務予定の一覧で、0:00 の分が「実行中」や「経過（自動実行を終了しました）」のまま止まっていないかも確かめる）。')
    body.append('出し終わったら、FUJIN は差し替え検知で自動で作り直す。ダッシュボードなどは作り直しを依頼してください。')

    if args.dry_run:
        print('\n'.join(['（--dry-run のため送りません）', title] + body))
        return 0
    return 0 if notify(title, *body) else 1


if __name__ == '__main__':
    sys.exit(main())
