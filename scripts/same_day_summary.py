"""
当日入力率の「ひと目でわかる数字」（FUJIN 上部の小さな表示用）。2026-12

build_shell.py から呼ばれ、結果は data/fujin_build_meta.json の "sameDay" に入る
（upload_fujin_data.py が SharePoint に置き、画面は開いたときに読む。HTML には埋め込まない）。
出すのは割合（％）だけ。人の名前・件数・品目は入れない（内訳は幹部だけが見られる「当日入力率」の画面で見る）。

数え方は static/same_day_rate.html と同じ:
  - 遅れ = 操作日付（入力した日）− 伝票日付。0日なら当日入力
  - 伝票日付が入力日より後（未来日付）の明細は数えない。受入の消費税行も数えない
  - 工場: 受入は倉庫名、製造実績は手配先名（「第一工場 ○○」）。それ以外は「その他」
  - 昨日: 前の営業日（月曜なら金〜日）に「入力した」明細のうち、当日入力の割合（画面の「昨日のふりかえり」と同じ）
  - 当月: 伝票日付が今月の明細のうち、当日入力の割合（画面の受入実績・製造実績の月の数字と同じ）
"""
import csv
from datetime import datetime, date, timedelta
from pathlib import Path
from zoneinfo import ZoneInfo

FACS = ["第一工場", "第二工場", "第三工場", "その他"]
WD = "月火水木金土日"


def _fac_by_wh(v):
    return {"鴻巣工場第一": "第一工場", "鴻巣工場第二": "第二工場", "鴻巣工場第三": "第三工場"}.get(v, "その他")


def _fac_by_area(v):
    for f in FACS[:3]:
        if v == f or v.startswith(f):
            return f
    return "その他"


SOURCES = {
    "uke": ("受入明細出力.csv", "倉庫名", _fac_by_wh),
    "sei": ("製造実績明細出力.csv", "手配先名", _fac_by_area),
}


def _d(s):
    s = "".join(ch for ch in str(s or "") if ch.isdigit())
    if len(s) != 8:
        return None
    try:
        return date(int(s[:4]), int(s[4:6]), int(s[6:]))
    except ValueError:
        return None


def _prev_weekday(d):
    d -= timedelta(days=1)
    while d.weekday() >= 5:
        d -= timedelta(days=1)
    return d


def _rate(rows):
    # rows: [(fac, lag)]
    out = {}
    for key in ["all"] + FACS:
        rs = [lag for f, lag in rows if key == "all" or f == key]
        out[key] = round(sum(1 for lag in rs if lag == 0) * 100 / len(rs), 1) if rs else None
    return out


def build(data_dir, today=None):
    today = today or datetime.now(ZoneInfo("Asia/Tokyo")).date()
    y_from = _prev_weekday(today)
    y_to = today - timedelta(days=1)
    ym = today.strftime("%Y%m")
    res = {
        "today": today.isoformat(),
        "yLabel": (f"{y_from.month}/{y_from.day}（{WD[y_from.weekday()]}）" if y_from == y_to else
                   f"{y_from.month}/{y_from.day}（{WD[y_from.weekday()]}）〜{y_to.month}/{y_to.day}（{WD[y_to.weekday()]}）"),
        "monthLabel": f"{today.month}月",
    }
    for key, (fname, fac_col, fac_fn) in SOURCES.items():
        p = Path(data_dir) / fname
        if not p.exists():
            res[key] = None
            continue
        y_rows, m_rows = [], []
        with open(p, "r", encoding="utf-8-sig", errors="replace", newline="") as f:
            for r in csv.DictReader(f):
                if (r.get("明細区分名") or "").strip() == "消費税":
                    continue
                d0, d1 = _d(r.get("伝票日付")), _d(r.get("操作日付"))
                if not d0 or not d1:
                    continue
                lag = (d1 - d0).days
                if lag < 0 or d0 > today:
                    continue
                fac = fac_fn((r.get(fac_col) or "").strip())
                if y_from <= d1 <= y_to:
                    y_rows.append((fac, lag))
                if d0.strftime("%Y%m") == ym:
                    m_rows.append((fac, lag))
        res[key] = {"y": _rate(y_rows), "m": _rate(m_rows)}
    return res


if __name__ == "__main__":
    import json
    import sys
    print(json.dumps(build(sys.argv[1] if len(sys.argv) > 1 else "data"), ensure_ascii=False, indent=1))
