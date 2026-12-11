# RPA専用機 セットアップ・運用資料

このファイルは、RPA専用機（PADでSMILEなどを操作するPC）を**新しく用意する／入れ替える**ときに、
そのPCのClaude Codeがリポジトリを取得した直後に読んで、仕組み・やることを把握するための資料です。
最初に「`scripts/rpa_setup/新PC引き継ぎ.md` を読んで、書かれている順に進めて」と指示してください。

## 目的と仕組み

各アプリ（どのPCからでも）からの依頼で、RPA専用機がPADフローを**1件ずつ順番に**実行する。
最初のジョブは、日報締め後の「SMILE出力 → 営業日報ダッシュボード反映」（`sales_master`）。

```
[各アプリ]  rpa_queue.js で依頼
   │ SharePoint の SharedMasters/_rpa_queue/pending/ に依頼ファイルを1件置く
   │   例: 20261009T101650123Z_sales_master_ab12.json（名前順＝依頼順）
   ▼ (OneDrive同期)
[RPA専用機] scripts/rpa_queue_worker.ps1（タスクスケジューラーでログオン時に常駐）
   │ 30秒ごとに pending を確認し、古い順に1件ずつ実行（同じジョブはまとめて1回）
   │ pending → running → done / failed とフォルダを移し、状態・エラーを書き込む
   │ ジョブの中身は scripts/rpa_jobs.json（毎回GitHubのmainから取得）:
   │   PADフローをURIで起動 → outputs のファイルがすべて更新されるまで待つ → after の処理
   ▼
[アプリ] _rpa_queue を見て「順番待ち／実行中／完了／失敗」を表示
```

- PADは同時に1つのフローしか動かせないため、RPA専用機1台で1列に並べて処理する
- PADフローを `ms-powerautomate:` のURIで起動すると完了を待たずに戻るので、**出力ファイルの更新で完了を判断する**
- OneDrive同期で届いたファイルはファイル変更通知（FileSystemWatcher）が来ないことがあるため、30秒ごとの確認にしている
- 依頼から開始までは、OneDrive同期（数十秒〜1分強）＋最大30秒かかる
- done / failed の記録は30日で自動削除
- PADフローを動かすジョブの前に、常駐スクリプトがSMILEのメイン画面（題名「SMILE」）が開いているかを確かめ、なければPADフロー `Smileの起動`（ログインと業務予定通知を閉じるまで）で起動する（`rpa_jobs.json` の `smile`）。PC再起動後などにSMILEが閉じていても、ジョブが失敗しない
- 夜は SMILE を開いておく（`rpa_jobs.json` の `smile.keepOpen`。例：20:00〜0:05 に5分ごと。SMILE が閉じた・開き直されたときは、常駐スクリプトのログに「SMILE が閉じました」「SMILE が開きました」と出る）。SMILE の業務予定（0:00 のマスタ出力）は SMILE が開いていないと動かないため。2026-12-01 は前の晩 22:30 に Windows Update が再起動し、0:00 の出力が抜けた
- 常駐スクリプトは動いている印 `_rpa_queue/heartbeat.json` を5分ごとに書く。20分以上更新されないと、各アプリの待ち表示が「⚠️ RPA専用機が応答していません（最終応答: …）」に変わる（`RpaQueue.workerWarning`）

## 部品

