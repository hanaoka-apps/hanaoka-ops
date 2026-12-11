# hanaoka-ops で作業する AI（Claude Code・Codex など）への約束ごと

このリポジトリは、花岡車輌の社内アプリ（HANAOKA HUB とそこから開くアプリ）です。
`https://apps.hanaoka-corp.co.jp/`（Azure Static Web Apps）でそのまま社内に配信されるので、**`main` に入った変更は2〜3分で全社員の画面に出ます。**
複数の PC・アカウント・AI が同時に作業しています。作業を始める前に、このファイルと `README.md` を読んでください。

**`main` には直接 push しない。必ずブランチを作って PR を出し、マージする**（下の「変更の出し方」）。
このリポジトリは今は**誰でも見られる公開**です。実在の個人情報・実データ（CSV・JSON・Excel）・社内の機微な資料・秘密情報は、
コミットにも PR の説明にも入れない。

## 必ず守ること

1. **サインインは共通ファイル `hanaoka_auth.js` を使う。** 新しいアプリも同じ（書き方は README「認証」）。
   これを使えば、**利用ログ（開いた・見ていた時間・エラー）が自動で記録される**。アプリ側で何もしなくてよい。
2. **利用ログには画面の中身を記録しない。** 件名・顧客名・金額・検索の言葉などは入れない。
   ボタンの使われ方などを知りたいときだけ `UsageLog.log('操作名', '補足')` を足す（README「利用ログ」）。
3. **FUJIN（`fujin/`）と Sales HUB（`sales_dashboard.html`）は別の担当者（室長・部長）が作っている。**
   直す必要があるときは、作業を頼んだ人に確認してから。
   この2つは共通サインインを使っていないので、利用ログはそれぞれのサインインの後で始めている
   （FUJIN は `scripts/auth_wrapper.py` の showApp、Sales HUB は `startUsageLog`）。サインインの作りを変えるときは消さない。
   `fujin/` は画面の元ファイル（`scripts/fujin_shell.template.html`・`build_shell.py`・`auth_wrapper.py`・`build_enhanced_summary.py` の `html_tpl`・`static/`）から作る。
   元ファイルを直したら、**同じ PR で `python scripts/check_fujin_sync.py --fix` を動かし、変わった `fujin/` のファイルもコミットする**。
   日次ビルドは `fujin/` を作り直さない。忘れると PR のチェック「FUJIN 画面の作り直し漏れの確認」が失敗する（2026-12-11）。
4. **見た目は共通ファイル `hanaoka_theme.css` の変数を使う。** 色を直接書かない。ロゴは紺の角丸＋白い線（`favicon_*.svg`）。
5. **アプリはリポジトリのルートに置く**（フォルダに入れるとサインインの戻り先 `auth.html` が見つからない）。
6. **JS・CSS を直したら、読み込んでいる画面の `?v=` を上げる**（ブラウザに古いファイルが残らないように）。
7. **新しいアプリを作ったら**
   - HUB の左メニュー：`hub_sidebar.js` の `MENU`
   - HUB の「仕事を始める」のタイル：`hanaoka_hub.html`
   - 利用状況の表示名：`usage_stats.html` の `APP_NAMES`
8. **価格・送料の早見（`price_check.html`・`price_core.js`）を触るときは、先に `PRICE_CHECK_HANDOVER.md` を読む。**
   このアプリの変更は、**依頼者の了承をもらってからマージする。**
9. **製造計画・納期（`nouki_kaitou.html`・`nouki_kaitou_core.js`・`scripts/build_plan_ledger.py`）の計算の決まりを変えたら、同じ PR で `NOUKI_KAITOU_LOGIC.md` も直す**（2026/12/11 花岡専務。室長・工場が確認するため）。

## 変更の出し方

**すべての変更は「ブランチ → PR → マージ」で入れる。`main` への直接 push はしない。**
人も AI も同じ。公開の前に「main の変更がすべて PR を通ったか」を確かめていて、直接 push が1件でもあると公開が止まる。

