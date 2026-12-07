# 常駐スクリプト(scripts/rpa_queue_worker.ps1)の「スクリプトのジョブ(type: script)」の動作確認（Invoke-ScriptJob・Send-TeamsText・Invoke-RepoPython -ReturnLastLine）。
# 使い方: powershell -File tests/test_rpa_worker_script.ps1 [-Repo <リポジトリ>] [-Scratch <作業フォルダ>]
# 失敗が0なら OK。python が要る。インターネット・GitHub・Teams・OneDrive は使わない（架空のスクリプトと架空の投稿スクリプトだけ）。
param([string]$Repo = (Split-Path $PSScriptRoot -Parent), [string]$Scratch = (Join-Path $env:TEMP "rpa_script_test_$PID"))
$ErrorActionPreference = 'Stop'
$workerPath = Join-Path $Repo 'scripts\rpa_queue_worker.ps1'
$tokens = $null; $errs = $null
$ast = [System.Management.Automation.Language.Parser]::ParseFile($workerPath, [ref]$tokens, [ref]$errs)
if ($errs.Count -gt 0) { throw "rpa_queue_worker.ps1 の構文エラー: $($errs[0].Message)" }
foreach ($f in $ast.FindAll({ param($n) $n -is [System.Management.Automation.Language.FunctionDefinitionAst] }, $true)) { Invoke-Expression $f.Extent.Text }

$fail = 0
function Check([string]$name, $cond) { if ($cond) { Write-Host "OK  $name" } else { Write-Host "NG  $name"; $script:fail++ } }

if (Test-Path $Scratch) { Remove-Item $Scratch -Recurse -Force }
# 置き場所は、本番と同じく日本語と空白を含む名前にする
$SharedMastersPath = Join-Path $Scratch '花岡 テスト - SharedMasters'
$fake = Join-Path $Scratch 'fake scripts'
$WorkDir = Join-Path $Scratch 'work'
$LogPath = Join-Path $Scratch 'test.log'
New-Item -ItemType Directory -Force -Path $SharedMastersPath, $fake, $WorkDir | Out-Null
$utf8 = New-Object System.Text.UTF8Encoding $false
$argsOut = Join-Path $Scratch 'args.json'
$noticeOut = Join-Path $Scratch 'notices.jsonl'
$env:TEST_ARGS_OUT = $argsOut
$env:TEST_NOTICE_OUT = $noticeOut

