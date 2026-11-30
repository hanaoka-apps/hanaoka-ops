# 常駐スクリプト(scripts/rpa_queue_worker.ps1)の「取り込んだ注文の台帳」(注文単位の二重取込の防止)の動作確認。
# 使い方: powershell -File tests/test_rpa_worker_orders.ps1 [-Repo <リポジトリ>]   失敗が0なら OK。node は不要。
# 台帳の関数だけを取り出して、一時フォルダで動かす（SMILE・PAD・OneDrive は使わない）。注文番号は架空のもの
param([string]$Repo = (Split-Path $PSScriptRoot -Parent), [string]$Scratch = (Join-Path $env:TEMP "ec_worker_orders_test_$PID"))
$ErrorActionPreference = 'Stop'
$workerPath = Join-Path $Repo 'scripts\rpa_queue_worker.ps1'
$tokens = $null; $errs = $null
$ast = [System.Management.Automation.Language.Parser]::ParseFile($workerPath, [ref]$tokens, [ref]$errs)
$funcs = $ast.FindAll({ param($n) $n -is [System.Management.Automation.Language.FunctionDefinitionAst] }, $true)
foreach ($f in $funcs) { Invoke-Expression $f.Extent.Text }

if (Test-Path $Scratch) { Remove-Item $Scratch -Recurse -Force }
New-Item -ItemType Directory -Force -Path $Scratch | Out-Null
$QueueRoot = Join-Path $Scratch '_rpa_queue'
$ImportedOrdersPath = Join-Path $QueueRoot 'state\ec_imported_orders.json'; $ImportedOrdersKeepDays = 400
$LogPath = Join-Path $Scratch 'test.log'

$fail = 0
function Check([string]$name, $cond) { if ($cond) { Write-Host "OK  $name" } else { Write-Host "NG  $name"; $script:fail++ } }
function M([string]$json) { return ($json | ConvertFrom-Json) }

# manifest の orders の読み方
Check 'orders が無い manifest は $null（照合しない）' ($null -eq (Get-ManifestOrderKeys (M '{"batchId":"ec-0000000000000000","files":[]}')))
$k = Get-ManifestOrderKeys (M '{"orders":[{"cust":"599801","id":"9001"},{"cust":"599801","id":"9002"},{"cust":"599801","id":"9001"}]}')
Check 'orders を「得意先コード|注文番号」にする（重なりは1つ）' ($k.Count -eq 2 -and $k[0] -eq '599801|9001' -and $k[1] -eq '599801|9002')
$k1 = Get-ManifestOrderKeys (M '{"orders":[{"cust":"599801","id":"9001"}]}')
Check '1件でも配列のまま' ($k1 -is [array] -and $k1.Count -eq 1)
$k0 = Get-ManifestOrderKeys (M '{"orders":[]}')
Check '空の orders は空の配列（照合はする）' ($null -ne $k0 -and $k0.Count -eq 0)
$threw = $false; try { Get-ManifestOrderKeys (M '{"orders":[{"cust":"599801","id":""}]}') | Out-Null } catch { $threw = $true }
Check '注文番号が空なら例外（ファイル不整合）' $threw

# 台帳が無いとき
Check '台帳が無ければ、取込済みの注文は無い' (@(Find-ImportedOrders @('599801|9001')).Count -eq 0)

# 書いて、見つける
Add-ImportedOrders @('599801|9001', '599801|9002') 'ec-aaaaaaaaaaaaaaaa'
Check '台帳のファイルができる' (Test-Path -LiteralPath $ImportedOrdersPath)
$h = @(Find-ImportedOrders @('599801|9002', '599801|9003'))
Check '取込済みの注文だけを見つける' ($h.Count -eq 1 -and $h[0] -match '^#9002\(' -and $h[0] -match 'ec-aaaaaaaaaaaaaaaa')
Check '得意先コードが違えば別の注文' (@(Find-ImportedOrders @('341401|9001')).Count -eq 0)

# 足していく（前の記録は残る）
Add-ImportedOrders @('341401|2636691') 'ec-bbbbbbbbbbbbbbbb'
Check '前の記録が残る' (@(Find-ImportedOrders @('599801|9001')).Count -eq 1 -and @(Find-ImportedOrders @('341401|2636691')).Count -eq 1)
Check '一時ファイルが残らない' (-not (Test-Path -LiteralPath "$ImportedOrdersPath.tmp"))

# 古い記録は消す
$old = [pscustomobject]@{ orders = [pscustomobject]@{ '599801|1'= [pscustomobject]@{ batchId = 'ec-cccccccccccccccc'; at = (Get-Date).AddDays(-500).ToString('o') } } }
Write-JsonFile $ImportedOrdersPath $old
Add-ImportedOrders @('599801|2') 'ec-dddddddddddddddd'
Check '400日より古い記録は消える' (@(Find-ImportedOrders @('599801|1')).Count -eq 0 -and @(Find-ImportedOrders @('599801|2')).Count -eq 1)

# 壊れた台帳：照合では例外（見逃さない）。書くときは作り直す
[System.IO.File]::WriteAllText($ImportedOrdersPath, '{ broken', (New-Object System.Text.UTF8Encoding $false))
$threw = $false; try { Find-ImportedOrders @('599801|2') | Out-Null } catch { $threw = $true }
Check '壊れた台帳は照合で例外（取込を止める）' $threw
Add-ImportedOrders @('599801|3') 'ec-eeeeeeeeeeeeeeee'
Check '書くときは作り直す' (@(Find-ImportedOrders @('599801|3')).Count -eq 1)
Check '壊れた台帳は別の名前で残る' (@(Get-ChildItem -LiteralPath (Split-Path $ImportedOrdersPath -Parent) -Filter 'ec_imported_orders.json.broken-*').Count -eq 1)