1. 最新を取る：`git fetch origin` → `origin/main` からブランチを作る（名前の例：`claude/内容`、`fukuda/内容`）
2. ブランチにコミットして、ブランチを push する（`git push -u origin <ブランチ名>`）
3. PR を出す（`gh pr create`）。説明には次を書く
   - **説明の1行目に、作業した PC と AI**（例：`作業した PC：RPA専用機／AI：Claude Code`）。
     GitHub のアカウントは複数の PC で共有しているので、ここで名乗らないと誰の作業か分からない
   - 変更の理由
   - データの入出力が変わったか（読む・書く SharePoint のリストやファイル）
   - 公開するファイルを足した・消したか
   - ルールの例外があれば、どのルールを・誰の指示で・なぜ
4. **マージは、作業を頼んだ人の了承をもらってから。** AI が自分でマージするのは、頼んだ人が「マージして」と言ったときだけ
5. マージの前に `origin/main` が進んで食い違いが出たら、ブランチに `origin/main` を取り込む（`git merge origin/main` か、PR 画面の「Update branch」）。ほかの人の変更を消さない

- **`--force` は使わない**（main には絶対に使わない）。
- **AI が作ったコミットには印を付ける**：コミットメッセージの最後に `Co-Authored-By: Claude …`（使っている AI の名前）を入れる。
  Git の名前だけでは、人の作業と AI の作業を見分けられないため。
- **Git の名前は PC ごとに分ける**（各 PC で一度だけ `git config --global user.name "福田（RPA専用機）"` のように設定）。
  人の名前だけにしない。PC の名前の例：福田PC、RPA専用機、FAX専用機、WEB・FAX専用機
- 「main に push できない」「pull request が必要」と言われたら、それは正しい動き。上の手順でブランチと PR に出し直す。
- ファイルの改行コード（CRLF / LF）は元のファイルに合わせる。差分がファイル全体に出たら改行コードが変わっている。
- コミットメッセージ・画面の文言・コードのコメントは**日本語で、専門用語を避けて**書く（このリポジトリの書き方に合わせる）。
- サインインが要る画面は、手元では見本データを入れて確認する（本物のデータで確かめられなかったことは、そう伝える）。

## 公開（SWA）

- `main` にマージすると、**2〜3分で `https://apps.hanaoka-corp.co.jp/` に出る**。古い住所（`https://hanaoka-apps.github.io/hanaoka-ops/`）は 2026-12-07 から自動で新しい住所に移る。画面の中の住所・リンクは新しい住所で書く。
  公開は非公開リポジトリ hanaoka-deploy の GitHub Actions が行い、「main の変更がすべて PR か」「データ・秘密情報が混じっていないか」を確かめてから送る。
  **直接 push が1件でもあると、全員の公開が止まる。**
- 公開されるのは、`publish-allowlist.txt` に書いたファイルだけ。新しい画面・共通ファイルを足したら、一覧にも足す（PR の説明の「公開するファイル」に書く）。
  画面が同じ場所から読むファイル（`ship_config.json` のような設定など）も忘れずに。`.json` はファイル名をそのまま書く。
- **GitHub Actions のワークフローを新しく作らない・変えない。** `.github/workflows/notify-deploy.yml` は公開の合図を送るだけのもの（2026-11-20 福田決定）。
  データ作り・定時の処理は専用機か Power Automate で行う（既存のワークフローは順に専用機へ移す）。
- 公開の検査で止められたら、検査を緩めずにアプリ側を直す。

## どこに何があるか

- `README.md`：システム一覧、認証、利用ログ、デザイン、データソース
- `hanaoka_auth.js`：共通サインイン（利用ログの開始と、利用状況の管理者の名簿もここ）
- `usage_log.js` / `usage_stats.html`：利用ログの記録 / 管理者用の集計
- `hub_sidebar.js`：HUB と一部のアプリの左メニュー。`nav.js`：スケジュール・支払・会計・給与の左メニュー