| 部品 | 場所 | 役割 |
|---|---|---|
| ジョブ定義 | `scripts/rpa_jobs.json` | ジョブ名 → PADフロー名・出力ファイル・待ち時間の上限・後処理 |
| 常駐スクリプト（本体） | `scripts/rpa_queue_worker.ps1` | 依頼の順番待ち処理。ログは `%USERPROFILE%\regenerate_watcher.log` |
| 常駐スクリプト（入口） | `scripts/watch_regenerate_request.ps1` | タスクスケジューラーが起動するファイル。本体を呼ぶだけ |
| アプリ用部品 | `rpa_queue.js` | 依頼の登録・状態の確認（使い方はファイル先頭のコメント） |
| JSON生成 | `scripts/regenerate_facts.py` | `sales_master` / `facts_only` の後処理。`SHARED_MASTERS_DIR` 指定で同期フォルダを直接読み書きする（`AZURE_*` 不要）。`dashboard_facts.json`（Sales HUB・日報・価値ダッシュボード・目標エディター）、`hub_kpi_facts.json`（HANAOKA HUB）、`dashboard_visits.json`（Sales HUBの訪問実績）を作る |
| FAX の取引先の照合表 | `scripts/build_fax_lookup.py` | 後処理 `build_fax_lookup`。`得意先マスタ.csv`・`仕入先マスタ.csv` から `fax_relation_lookup.json`（FAX専用機の FAX 読み取り・メール取り込みが使う）を作る。出力の形は1文字も変えない（FAX専用機が正規表現で読むため）。本番を置き換える（手で `--mode compare` を付けると、本番と比べてログに書くだけ）。件数が 10% 以上減ったら止める。ログは `%USERPROFILE%\fax_lookup.log`。止めたとき・CSV が今日の分でないときは、環境変数 `ALERT_TEAMS_WEBHOOK_URL`（Teams「自動処理アラート」）へ知らせる（未設定ならログだけ）。以前は GitHub Actions の `generate-fax-lookup.yml` が作っていた（毎日4〜6時間遅れていたため、2026-11-20 に移して削除） |
| 夜間の出力の確認 | `scripts/check_nightly_outputs.py` | 後処理 `check_nightly_outputs`（ジョブ `nightly_check`、毎日 0:40）。SMILE の業務予定が 0:00 に出すはずの CSV（得意先マスタ・仕入先マスタ・受注明細出力・出荷明細出力・納品先マスタ）が今日の分かを更新時刻で確かめ、古ければ `ALERT_TEAMS_WEBHOOK_URL`（Teams「自動処理アラート」）へ知らせる。中身は読まない。ログは `%USERPROFILE%\nightly_check.log` |
| 定時の再作成 | `scripts/rpa_jobs.json` の `schedules` | 常駐スクリプトが毎日 **1:00** に `facts_only` を自分で依頼する（SMILEの業務予定「マスタ出力」が毎日 **0:00** に出力したCSVから作り直す）。PCが止まっていて時刻を過ぎても、その日のうちに起動すれば依頼する。依頼済みの記録は `%LOCALAPPDATA%\hanaoka-rpa\schedule_state.json` |
| （GitHub Actions） | 2026-11-20 に削除 | 以前は `.github/workflows/regenerate-facts.yml`（手動の非常用）があった。この専用機の定時の再作成で足り、2026-10 から使われていなかったため消した。急ぎで作り直すときは、HUB の「更新をリクエスト」か `facts_only` の依頼で行う |
| FUJIN 日次ビルド（データ作り） | `scripts/fujin_local_build.py` → `scripts/build_fujin_data.py` | ジョブ `fujin_build`（後処理 `fujin_build`）。2026-12 に GitHub Actions から移した。この複製の origin/main を作業フォルダ `%LOCALAPPDATA%\hanaoka-rpa\fujin_build\src` に書き出し、同期フォルダの CSV から FUJIN の JSON（item_history・yama_data・value_analysis・plan_ledger・seiban_* など）を作って同期フォルダへ置く（約3分）。シークレット・GitHub のトークンは使わない。依頼されるのは①定時 03:30・16:30 ②`sales_master`・`fujin_source` のあと（`followUp`）③入力の差し替え（`fujinWatch`。6:00〜22:00 に15分ごとに確かめ、前回から60分たっていれば）。記録は同じフォルダの `state.json`・`logs\`（14日）。失敗は `ALERT_TEAMS_WEBHOOK_URL` へ知らせる。画面（`fujin/`）は作らない（元ファイルを変えた PR で入れる。下の「FUJIN 日次ビルドの切り替え」） |
| 旧方式の合図ファイル | `SharedMasters/_regenerate_request.json` | 移行用。置かれたら常駐スクリプトが `sales_master` の依頼として受け付け、ジョブ完了後に消す |

## ジョブを追加する

1. RPA専用機でPADフローを作る。出力ファイルは SharedMasters 直下に**上書き保存**し、ファイル名は固定にする
   - SMILEの出力画面を使うだけなら、`Smile_日報用マスタ出力` を複製して、5行目「テキストの分割」の画面名一覧を書き換えるのが早い
     （各画面で条件パターン「SharedMasters更新」を**既定**として保存しておく。画面名はSMILEの検索欄に入れる名前）
2. `scripts/rpa_jobs.json` にジョブを1件足してPRを出す（マージすれば常駐スクリプトに反映される。PC側の作業は不要）
   ```json
   "<ジョブ名>": {
     "label": "画面に出す名前",
     "flow": "<PADのフロー名>",
     "outputs": ["<出力ファイル名>", "..."],
     "timeoutMinutes": 20
   }
   ```
   - `outputs` は**すべて**が起動後に更新され、30秒サイズが変わらず、書き込み中でなくなったら完了とみなす
   - 複数のPADフローを順に動かすジョブは、`flow` / `outputs` の代わりに `steps` を書く（各手順の出力完了を待ってから次へ進む。失敗時は「手順2/2（フロー名）: …」と止まった手順が出る）
     ```json
     "<ジョブ名>": {
       "label": "画面に出す名前",
       "timeoutMinutes": 20,
       "steps": [
         { "flow": "<1つ目のPADフロー名>", "outputs": ["<1つ目の出力ファイル名>"] },
         { "flow": "<2つ目のPADフロー名>", "outputs": ["<2つ目の出力ファイル名>"] }
       ]
     }
     ```
     手順ごとに `timeoutMinutes` を書けば、その手順だけ待ち時間の上限を変えられる
   - 後処理が要るときは `"after": "regenerate_facts"`（今はこれだけ対応。増やすときは `rpa_queue_worker.ps1` の `Invoke-NextJob` に足す）
   - 出力ファイルで完了を判断できないジョブ（SMILEへの取込など）は `"type": "import"`。PADフローの結果ファイルと `_rpa_import/<バッチ番号>/result.json` の出現で完了を判断し、依頼ごとに別の仕事として1件ずつ実行する（今は EC売上の `ec_smile_import` だけ。`scripts/rpa_setup/EC売上_RPA専用機への依頼内容.md`・`ec_import.md`）
   - PAD を使わず Python のスクリプトを引数付きで動かすだけのジョブは `"type": "script"`（SMILE も起動しない）
     ```json
     "<ジョブ名>": {
       "label": "画面と知らせに出す名前",
       "type": "script",
       "script": "<scripts の中のファイル名>.py",
       "args": ["--holidays", "{shared}/_calendar/syukujitsu.csv"],
       "needsSmile": false,
       "notify": { "webhookEnv": "<成功の知らせの環境変数>", "onOutputContains": "<最後の行にこの文字があれば知らせる>", "onFailure": true }
     }
     ```
     - `{shared}` は SharedMasters のフォルダに置き換わる。`args` に `"` と改行は使えない。スクリプト名は英数字と `_` だけ
     - スクリプトは**標準出力の最後の行**に結果を1行で書き、失敗なら終了コードを 0 以外にする（秘密・個人情報は出力しない。最後の行はログ・依頼の失敗理由・Teams の知らせに入る）
     - 知らせは `scripts/post_teams.py` で送る。成功は最後の行に `onOutputContains` の文字があるときだけ `webhookEnv` へ。失敗は `onFailure: true` のとき `failureEnv`（省略時 `ALERT_TEAMS_WEBHOOK_URL`＝「自動処理アラート」）へ。環境変数が未設定・送れないときはログだけで、ジョブの成否は変えない
     - 新しい型を足したときは、**ps1 の変更をマージ → 専用機で常駐スクリプトを再起動 → そのあとで rpa_jobs.json にジョブを足す**の順にする（古い ps1 は新しい型を知らない）
   - ジョブ名は英数字と `_` にする（ファイル名に入るため）