# Save-ImportedOrders：今の取込の注文が無ければ何もしない・あれば書く
$script:EcImportOrderKeys = $null
Save-ImportedOrders 'ec-ffffffffffffffff'
$script:EcImportOrderKeys = @('599801|4')
Save-ImportedOrders 'ec-ffffffffffffffff'
Check 'Save-ImportedOrders で書ける' (@(Find-ImportedOrders @('599801|4')).Count -eq 1)

# ===== 取込の流れ全体（Invoke-EcImport）：先の依頼が取り込んだ注文を含む、後の依頼は SMILE に触らずに止まる =====
# ファイルの中身の確認・納品先の番号・PAD は模擬にする（ここで確かめたいのは台帳の照合の順番と結果）
Remove-Item $ImportedOrdersPath -Force -ErrorAction SilentlyContinue
$ImportRoot = Join-Path $Scratch '_rpa_import'; New-Item -ItemType Directory -Force -Path $ImportRoot | Out-Null
$ImportAdminsPath = Join-Path $QueueRoot 'ec_import_admins.json'
[System.IO.File]::WriteAllText($ImportAdminsPath, '{"admins":["admin@example.com"]}', (New-Object System.Text.UTF8Encoding $false))
$EcImportCurrentDir = Join-Path $Scratch 'current'
$def = [pscustomobject]@{ steps = @([pscustomobject]@{ file = 'juchu.txt'; copyAs = '受注.txt'; result = 'result_juchu.json'; flow = 'Smile_EC受注取込' }) }
function Test-ImportBatch([string]$BatchDir, [string]$BatchId, $Def) { return @() }
function Initialize-DeliveryAssignment([string]$BatchDir, $Def) { return $null }
$script:padCalls = 0
function Invoke-PadImportStep([string]$Flow, [string]$ResultPath, [int]$TimeoutMinutes) { $script:padCalls++; return [pscustomobject]@{ imported = 1; errors = 0; executed = $true; errorRows = @() } }
function New-TestBatch([string]$id, [string]$ordersJson) {
  $d = Join-Path $ImportRoot $id; New-Item -ItemType Directory -Force -Path $d | Out-Null
  [System.IO.File]::WriteAllText((Join-Path $d 'juchu.txt'), 'dummy', (New-Object System.Text.UTF8Encoding $false))
  $m = '{"batchId":"' + $id + '","files":[{"name":"juchu.txt","rows":1}]' + $(if ($ordersJson) { ',"orders":' + $ordersJson } else { '' }) + '}'
  [System.IO.File]::WriteAllText((Join-Path $d 'manifest.json'), $m, (New-Object System.Text.UTF8Encoding $false))
}
function Req([string]$id) { return [pscustomobject]@{ job = 'ec_smile_import'; requestedBy = 'admin@example.com'; batchId = $id } }

New-TestBatch 'ec-1111111111111111' '[{"cust":"341401","id":"2636691"},{"cust":"341401","id":"2636692"}]'
$r1 = Invoke-EcImport $def (Req 'ec-1111111111111111')
Check 'A さんの取込は成功し、台帳に2件' ($r1.State -eq 'done' -and $script:padCalls -eq 1 -and @(Find-ImportedOrders @('341401|2636691', '341401|2636692')).Count -eq 2)

New-TestBatch 'ec-2222222222222222' '[{"cust":"341401","id":"2636692"},{"cust":"341401","id":"2636693"}]'
$r2 = Invoke-EcImport $def (Req 'ec-2222222222222222')
$res2 = Get-Content -LiteralPath (Join-Path $ImportRoot 'failed\ec-2222222222222222\result.json') -Raw -Encoding UTF8 | ConvertFrom-Json
Check 'B さんの取込（1件重なる）は SMILE に触らずに止まる' ($r2.State -eq 'failed' -and $script:padCalls -eq 1)
Check '止まった理由に注文番号と「取込済み」が入り、executed は false' ($res2.executed -eq $false -and $res2.message -match '取込済み' -and $res2.message -match '#2636692' -and $res2.message -notmatch '#2636693')
Check '止まった依頼の注文は台帳に書かない' (@(Find-ImportedOrders @('341401|2636693')).Count -eq 0)

New-TestBatch 'ec-3333333333333333' ''
$r3 = Invoke-EcImport $def (Req 'ec-3333333333333333')
Check 'orders の無い依頼（古いアプリ）は今までどおり通る' ($r3.State -eq 'done' -and $script:padCalls -eq 2)

New-TestBatch 'ec-4444444444444444' '[{"cust":"341401","id":"2636694"}]'
[System.IO.File]::WriteAllText($ImportedOrdersPath, '{ broken', (New-Object System.Text.UTF8Encoding $false))
$r4 = Invoke-EcImport $def (Req 'ec-4444444444444444')
Check '台帳が壊れていたら SMILE に触らずに止まる' ($r4.State -eq 'failed' -and $r4.Message -match '台帳' -and $script:padCalls -eq 2)

Remove-Item $Scratch -Recurse -Force -ErrorAction SilentlyContinue
if ($fail) { Write-Host "失敗 $fail 件"; exit 1 } else { Write-Host 'すべて OK' }
