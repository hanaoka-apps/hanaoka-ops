#!/usr/bin/env python3
"""納期確認画面 (plan_ledger.json) を生成する。

目的:
  営業・業務センターが工場に聞かずに納期の目安を答えられるよう、
  型式 → 部品(フレーム／ハンドル／キャスター) または 完成品(第3工場リフト等) について
  日別の入出と予測在庫・回答可能数を出す元データを作る。(弟・尚さん設計の画面 + 2026-10 雅さん確認ルール)

入力(data/ = download_shared_masters.py の取得先):
  item_history.json(build_item_history.py出力) / 生産計画出力.csv / 品目マスタ.csv / 有効在庫一覧表.csv /
  構成マスタ.csv / 確定済_工程手配一覧.csv / 未確定_購買手配データ.csv

数量の考え方(確定・仮説の区別は画面の「数字の出どころ」にも記載):
  入(供給)
    plan : 生産計画(K製番)の残。状態「手配確定」と「手配予定」を区別。計画日が過去で未完成=付け替え漏れ(当日中に先へずらすルール違反)
    conf : 確定済み手配の残。社内/外注工程は 確定済_工程手配一覧 の最終工程行(M・J製番。K製番は計画側で数える)、
           購買品は item_history の確定発注残。納期が過去のものは「遅れ」として元の納期の列に置く
           (表示期間より前は -1＝画面の「それ以前」列)。予測在庫では「まだ入る」とみなして本日に足す
    unc  : 所要量計算の未確定手配(未確定_購買手配データ、M製番の最終工程/購買行)。納期が過去のものは件数だけ警告
    実績 : 製造報告(K/M別)・受入
  出(需要)
    req  : 親品目の組立による使用予定(所要量の考え方。親の在庫は所要量計算で差し引き済み)
           = 親のK計画残 × 取数 + 親の確定手配残(子部品登録行) × 取数 + 親の未確定手配(子部品登録行) × 取数
    ord  : 参考。親機種の受注残 × 取数(出荷予定日)。計算には使わず、客先の確認用
    完成品(リフト等)は自品目の受注残(出荷予定日)を出とする
    使用実績: 親の完組での使用 / 完成品は売上(出荷)
  在庫: 有効在庫一覧表の現在庫(全社)。品目コードが無いため品目名で突き合わせ

出力: data/plan_ledger.json (公開Pagesに置かず upload_fujin_data.py で SharePoint へ)
"""
import csv
import io
import json
import unicodedata
from collections import defaultdict
from datetime import date, datetime, timedelta
from pathlib import Path

BASE = Path(__file__).resolve().parent
if BASE.name == "scripts":
    BASE = BASE.parent
DATA = BASE / "data"

PAST_DAYS = 14      # 表示する過去日数
FUTURE_DAYS = 100   # 表示する先の日数(まとめ計画を拾えるよう長め)
FRAME_KEY = "ﾌﾚｰﾑ FULL ASSY"
HANDLE_KEY = "ﾊﾝﾄﾞﾙ FULL ASSY"



def _pick_stock_row(rows):
    """有効在庫一覧表で同じ品目名が複数行あるときに、使う1行を選ぶ（2026-12-07）。
    RPA の出力を「予定があるもののみ」から全件に変えたため、同名の行が増えた。
    1) 入庫予定か出庫予定がある行を優先（全件化の前に使っていた行と同じになる。複数なら最後の行）
    2) どれも予定が無ければ、現在庫が0でない最後の行
    3) それも無ければ最後の行
    rows: (現在庫, 入庫予定, 出庫予定, 中身) の並び。中身を返す。"""
    planned = [r for r in rows if (r[1] or 0) != 0 or (r[2] or 0) != 0]
    if planned:
        return planned[-1][3]
    nonzero = [r for r in rows if (r[0] or 0) != 0]
    return (nonzero or rows)[-1][3]

def nk(s):
    return unicodedata.normalize("NFKC", s or "").strip()


def sf(s):
    try:
        return float(str(s).replace(",", "").strip() or 0)
    except ValueError:
        return 0.0


def pd(s):
    s = (s or "").replace("/", "").replace("-", "").strip()
    if len(s) != 8 or not s.isdigit() or s in ("00000000", "99999999"):
        return None
    try:
        return date(int(s[:4]), int(s[4:6]), int(s[6:8]))
    except ValueError:
        return None


def read_dicts(path):
    """UTF-8 BOM / タブorカンマ 自動判定。列名の前後空白と全角スペースのゆれを吸収した dict を返す"""
    if not path.exists():
        print(f"[WARN] {path.name} が無い")
        return []
    with open(path, "r", encoding="utf-8-sig", errors="replace") as f:
        head = f.readline()
        f.seek(0)
        delim = "\t" if head.count("\t") > head.count(",") else ","
        rows = []
        for r in csv.DictReader(f, delimiter=delim):
            rows.append({nk(k).replace(" ", ""): (v or "").strip().strip('"') for k, v in r.items() if k})
        return rows