# 架空のスクリプト：受け取った引数を書き出し、最後の行に結果を出す
[IO.File]::WriteAllText((Join-Path $fake 'ok_job.py'), @'
import json, os, sys
json.dump(sys.argv[1:], open(os.environ['TEST_ARGS_OUT'], 'w', encoding='utf-8'), ensure_ascii=False)
print('途中の行')
print('2026-11 分まで書きました' + ('（新しい月）' if '--new' in sys.argv else ''))
'@, $utf8)
[IO.File]::WriteAllText((Join-Path $fake 'fail_job.py'), @'
import sys
print('取得に失敗: 架空の失敗')
sys.exit(1)
'@, $utf8)
# 架空の投稿スクリプト（post_teams.py の代わり）：Teams へは送らず、環境変数の名前と本文をファイルに足す
[IO.File]::WriteAllText((Join-Path $fake 'post_teams.py'), @'
import argparse, json, os
p = argparse.ArgumentParser(); p.add_argument('--input'); p.add_argument('--webhook-env')
a = p.parse_args()
d = json.load(open(a.input, encoding='utf-8'))
with open(os.environ['TEST_NOTICE_OUT'], 'a', encoding='utf-8') as f:
    f.write(json.dumps({'env': a.webhook_env, 'hasUrl': bool(os.environ.get(a.webhook_env)), 'parts': d['parts']}, ensure_ascii=False) + '\n')
print('投稿しました')
'@, $utf8)

# リポジトリからの取り出しは、架空のスクリプトのフォルダからのコピーに置き換える
function Get-RepoFile([string]$Rel, [string]$OutFile) { Copy-Item -LiteralPath (Join-Path $fake ([IO.Path]::GetFileName($Rel))) -Destination $OutFile }
function Read-Notices { if (Test-Path $noticeOut) { @(Get-Content -LiteralPath $noticeOut -Encoding UTF8 | ForEach-Object { $_ | ConvertFrom-Json }) } else { @() } }
function Reset-Notices { Remove-Item -LiteralPath $noticeOut -Force -ErrorAction SilentlyContinue }

# 架空の Webhook の URL（プロセスの中だけ。本物の URL は使わない）
[Environment]::SetEnvironmentVariable('TEST_SOMU_WEBHOOK', 'https://example.invalid/somu', 'Process')
[Environment]::SetEnvironmentVariable('ALERT_TEAMS_WEBHOOK_URL', 'https://example.invalid/alert', 'Process')
[Environment]::SetEnvironmentVariable('TEST_UNSET_WEBHOOK', $null, 'Process')

# 1. -ReturnLastLine を付けなければ何も返さない（今までの呼び出し方は変わらない）
$r = Invoke-RepoPython 'ok_job.py'
Check '-ReturnLastLine なしは何も返さない' ($null -eq $r)
$r = Invoke-RepoPython 'ok_job.py' -ReturnLastLine
Check '-ReturnLastLine は最後の行を返す' ($r -eq '2026-11 分まで書きました')

# 2. args の {shared} を置き換え、空白・日本語を含んでも1つの引数として渡る
$def = [pscustomobject]@{ label = '架空のジョブ'; script = 'ok_job.py'; args = @('--holidays', '{shared}/_calendar/祝日 一覧.csv', '--flag')
  notify = [pscustomobject]@{ webhookEnv = 'TEST_SOMU_WEBHOOK'; onOutputContains = '新しい月'; onFailure = $true } }
Reset-Notices
Invoke-ScriptJob $def
$got = Get-Content -LiteralPath $argsOut -Raw -Encoding UTF8 | ConvertFrom-Json
Check 'args が3つで渡る' (@($got).Count -eq 3)
Check '{shared} が SharedMasters に置き換わる' ($got[1] -eq "$SharedMastersPath/_calendar/祝日 一覧.csv")
Check '文字が含まれないので知らせない' (@(Read-Notices).Count -eq 0)

# 3. 最後の行に onOutputContains の文字があれば、webhookEnv へ知らせる
$def.args = @('--new')
Reset-Notices
Invoke-ScriptJob $def
$ns = @(Read-Notices)
Check '新しい月なら1件知らせる' ($ns.Count -eq 1)
Check '知らせの宛先は webhookEnv' ($ns[0].env -eq 'TEST_SOMU_WEBHOOK' -and $ns[0].hasUrl)
Check '本文にラベルと結果の行が入る' ((@($ns[0].parts) -join '') -match '架空のジョブ' -and (@($ns[0].parts) -join '') -match '（新しい月）')

# 4. 失敗したら、ジョブは失敗（理由に最後の行）、失敗の知らせは ALERT_TEAMS_WEBHOOK_URL へ
$defFail = [pscustomobject]@{ label = '架空の失敗ジョブ'; script = 'fail_job.py'; args = @()
  notify = [pscustomobject]@{ webhookEnv = 'TEST_SOMU_WEBHOOK'; onOutputContains = '新しい月'; onFailure = $true } }
Reset-Notices
$msg = $null
try { Invoke-ScriptJob $defFail } catch { $msg = $_.Exception.Message }
Check '失敗は例外になる' ($null -ne $msg)
Check '理由に最後の行が入る' ($msg -match '取得に失敗: 架空の失敗')
$ns = @(Read-Notices)
Check '失敗の知らせは1件' ($ns.Count -eq 1)
Check '失敗の知らせの宛先は自動処理アラート' ($ns[0].env -eq 'ALERT_TEAMS_WEBHOOK_URL')
Check '失敗の知らせに【失敗】とラベル' ((@($ns[0].parts) -join '') -match '【失敗】架空の失敗ジョブ')

# 5. onFailure が無ければ失敗しても知らせない
$defFail.notify = $null
Reset-Notices
try { Invoke-ScriptJob $defFail } catch { }
Check 'onFailure なしは知らせない' (@(Read-Notices).Count -eq 0)

# 6. 宛先の環境変数が未設定なら、知らせずにジョブは成功のまま
$def.notify.webhookEnv = 'TEST_UNSET_WEBHOOK'
Reset-Notices
$ok = $true
try { Invoke-ScriptJob $def } catch { $ok = $false }
Check '宛先が未設定でもジョブは成功' $ok
Check '宛先が未設定なら知らせない' (@(Read-Notices).Count -eq 0)
Check '未設定の理由をログに残す' ((Get-Content -LiteralPath $LogPath -Raw) -match 'TEST_UNSET_WEBHOOK が未設定')
Check 'ログに URL を出さない' (-not ((Get-Content -LiteralPath $LogPath -Raw) -match 'example\.invalid'))

# 7. 正しくない定義は動かさない
$bad = $null; try { Invoke-ScriptJob ([pscustomobject]@{ script = '..\evil.py' }) } catch { $bad = $_.Exception.Message }
Check 'スクリプト名に英数字と _ 以外があれば止める' ($bad -match 'スクリプト名が正しくありません')
$bad = $null; try { Invoke-ScriptJob ([pscustomobject]@{ script = 'ok_job.py'; args = @('a" --x "b') }) } catch { $bad = $_.Exception.Message }
Check 'args にダブルクォートがあれば止める' ($bad -match 'args に使えない文字')
$bad = $null; try { Invoke-ScriptJob ([pscustomobject]@{ script = 'post_teams' }) } catch { $bad = $_.Exception.Message }
Check '拡張子 .py が無ければ止める' ($bad -match 'スクリプト名が正しくありません')

# 8. 末尾の \ を取る（閉じの " を消さない）
Invoke-ScriptJob ([pscustomobject]@{ script = 'ok_job.py'; args = @('{shared}\', '--flag') })
$got = Get-Content -LiteralPath $argsOut -Raw -Encoding UTF8 | ConvertFrom-Json
Check '末尾が \ でも次の引数と混ざらない' (@($got).Count -eq 2 -and $got[0] -eq $SharedMastersPath -and $got[1] -eq '--flag')

Remove-Item $Scratch -Recurse -Force -ErrorAction SilentlyContinue
Write-Host ("失敗: {0}" -f $fail)
if ($fail -gt 0) { exit 1 }