3. アプリから依頼する
   ```js
   RpaQueue.init({ getToken, driveId: <SharedMastersのドライブID> });
   const { name } = await RpaQueue.request('<ジョブ名>', { app: '<アプリ名>', requestedBy: account.username });
   RpaQueue.watch(name, s => { /* s.state: pending(s.ahead) / running / done / failed(s.error) / timeout */ });
   ```
   同じジョブがすでに待っていれば新しくは登録せず、その依頼を返す（まとめて1回で実行されるため）

## 新しいRPA専用機を用意する手順

### 1. 準備
- [ ] M365アカウントでOneDriveにサインインし、`SharedMasters` を同期する
- [ ] 同期先パスが `rpa_queue_worker.ps1` 先頭の `$SharedMastersPath` と一致するか確認（違えば**スクリプト側を書き換える**）
- [ ] Python 3.11 目安 + `pip install requests openpyxl tzdata`（openpyxl・tzdata は FUJIN 日次ビルドに要る。Windows の Python は tzdata が無いと日本時間を扱えない）
- [ ] Power Automate Desktop が使えること、SMILEにこのPCからログインできること
- [ ] Git（`winget install Git.Git`）でこのリポジトリをクローンする。OneDrive上に置く場合は、そのフォルダを「このデバイス上に常に保持する」にする