def g(r, *keys):
    for k in keys:
        v = r.get(nk(k).replace(" ", ""))
        if v not in (None, ""):
            return v
    return ""


def main():
    ih = json.loads((DATA / "item_history.json").read_text(encoding="utf-8"))
    items_h = ih["items"]
    today = datetime.strptime(ih["as_of"], "%Y/%m/%d").date()
    start, end = today - timedelta(days=PAST_DAYS), today + timedelta(days=FUTURE_DAYS)
    DATES = [start + timedelta(i) for i in range((end - start).days + 1)]
    di = {d: i for i, d in enumerate(DATES)}
    T = di[today]
    # 遅れ分の置き場所: 本日が土日なら次の平日(会社カレンダーの祝日は未考慮)
    nb = today
    while nb.weekday() >= 5:
        nb += timedelta(days=1)
    LB = di[nb]

    def pidx(d):
        """過去の遅れを元の日付の列に置く。表示期間より前なら -1（画面の「それ以前」列）"""
        if d < start:
            return -1
        return idx(d)

    def idx(d, clamp_past=True):
        """日付→列番号。過去(表示開始より前)は clamp_past なら本日扱いにせず None"""
        if d is None:
            return None
        if d < start:
            return None
        if d > end:
            return None
        return di[d]

    # ---- マスタ
    master = {}
    for r in read_dicts(DATA / "品目マスタ.csv"):
        c = g(r, "品目ｺｰﾄﾞ", "品目コード")
        if not c:
            continue
        master[c] = {
            "name": nk(g(r, "品目名")), "big": nk(g(r, "大分類名")), "gyomu": g(r, "業務納期確認名"),
            "idx": nk(g(r, "品目名索引")).replace(" ", ""),   # 索引（例 Hメッキ＝ハンドル・袖・支柱のメッキ品。2026-12-02 栗原さん）
            "safety": sf(g(r, "安全在庫数")), "plan_flag": g(r, "生産計画区分名"),
            # 使用禁止日が先の日付（例 2026/12/31。v27 への切り替えで旧型式に入っている）なら、その日まではまだ使える
            "banned": bool(pd(g(r, "使用禁止日"))) and pd(g(r, "使用禁止日")) <= today, "lt": sf(g(r, "累積ﾘｰﾄﾞﾀｲﾑ", "累積リードタイム")),
            "unit": nk(g(r, "単位")),
        }

    # ---- 在庫(全社・品目名で突合)
    stock = {}
    p = DATA / "有効在庫一覧表.csv"
    if p.exists():
        # 2026-12-07: RPA の全件出力は Shift-JIS(cp932)。UTF-8 で読めなければ cp932 で読む
        _raw = p.read_bytes()
        try:
            _txt = _raw.decode("utf-8-sig")
        except UnicodeDecodeError:
            _txt = _raw.decode("cp932", errors="replace")
        rows = list(csv.reader(io.StringIO(_txt)))
        hi = next((i for i, r in enumerate(rows) if r and nk(r[0]) == "品目名"), None)
        if hi is not None:
            h = {nk(k): i for i, k in enumerate(rows[hi])}
            _by = {}
            for r in rows[hi + 1:]:
                if r and r[0].strip():
                    gg = lambda k: r[h[k]] if k in h and h[k] < len(r) else ""
                    cur = sf(gg("現在庫数"))
                    _by.setdefault(nk(r[0]), []).append((cur, sf(gg("入庫予定数")), sf(gg("出庫予定数")), cur))
            stock = {k: _pick_stock_row(v) for k, v in _by.items()}
    stock_mtime = ""
    if (DATA / "_stock_mtime.txt").exists():
        stock_mtime = (DATA / "_stock_mtime.txt").read_text(encoding="utf-8").strip()[:16]

    # ---- BOM 親→子, 子→親
    # 2026-11-18 修正: 同一(親,子)の重複行を加算していたため取数が重複行数倍に膨らんでいた。
    # build_seiban_gantt.py 等と同じく 重複は先頭1件のみ / ダミー・展開ストップ除外 / 製番別構成は混ぜない。
    bom = defaultdict(dict)
    for r in read_dicts(DATA / "構成マスタ.csv"):
        pa, ch = g(r, "親品目ｺｰﾄﾞ"), g(r, "子品目ｺｰﾄﾞ")
        if not pa or not ch:
            continue
        if ch in bom[pa]:
            continue
        if g(r, "ﾀﾞﾐｰ構成区分") not in ("", "0") or g(r, "展開ｽﾄｯﾌﾟ区分") not in ("", "0"):
            continue
        sb = g(r, "製番")
        if sb and sb not in ("0", "000000000000", "0000000000-00"):
            continue
        fb = pd(g(r, "使用禁止日"))
        if fb and fb <= today:
            continue
        ex = pd(g(r, "失効日"))
        if ex and ex < today:
            continue
        num, den = sf(g(r, "取数(分子)")), sf(g(r, "取数(分母)")) or 1
        if num <= 0:
            continue
        bom[pa][ch] = num / den  # 先頭1件の取数 (加算しない)
    parents_of = defaultdict(dict)
    for pa, chs in bom.items():
        for ch, q in chs.items():
            parents_of[ch][pa] = q

    # ---- 生産計画
    plans = defaultdict(list)
    plan_upd = {}
    for r in read_dicts(DATA / "生産計画出力.csv"):
        c = g(r, "品目ｺｰﾄﾞ")
        d = pd(g(r, "生産計画日付"))
        if not c or not d:
            continue
        plans[c].append({"d": d, "sb": g(r, "製番"), "q": sf(g(r, "生産計画数量")), "done": sf(g(r, "完成済数")),
                         "st": g(r, "製番状態区分名")})
        od = pd(g(r, "操作日付"))
        if od and (c not in plan_upd or od > plan_upd[c]):
            plan_upd[c] = od

    # ---- 確定済み工程手配(最終工程=供給 / 子部品登録行=親の使用)
    conf_proc = defaultdict(list)
    conf_parent_use = defaultdict(list)
    for r in read_dicts(DATA / "確定済_工程手配一覧.csv"):
        c = g(r, "品目コード")
        if not c:
            continue
        if "完納" in g(r, "手配強制完納区分") and "未完" not in g(r, "手配強制完納区分"):
            continue
        qty = sf(g(r, "手配数量(在庫単位)", "手配数量"))
        done = sf(g(r, "報告済数量(在庫単位)", "報告済数量"))
        rem = qty - done
        if rem <= 0:
            continue
        sb = g(r, "製番")
        due = pd(g(r, "手配納期(年月日）", "手配納期(年月日)"))
        # 最終工程行のうち K製番は生産計画の行で数える。M（所要量）・J（受注）はここで数える
        if "最終工程" in g(r, "最終工程区分") and not sb.startswith("K"):
            conf_proc[c].append({"d": due, "q": rem, "sb": sb, "who": nk(g(r, "手配先略称")), "proc": nk(g(r, "工程略称")),
                                 "od": pd(g(r, "手配日付（年月日）", "手配日付(年月日)")), "no": g(r, "手配番号"),
                                 "tq": qty, "done": done})
        if "あり" in g(r, "子部品登録区分"):
            ud = pd(g(r, "子部品出庫予定日(年月日)", "子部品出庫予定日（年月日）")) or due
            conf_parent_use[c].append({"d": ud, "q": rem, "sb": sb})

    # ---- 未確定手配(所要量計算の結果)
    unc_sup = defaultdict(list)
    unc_parent_use = defaultdict(list)
    seen = set()
    for r in read_dicts(DATA / "未確定_購買手配データ.csv"):
        c = g(r, "品目コード")
        if not c:
            continue
        qty = sf(g(r, "手配数量"))
        if qty <= 0:
            continue
        sb = g(r, "製番", "内部製番")
        due = pd(g(r, "手配納期(年月日）", "手配納期(年月日)"))
        plan_d = pd(g(r, "手配予定日（年月日）", "手配予定日(年月日)"))
        final = "最終工程" in g(r, "最終工程区分") or "購買" in g(r, "手配データ区分")
        if final and not sb.startswith("K"):  # K製番は生産計画側で数える
            key = (c, sb, g(r, "手配番号"), due)
            if key not in seen:
                seen.add(key)
                unc_sup[c].append({"d": due or plan_d, "q": qty, "sb": sb, "who": nk(g(r, "手配先略称")),
                                   "kind": "購買" if "購買" in g(r, "手配データ区分") else "工程"})
        if "あり" in g(r, "子部品登録区分"):
            ud = pd(g(r, "子部品出庫予定日（年月日）", "子部品出庫予定日(年月日)")) or plan_d
            unc_parent_use[c].append({"d": ud, "q": qty, "sb": sb})

    # ---- 対象品目の決定
    frames = {c for c, m in master.items() if FRAME_KEY in m["gyomu"] and not m["banned"]}
    handles_all = {c for c, m in master.items() if HANDLE_KEY in m["gyomu"] and not m["banned"]}
    # 仮説: キャスター本体は名称に「固定キャスター」「自在キャスター」を含む(キャスターストッパー等の付属品は除外)
    is_caster = lambda c: c in master and ("固定キャスター" in master[c]["name"] or "自在キャスター" in master[c]["name"])

    def is_model(c):
        m = master.get(c)
        return bool(m) and not m["banned"] and m["big"] not in ("", "部品", "輸入仕入", "運賃・クレーム他") \
            and c not in frames and c not in handles_all

    models = {}
    for fc in frames:
        for pa, q in parents_of.get(fc, {}).items():
            if not is_model(pa):
                continue
            parts = []
            for ch, per in bom.get(pa, {}).items():
                if ch in frames:
                    parts.append((ch, per, "frame"))
                elif ch in handles_all or ("ハンドル" in master.get(ch, {}).get("name", "") and "FullASSY".lower() in master.get(ch, {}).get("name", "").replace(" ", "").lower()):
                    parts.append((ch, per, "handle"))
                elif is_caster(ch):
                    parts.append((ch, per, "caster"))
            if parts:
                models[pa] = parts

    # ---- ハンドルは部材（メッキ品）で見る（2026-12-02 尚さん指示・栗原さん確認）
    #   工場はハンドルを完成（FullASSY）では在庫せず、メッキ品などの部材で持ち、出荷のときに組み立てる。
    #   対象は品目マスタの索引が「Hメッキ」の品目（「＊＊＊/＊＊＊-＊＊ﾊﾝﾄﾞﾙ/ﾒｯｷ」、＊＊-P・上部袖・支柱も同じ）。
    #   型式の構成を下までたどり（フレームの下は見ない）、Hメッキ の品目を取数を掛け合わせて部品にする。
    #   途中の組立品（FullASSY など）は「通り道」として、メッキ品の出は型式（など通り道の外の親）から数え、
    #   通り道の組立品に残っている在庫は、中のメッキ品の数に直して足す。
    #   Hメッキ が無い型式（ステンレスの SA・SL など）は、FullASSY の子の「ハンドル」本体で見る。それも無ければ今までどおり。
    def is_hm(c):
        return master.get(c, {}).get("idx", "") == "Hメッキ"

    def find_hm(c, mul=1.0, depth=0, path=()):
        out = {}
        if depth > 5:
            return out
        for ch, q in bom.get(c, {}).items():
            if ch in frames or master.get(ch, {}).get("banned"):
                continue
            if is_hm(ch):
                per0, p0 = out.get(ch, (0.0, set()))
                out[ch] = (per0 + mul * q, p0 | set(path))
            else:
                for k, (per, pth) in find_hm(ch, mul * q, depth + 1, path + (ch,)).items():
                    per0, p0 = out.get(k, (0.0, set()))
                    out[k] = (per0 + per, p0 | pth)
        return out

    def plating_of_handle(h):
        if "FULLASSY" not in master.get(h, {}).get("name", "").replace(" ", "").upper():
            return None, None
        kids = [(ch, q, master.get(ch, {}).get("name", "")) for ch, q in bom.get(h, {}).items()
                if ch in master and not master[ch].get("banned")]
        for ch, q, nm in kids:
            if "メッキ" in nm and "戻" not in nm:
                return ch, q
        for ch, q, nm in kids:
            if "ハンドル" in nm and "銘板" not in nm and "ネジ" not in nm and "材" not in nm:
                return ch, q
        return None, None

    through = defaultdict(set)        # メッキ品 → 通り道の組立品（FullASSY など）
    for pa, parts in models.items():
        hm = find_hm(pa)
        hm_paths = set().union(*[p for _, p in hm.values()]) if hm else set()
        new = []
        for ch, per, k in parts:
            if k == "handle":
                if is_hm(ch) or ch in hm_paths:
                    continue                      # Hメッキ の品目に置きかえる（下で足す）
                if not hm:
                    pc, q = plating_of_handle(ch)  # ステンレスなど
                    if pc:
                        through[pc].add(ch)
                        new.append((pc, per * q, "handle"))
                        continue
            new.append((ch, per, k))
        for c, (per, pth) in hm.items():
            through[c] |= pth
            new.append((c, per, "handle"))
        models[pa] = new

    # ---- 構成部品まで見る型式（2026-12-03 尚さん指示）
    #   ・AB・GB・AST の付く型式：フレーム・ハンドル・キャスターのほか、ブレーキなどの構成部品も在庫で引き当てる
    #   ・キャリエースなど、完成品そのものに在庫が無い完成品：中の部品（例 CA フレーム）で見る
    #   在庫の無い組立品（ブレーキ FullASSY など）は下へたどり、在庫の行がある部品を取数を掛けて部品にする。
    #   ねじ・ワッシャ類（品目コードが N・W・B で始まる／名前がナット・ワッシャ・ボルト・ねじ・座金・ビスなど）は見ない
    SCREW_WORDS = ("ナット", "ワッシャ", "ボルト", "ネジ", "ねじ", "座金", "ビス", "平W", "割ピン", "ばね座金", "止め輪", "止輪")

    def is_screw(c):
        nm = master.get(c, {}).get("name", "")
        return c[:1] in ("N", "W", "B") or any(w in nm for w in SCREW_WORDS)

    def stocked(c):
        return master.get(c, {}).get("name", "") in stock

    def stocked_parts(c, mul=1.0, depth=0, path=()):
        out = {}
        if depth > 5:
            return out
        for ch, q in bom.get(c, {}).items():
            if ch not in master or master[ch].get("banned") or is_screw(ch) or ch in frames:
                continue
            if stocked(ch):
                per0, p0 = out.get(ch, (0.0, set()))
                out[ch] = (per0 + mul * q, p0 | set(path))
            else:
                for k, (per, pth) in stocked_parts(ch, mul * q, depth + 1, path + (ch,)).items():
                    per0, p0 = out.get(k, (0.0, set()))
                    out[k] = (per0 + per, p0 | pth)
        return out

    def contained(a, c, depth=0):
        """組立品 a の 1 個に、品目 c が何個入っているか"""
        if depth > 6:
            return 0.0
        n = 0.0
        for ch, q in bom.get(a, {}).items():
            n += q if ch == c else q * contained(ch, c, depth + 1)
        return n

    def is_prep(c):
        b = c.split("/")[0]
        if b.lower().endswith("v27"):
            b = b[:-3]
        return b.endswith(("AB", "GB", "AST"))

    for pa, parts in list(models.items()):
        if not is_prep(pa):
            continue
        have = [ch for ch, _, _ in parts]
        new = list(parts)
        for ch, q in bom.get(pa, {}).items():
            if ch not in master or master[ch].get("banned") or ch in frames or ch in have or is_caster(ch) or is_screw(ch):
                continue
            if any(contained(ch, h) > 0 for h in have) or ch in handles_all:
                continue                                  # ハンドルなど、もう見ている部品の組立品
            if stocked(ch):
                new.append((ch, q, "part"))
            else:
                for k, (per, pth) in stocked_parts(ch, q, 0, (ch,)).items():
                    if k in have:
                        continue
                    through[k] |= pth                     # 出は型式から数える（在庫の無い組立品は通り越す）
                    new.append((k, per, "part"))
        models[pa] = new

    def demand_parents(c):
        """出を数える親 { 親: 取数 }。通り道の組立品は通り越して、その親（型式など）まで上がる"""
        out, thr = {}, through.get(c, set())

        def up(x, mul, depth):
            for pa, per in parents_of.get(x, {}).items():
                if pa in thr and depth < 6:
                    up(pa, mul * per, depth + 1)
                else:
                    out[pa] = out.get(pa, 0) + mul * per
        up(c, 1.0, 0)
        return out

    products = {c for c, m in master.items() if m["plan_flag"] == "行う" and not m["banned"]
                and c not in frames and c not in handles_all
                and any(start <= p["d"] <= end for p in plans.get(c, []))}
    # 納期回答に出す完成品（フレーム・台車の構成ではなく、FUJIN の完成品の在庫・計画・注残だけで答える型式）。
    # 生産計画が期間に無くても入れる（2026-12-03 尚さん指示：キャリエース・シャリエワゴン）
    ANSWER_PRODUCTS = ["CA1", "CA2", "CW-T2", "CW-T3", "CWH-T2", "CWH-T3"]
    # 完成品の在庫が先、足りない分は本体（中の在庫部品）で組む型式（2026-12-04 尚さん指示：PC90。本体の多くは輸入品で、入荷日が大事）
    #   ペダルブレーキ（PB）のオプション：OP/DAPB・OP/DGPB・OP/XAPB など、OP/ 機種 PB で始まるコードすべて（v27・/T・PB2 も）。
    #   使用禁止のコード（例 OP/XA-PB）は入れない。ダンディX の UX*-LSC-PB 型式は見ない（2026-12-04 尚さん指示）
    ALT_PRODUCTS = ["PC-90", "PC-90B", "PC-90/T", "PC-90B/T"]
    ALT_PRODUCTS += sorted(c for c, m in master.items()
                           if c.startswith("OP/") and "PB" in c[3:9] and c[3:].split("PB")[0].isalpha() and not m["banned"])
    CONSUMABLE_WORDS = ("梱包", "シール", "スプレ", "アロンアルフ", "チュ-ブ", "チューブ", "ビニ", "ビ二")

    def alt_parts(c):
        out, src = {}, c
        if not bom.get(c):                                # 構成が無いときは、同じ名前の別コードの構成を使う
            nm0 = master.get(c, {}).get("name", "")
            src = next((x for x, mx in master.items() if x != c and mx["name"] == nm0 and bom.get(x)), c)
        for k, (per, _) in stocked_parts(src).items():
            nm = master.get(k, {}).get("name", "")
            if not any(w in nm for w in CONSUMABLE_WORDS):
                out[k] = per
        return out

    # 決めた部品だけで見る型式（2026-12-07 尚さん指示）。CA1・CA2 は本体の在庫で見ず、CA フレーム・車軸・タイヤの在庫で見る。
    #   数は構成マスタの子の数（無ければ 1）。CA2 はエアーなので車軸・タイヤが CA1 と別コード（構成マスタのとおり）
    FIXED_PARTS = {
        "CA1": ["61070901001", "61070930001", "M00219"],                # CA フレーム・CA-1用 車軸・W-150 タイヤのみ
        "CA2": ["61070901001", "61073030001", "M00220", "M00221"],      # CA フレーム・CA-2 の車軸・タイヤ（要確認）
    }
    # 部品（または完成品）がそろってから出荷までの日数（営業日）。2026-12-07 尚さん指示：
    #   CA1・CA2 は在庫があれば受注後1週間（5営業日）、シャリエワゴン（CW・CWH の T2・T3）は完成品の在庫があれば受注後2〜3日（3営業日で答える）
    ANSWER_LT = {"CA1": 5, "CA2": 5, "CW-T2": 3, "CW-T3": 3, "CWH-T2": 3, "CWH-T3": 3}
    SELF_ONLY = {"CW-T2", "CW-T3", "CWH-T2", "CWH-T3"}                   # 完成品（本体）の在庫だけで見る（同じ名前の /G も含む）

    def fixed_parts(c):
        return [(k, float(bom.get(c, {}).get(k) or 1)) for k in FIXED_PARTS.get(c, []) if k in master and not master[k]["banned"]]

    ANSWER_PRODUCTS = ANSWER_PRODUCTS + ALT_PRODUCTS
    products |= {c for c in ANSWER_PRODUCTS if c in master and not master[c]["banned"]}

    kind_of = {}
    for c in frames:
        kind_of[c] = "frame"
    for parts in models.values():
        for ch, _, k in parts:
            kind_of.setdefault(ch, k)
    for c in products:
        kind_of.setdefault(c, "product")
        if c in FIXED_PARTS:
            for k, _ in fixed_parts(c):
                kind_of.setdefault(k, "part")
        elif c in SELF_ONLY:
            pass
        elif c in ALT_PRODUCTS:
            for k in alt_parts(c):
                kind_of.setdefault(k, "part")
        elif c in ANSWER_PRODUCTS and not stocked(c):
            for k, (per, pth) in stocked_parts(c).items():
                kind_of.setdefault(k, "part")

    # ---- メッキ品(フレームFULL ASSYの子孫で名称に「ﾒｯｷ」)
    def find_plating(fc):
        frontier, depth = [fc], 0
        while frontier and depth < 3:
            nxt = []
            for x in frontier:
                for ch in bom.get(x, {}):
                    nm = master.get(ch, {}).get("name", "")
                    if "メッキ" in nm and "戻" not in nm:
                        return ch
                    nxt.append(ch)
            frontier, depth = nxt, depth + 1
        return None

    # ---- 品目ごとのイベント
    def item_events(c, kind):
        ev = []  # [dateIdx, type, qty, info]
        late = {"plan": 0.0, "conf": 0.0, "unc": 0}
        it = items_h.get(c, {})
        for p in plans.get(c, []):
            i = idx(p["d"])
            rem = p["q"] - p["done"]
            firm = "確定" in p["st"]
            if p["d"] < today and rem > 0 and "完了" not in p["st"]:
                late["plan"] += rem
                ev.append([LB, "planLate", rem, {"sb": p["sb"], "d": p["d"].isoformat(), "st": p["st"], "q": p["q"], "done": p["done"]}])
            if i is not None:
                ev.append([i, "plan", p["q"], {"sb": p["sb"], "done": p["done"], "st": p["st"], "firm": firm}])
        for r in it.get("production", []):
            d = pd(r.get("date"))
            i = idx(d)
            if i is None or d > today:
                continue
            sb = str(r.get("seiban", ""))
            q = sf(r.get("reported_qty"))
            if q <= 0:
                continue
            ev.append([i, "actK" if sb.startswith("K") else "actM", q, {"sb": sb, "no": r.get("tehai_no", ""), "proc": r.get("process_name", "")}])
        for r in it.get("receipts", []):
            d = pd(r.get("date"))
            i = idx(d)
            if i is None or d > today:
                continue
            q = sf(r.get("qty"))
            if q <= 0:
                continue
            ev.append([i, "rcv", q, {"who": r.get("supplier", ""), "sb": r.get("seiban", ""), "hat": r.get("hat_no", ""), "arr": r.get("arrival_no", "")}])
        for r in conf_proc.get(c, []):
            d = r["d"] or today
            if d < today:
                late["conf"] += r["q"]
            i = pidx(d) if d < today else idx(d)
            if i is not None:
                ev.append([i, "conf", r["q"], {"sb": r["sb"], "who": r["who"], "late": d < today, "due": d.isoformat(),
                                               "od": r["od"].isoformat() if r["od"] else "", "no": r["no"], "tq": r["tq"], "done": r["done"]}])
        for r in it.get("purchase_orders_conf", []):
            d = pd(r.get("date")) or today
            q = sf(r.get("qty"))
            if q <= 0:
                continue
            if d < today:
                late["conf"] += q
            i = pidx(d) if d < today else idx(d)
            if i is not None:
                ev.append([i, "conf", q, {"sb": r.get("seiban", ""), "who": r.get("supplier", ""), "late": d < today, "due": d.isoformat(),
                                          "od": r.get("order_date", ""), "hat": r.get("hat_no", "")}])
        for r in unc_sup.get(c, []):
            d = r["d"] or today
            if d < today:
                late["unc"] += 1
                continue
            i = idx(d)
            if i is not None:
                ev.append([i, "unc", r["q"], {"sb": r["sb"], "who": r["who"], "k": r["kind"]}])
        # 出
        if kind == "product":
            for o in it.get("sales_orders", []):
                q = sf(o.get("remaining_qty"))
                if q <= 0:
                    continue
                d0 = pd(o.get("shipment_date") or o.get("due")) or today
                i = pidx(d0) if d0 < today else idx(d0)
                if i is not None:
                    ev.append([i, "req", q, {"c": o.get("customer", ""), "no": o.get("order_no", ""), "due": o.get("due", ""), "late": d0 < today}])
            for s in it.get("sales", []):
                d = pd(s.get("date"))
                i = idx(d)
                if i is not None and d <= today:
                    ev.append([i, "use", sf(s.get("qty")), {"c": s.get("customer", ""), "sales": s.get("sales_no", ""),
                                                             "ship": s.get("shipment_no", ""), "sb": s.get("seiban", "")}])
        else:
            for pa, per in demand_parents(c).items():
                if master.get(pa, {}).get("banned"):
                    continue
                for p in plans.get(pa, []):
                    rem = p["q"] - p["done"]
                    if rem <= 0 or p["d"] < today or "完了" in p["st"]:
                        continue
                    i = idx(p["d"])
                    if i is not None:
                        ev.append([i, "req", rem * per, {"p": pa, "sb": p["sb"], "per": per, "src": "親の計画"}])
                for r in conf_parent_use.get(pa, []):
                    d = r["d"] or today
                    i = pidx(d) if d < today else idx(d)
                    if i is not None:
                        ev.append([i, "req", r["q"] * per, {"p": pa, "sb": r["sb"], "per": per, "src": "親の確定手配", "late": d < today, "due": d.isoformat()}])
                for r in unc_parent_use.get(pa, []):
                    d = r["d"] or today
                    if d < today:
                        continue
                    i = idx(d)
                    if i is not None:
                        ev.append([i, "req", r["q"] * per, {"p": pa, "sb": r["sb"], "per": per, "src": "親の未確定手配"}])
                for o in items_h.get(pa, {}).get("sales_orders", []):
                    q = sf(o.get("remaining_qty"))
                    if q <= 0:
                        continue
                    d0 = pd(o.get("shipment_date") or o.get("due")) or today
                    i = pidx(d0) if d0 < today else idx(d0)
                    if i is not None:
                        ev.append([i, "ord", q * per, {"p": pa, "c": o.get("customer", ""), "no": o.get("order_no", ""), "q": q, "per": per, "due": o.get("due", "")}])
            for r in it.get("consumption", []):
                d = pd(r.get("date"))
                i = idx(d)
                if i is not None and d <= today:
                    ev.append([i, "use", sf(r.get("qty")), {"p": r.get("parent_code", ""), "per": sf(r.get("qty_per")) or 1,
                                                             "sb": r.get("parent_seiban", ""), "no": r.get("parent_tehai_no", ""),
                                                             "proc": r.get("process_name", "")}])
        return ev, late

    # 同じ名前の別コード（例 CW-T2 と CW-T2/G）。在庫は名前でまとまるので、完成品は計画・注残・受注もまとめて見る
    #（2026-12-04 尚さん指示：工場からの発注の納期が入庫予定）
    codes_of_name = defaultdict(list)
    for c0, m0 in master.items():
        if not m0.get("banned"):
            codes_of_name[m0["name"]].append(c0)

    out_items = {}
    for c, kind in kind_of.items():
        m = master.get(c)
        if not m:
            continue
        ev, late = item_events(c, kind)
        if kind == "product":
            als = [al for al in codes_of_name.get(m["name"], []) if al != c and al not in kind_of]
            for al in als:
                aev, alate = item_events(al, kind)
                for e in aev:
                    e[3] = dict(e[3], alias=al)
                ev += aev
                for k in late:
                    late[k] += alate.get(k, 0)
            if als:
                ev.sort(key=lambda e: e[0])
        nm = m["name"]
        upcoming = [p for p in plans.get(c, []) if today <= p["d"] <= today + timedelta(days=14)]
        rec = {
            "code": c, "name": nm, "kind": kind, "grp": m["big"] or "", "unit": m["unit"], "safety": m["safety"],
            "stock": stock.get(nm, 0.0), "stockFound": nm in stock, "lt": m["lt"],
            "planUpd": plan_upd[c].isoformat() if c in plan_upd else "",
            "planned": m["plan_flag"] == "行う", "noPlan14": m["plan_flag"] == "行う" and not upcoming,
            "late": late, "ev": ev, "parents": len(demand_parents(c)),
        }
        if through.get(c):
            rec["assy"] = sorted(through[c])          # このメッキ品を中に持つ組立品（画面の説明用）
            # 組立品（FullASSY など）のまま残っている在庫も、中のメッキ品の数に直して足す
            extra = 0.0
            for fa in through[c]:
                fs = stock.get(master.get(fa, {}).get("name", ""), 0.0)
                if fs > 0:
                    extra += fs * contained(fa, c)
            rec["stockPlating"] = rec["stock"]
            rec["stockAssy"] = extra
            rec["stock"] = rec["stock"] + extra
        if kind == "frame":
            pc = find_plating(c)
            if pc and pc in master:
                pev, _ = item_events(pc, "plating")
                rec["plating"] = {"code": pc, "name": master[pc]["name"],
                                  "ev": [e for e in pev if e[1] in ("conf", "unc", "actK", "actM", "rcv") and e[2] > 0]}
        out_items[c] = rec

    out_models = {}
    for pa, parts in models.items():
        m = master[pa]
        out_models[pa] = {"name": m["name"], "grp": m["big"], "lt": m["lt"], "stock": stock.get(m["name"]),
                          "parts": [[ch, round(per, 4), k] for ch, per, k in parts if ch in out_items]}
    for c in products:
        if c in out_items:
            m = master[c]
            parts = [[c, 1, "product"]]
            alt = None
            if c in FIXED_PARTS:
                fp = [[k, round(per, 4), "part"] for k, per in fixed_parts(c) if k in out_items]
                if fp:
                    parts = fp
            elif c in SELF_ONLY:
                pass                                      # 完成品の在庫だけ
            elif c in ALT_PRODUCTS:
                alt = [[k, round(per, 4), "part"] for k, per in alt_parts(c).items() if k in out_items] or None
            elif c in ANSWER_PRODUCTS and not stocked(c):
                sp = [[k, round(per, 4), "part"] for k, (per, _) in stocked_parts(c).items() if k in out_items]
                if sp:
                    parts = sp                            # 完成品に在庫が無い（組んで出す）ものは中の部品で見る（例 CA1 → CA フレーム）
            out_models[c] = {"name": m["name"], "grp": m["big"], "lt": ANSWER_LT.get(c, 0), "stock": stock.get(m["name"]),
                             "parts": parts, "self": True}
            if alt:
                out_models[c]["alt"] = alt                # 完成品で足りない分は、この部品（本体など）で組む
                out_models[c]["altLt"] = m["lt"] or 0     # 組む日数（品目マスタのリードタイム）

    payload = {"asOf": today.isoformat(), "stockAsOf": stock_mtime, "dates": [d.isoformat() for d in DATES],
               "today": T, "items": out_items, "models": out_models}
    DATA.mkdir(exist_ok=True)
    p = DATA / "plan_ledger.json"
    p.write_text(json.dumps(payload, ensure_ascii=False, separators=(",", ":")), encoding="utf-8")
    cnt = defaultdict(int)
    for r in out_items.values():
        cnt[r["kind"]] += 1
    print(f"[出力] {p} ({p.stat().st_size:,} bytes) 品目 {dict(cnt)} / 型式 {len(out_models)}")
    miss = [c for c, r in out_items.items() if not r["stockFound"]]
    if miss:
        print(f"[WARN] 有効在庫一覧表に品目名が無く現在庫0扱い: {len(miss)}件 例 {miss[:8]}")


if __name__ == "__main__":
    main()