### 2. PADフロー
- `rpa_jobs.json` の各ジョブの `flow` と同じ名前でPADフローを作る（`sales_master` は `Smile_日報用マスタ出力`）
- `sales_master` が出力する5帳票（SharedMasters 直下に上書き保存。ファイル名は固定）
  - `受注明細出力.csv`（当期の受注）
  - `売上明細出力.csv`（当期の売上）
  - `目標_部門目標出力.csv` / `目標_担当者目標出力.csv`（`regenerate_facts.py` が月次目標として使う）
  - `目標_得意先目標出力.csv`（`regenerate_facts.py` では未使用だが同じフローで出力する）
- `customer_master` のフロー `Smile_得意先マスタ出力` は、`Smile_日報用マスタ出力` の複製で、画面名一覧を
  `生産得意先マスター出力,得意先別請求明細書情報出力` にしたもの
  - → `得意先マスタ.csv`（UTF-8・カンマ・タイトル有り）と `TOVAS得意先別請求明細書情報.csv`
  - `得意先マスタ.csv` はSMILE標準の定時処理「マスタ出力(毎日1時)」でも毎日1:05に出力されている（同じファイルを上書き）
- `fujin_source` のフロー `Smile_生産仕入明細出力`（HUB「生産・仕入」の「🔄 更新をリクエスト」用）は、`Smile_日報用マスタ出力` の複製で、`受入明細出力.csv` と `製造実績明細出力.csv` を出す画面名にしたもの
  - 出力したあと、続けて FUJIN の日次ビルド（`fujin_build`）を依頼する（`followUp`）
  - 詳細：`連絡_fujin_source_フロー作成.md`
- CSVの列構成は `scripts/regenerate_facts.py` が前提にしているので、**列名・順序を変えない**
- ほかのCSV（`daily_reports.csv`、`web_tracking_*` など）はSMILE出力ではないので触らない

### 3. 常駐スクリプトの登録
- タスクスケジューラーに登録：トリガー＝「ログオン時」に**1回だけ**起動、実行時間の上限なし、多重起動しない
- 操作：プログラム `wscript.exe`、引数 `"<クローン先>\scripts\start_rpa_worker.vbs"`
  - `start_rpa_worker.vbs` は、同じフォルダの `watch_regenerate_request.ps1` を最初から非表示で起動し、終了まで待つ
    （タスクが「実行中」のままになり、多重起動しない設定が効く）
  - 次の方法は、このPCでは使えなかった（実際に発生した）
    - `powershell.exe -WindowStyle Hidden` を直接起動: 既定のターミナルが「Windows ターミナル」だと画面が見え、
      それを閉じると常駐スクリプトも終了する（タスクの結果 `0xC000013A`）
    - `conhost.exe --headless powershell.exe ...`: タスクスケジューラーから起動すると、PowerShellを動かさずに終了する
- 動いているかの確認：タスクの状態が「実行中」で、ログ（`%USERPROFILE%\regenerate_watcher.log`）に「監視を開始します」が出ていること。
  Claude Codeなどから手動で起動した常駐スクリプトは、そのセッションが閉じると一緒に止まることがあるので、運用はタスクからの起動だけにする
- PADが画面を操作するので、ログオン中のユーザーとして（対話型で）実行する
- SharePoint 用の環境変数は不要（以前の `SMILE_EXPORT_COMMAND` / `AZURE_*` は使わない）。Teams への知らせの Webhook の URL だけはユーザー環境変数に入れる：
  `ALERT_TEAMS_WEBHOOK_URL`（自動処理アラート。失敗の知らせ）、`EC_TEAMS_WEBHOOK_URL`（EC売上の報告）、`SOMU_TEAMS_WEBHOOK_URL`（総務向け。社内為替レートの確定のお願い・資材価格の新しい月）。URL はチャット・ファイル・ログに書かない

### 4. 通し確認
- [ ] ダッシュボードで「🔄 再集計をリクエスト」→ 画面に「受付待ち／順番待ち」→「SMILE出力・集計中」と出る
- [ ] ログに「ジョブを開始します: sales_master」が出て、SharedMasters の5CSVの更新日時が変わる
- [ ] `regenerate_facts.py` が成功し、`dashboard_facts.json` が更新される
- [ ] 画面に「✅ 再集計が完了し、最新データを表示しています（データ更新: …）」と出る
- [ ] 失敗時は `_rpa_queue/failed/` に移り、画面とログにエラーが出る

## FUJIN 日次ビルドの切り替え（専用機 ⇔ GitHub Actions）

ふだんは、FUJIN のデータ作りをこの専用機がする（`fujin_build`）。GitHub Actions の「FUJIN 日次ビルド」は、データ作りの手順を変えたときに通るかを確かめるだけ。画面（`fujin/`）は、元ファイルを変えた PR で `python scripts/check_fujin_sync.py --fix` を動かして入れる（Actions は作り直さない・コミットしない。2026-12-11）。
どちらでデータを作るかは、GitHub のリポジトリの変数 **`FUJIN_DATA_BUILD`** で決める。

| 変数 | データ作り | Actions の動き |
|---|---|---|
| `rpa`（ふだん） | この専用機 | push のときに手順が通るかを確かめるだけ。定時・差し替え検知は動かない。データを SharePoint に置かない |
| 無い（予備） | GitHub Actions | 今までどおり。毎日 03:30・16:30 と差し替え検知でデータも作り、SharePoint に置く |

- 変数の場所：GitHub の hanaoka-ops →「Settings」→「Secrets and variables」→「Actions」→「Variables」タブ
- **専用機が壊れた・長く止まるとき**：変数 `FUJIN_DATA_BUILD` を消す（福田さん）。次の 03:30／16:30 か差し替え検知から Actions が作る。すぐ作りたいときは「Actions」→「FUJIN 日次ビルド」→「Run workflow」
- **専用機が戻ったら**：変数を `rpa` に戻す。専用機は止まっている間も入力の差し替えを見ているので、戻せば次の確かめで作り直す
- 専用機が止まっている間に変数を戻し忘れても、専用機と Actions が同じファイルを作るだけ（中身は同じ）。ただ OneDrive が「衝突したファイル」を作ることがあるので、どちらか一方にする
- 手動の実行（Run workflow）は、変数が `rpa` でもデータを SharePoint に置く（月次確定値の反映・確定月の指定に使う）。専用機がビルドしていないとき（毎時の 0〜10分ごろを避ける）に押す。置いた value_analysis.json は、次の専用機のビルドがそのまま引き継ぐ
- 工場別売上の確定配賦（Actions の Secret `VALUE_ANALYSIS_CONFIRMED_SALES_B64`）は専用機には無い。確定した月は value_analysis.json の中で固定されている（日次の売上で上書きされない）ので、ふだんは要らない。新しい月の確定配賦を足したときは、手動の実行を1回する。専用機でも毎回使いたいときは、同じ中身を `%LOCALAPPDATA%\hanaoka-rpa\fujin_build\protected\confirmed_sales.b64` に置く（同期しないフォルダ）
- 試しに動かすとき：`python scripts/fujin_local_build.py --repo <この複製> --shared <SharedMasters> --work <試し用のフォルダ> --dry-run`（同期フォルダには置かず、作業フォルダの `dry_run_out` に出す）

## 作業ルール（このリポジトリ共通）
- 変更は**必ず最新のmainから新しいブランチを切って**行い、pushしてPRにする。**mainへ直接マージしない**
- 秘密情報（シークレット・パスワード・個人情報の入ったCSV）はリポジトリに置かない
- 追加・修正したスクリプトは、実際に動かして確認してからPRにする
- PowerShellスクリプトは**BOM付きUTF-8**で保存する（Windows PowerShell 5.1 はBOMなしだと日本語を誤読し、パスが文字化けする）

## 補足
- `regenerate_facts.py` をGitHub Actionsから手動実行すると、RPA専用機の実行と同じ `dashboard_facts.json` を上書きする。Actionsとは排他していないので、RPA専用機でジョブが動いていないときに使う
- 定時の時刻を変えるときは `rpa_jobs.json` の `schedules` の `time`（HH:mm）を書き換えてPRを出す（RPA専用機は10分以内に新しい定義を読む）
- Power Automate（クラウドフロー）からPADを直接起動する方式は、以前PADの更新などで止まったことがあるため使っていない（タスクスケジューラー常駐の方が安定）
- 日次の業務フロー全体の手順書は「日報締め業務フロー」ランブック（Artifact）にある。RPA化が完了したら「SMILEからデータ出力」のステータスを更新する
