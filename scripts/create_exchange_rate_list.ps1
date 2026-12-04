<#
  社内為替レートの SharePoint リスト（社内為替レート）を作る
  ------------------------------------------------------------
  exchange_rate.html は、このリストの状態「確定」の行を表示する。1行＝1か月×1通貨。
  確定した行は書き換えない（訂正は、元の行を「取消」にして新しい行を作る）。
  将来の SMILE 受注伝票の自動登録も、このリストの確定行から「受注日（適用期間）＋通貨＋輸出/輸入」でレートを引く。

  リストを置くサイトと名前は exchange_rate_config.json の sitePath・listName から読む（このファイルには書かない）。
  何度実行しても安全（あるリストは作り直さず、足りない列だけを足す。消すことはしない）。

  必要なもの
    PowerShell 7 (pwsh) と Microsoft Graph PowerShell (Microsoft.Graph.Authentication)
    サイトのリストを作る権限（SharePoint のサイト管理者、または Sites.Manage.All に同意できる人）

  手順（くわしくは hanaoka-ops_資料 の「社内為替レート_リスト作成手順.md」）
    1) 何を作るかを見る（サインインも書き込みもしない）
         pwsh -File scripts/create_exchange_rate_list.ps1 -Offline
    2) 今あるものと突き合わせる（サインインする。書き込まない）
         pwsh -File scripts/create_exchange_rate_list.ps1
    3) 作る
         pwsh -File scripts/create_exchange_rate_list.ps1 -Apply
    4) 作ったあと（手作業）：権限を「総務＝編集、ほかの社員＝閲覧」にする
    テスト用のリストは -ListName で名前を変えて作る（例：社内為替レート_テスト）
#>
param(
  [switch]$Offline,
  [switch]$Apply,
  [string]$Config = (Join-Path $PSScriptRoot '..\exchange_rate_config.json'),
  [string]$ListName,   # 省略すると設定の listName（社内為替レート）
  [string]$TenantId
)
$ErrorActionPreference = 'Stop'

$conf = Get-Content -LiteralPath $Config -Raw -Encoding UTF8 | ConvertFrom-Json
if (-not $conf.sitePath -or -not $conf.listName) { throw "exchange_rate_config.json に sitePath・listName がありません: $Config" }
$name = if ($ListName) { $ListName } else { [string]$conf.listName }

# ---------- 列の定義 ----------
function Col-Text($n, $disp, [bool]$indexed = $false) {
  $c = @{ name = $n; displayName = $disp; text = @{} }
  if ($indexed) { $c.indexed = $true }
  $c
}
function Col-Date($n, $disp, [bool]$withTime = $true, [bool]$indexed = $false) {
  $c = @{ name = $n; displayName = $disp; dateTime = @{ format = $(if ($withTime) { 'dateTime' } else { 'dateOnly' }) } }
  if ($indexed) { $c.indexed = $true }
  $c
}
function Col-Number($n, $disp, [string]$places = 'two') { @{ name = $n; displayName = $disp; number = @{ decimalPlaces = $places } } }
function Col-Choice($n, $disp, [string[]]$choices, [bool]$indexed = $false) {
  $c = @{ name = $n; displayName = $disp; choice = @{ allowTextEntry = $false; choices = $choices; displayAs = 'dropDown' } }
  if ($indexed) { $c.indexed = $true }
  $c
}

# 状態の言葉は exchange_rate.html と同じにする（画面は「確定」だけを表示する）
$StatusChoices = @('下書き', '確定', '取消')

$Columns = @(
  (Col-Text   'TargetMonth'  '対象月' $true),            # 2026-12
  (Col-Date   'ValidFrom'    '適用開始日' $false $true),  # 受注日で引くため
  (Col-Date   'ValidTo'      '適用終了日' $false),
  (Col-Text   'Currency'     '通貨コード' $true),         # USD・EUR・SGD（ISO の3文字。通貨を増やしても列はそのまま）
  (Col-Number 'PubTTB'       '公表TTB'),
  (Col-Number 'PubTTS'       '公表TTS'),
  (Col-Number 'ExportRate'   '社内レート輸出'),           # 計算・四捨五入済みの確定値
  (Col-Number 'ImportRate'   '社内レート輸入'),
  (Col-Number 'MarkupExport' '掛値輸出' 'automatic'),     # -0.01（計算の根拠を行ごとに残す）
  (Col-Number 'MarkupImport' '掛値輸入' 'automatic'),     # 0.01
  (Col-Date   'RateAsOf'     '公表レートの時刻'),
  (Col-Text   'Source'       '出典'),
  (Col-Number 'Swap1mExp'    'スワップ1ヶ月輸出'),       # 先物の参考値用（空欄でよい）
  (Col-Number 'Swap2mExp'    'スワップ2ヶ月輸出'),
  (Col-Number 'Swap3mExp'    'スワップ3ヶ月輸出'),
  (Col-Number 'Swap1mImp'    'スワップ1ヶ月輸入'),
  (Col-Number 'Swap2mImp'    'スワップ2ヶ月輸入'),
  (Col-Number 'Swap3mImp'    'スワップ3ヶ月輸入'),
  (Col-Text   'SwapAsOf'     'スワップの時点'),           # 2026-11（スワップを i-Deal で取った月。半年に1回取り直す）
  (Col-Choice 'Status'       '状態' $StatusChoices $true),
  (Col-Text   'ConfirmedBy'  '確定した人'),
  (Col-Date   'ConfirmedAt'  '確定日時'),
  (Col-Date   'SmileRegisteredAt' 'SMILE登録日時'),       # 将来の SMILE 連携で使う（二重登録を防ぐ）
  (Col-Text   'Note'         'メモ')
)

if ($Offline) {
  Write-Host ("リスト {0}（1行＝1か月×1通貨。タイトル列＝対象月_通貨コード 例 2026-12_USD）" -f $name)
  foreach ($c in $Columns) {
    $kind = ($c.Keys | Where-Object { $_ -in 'text', 'dateTime', 'choice', 'number' }) -join ''
    Write-Host ("  {0,-18} {1,-14} {2}{3}" -f $c.name, $c.displayName, $kind, $(if ($c.indexed) { '（インデックス）' } else { '' }))
  }
  Write-Host ("サイト: {0}" -f $conf.sitePath)
  return
}

Import-Module Microsoft.Graph.Authentication
$connect = @{ Scopes = @('Sites.Manage.All'); NoWelcome = $true }
if ($TenantId) { $connect.TenantId = $TenantId }
Connect-MgGraph @connect

function Graph($method, $uri, $body = $null) {
  $p = @{ Method = $method; Uri = "https://graph.microsoft.com/v1.0$uri"; OutputType = 'PSObject' }
  if ($null -ne $body) { $p.Body = ($body | ConvertTo-Json -Depth 12); $p.ContentType = 'application/json; charset=utf-8' }
  Invoke-MgGraphRequest @p
}

$site = Graph GET "/sites/$($conf.sitePath)"
Write-Host ("サイト: {0}（{1}）" -f $site.displayName, $site.webUrl)
if (-not $Apply) { Write-Host '（確認のみ。作るときは -Apply を付ける）' }

$found = @((Graph GET "/sites/$($site.id)/lists?`$filter=displayName eq '$name'&`$select=id,displayName").value)
if ($found.Count -eq 0) {
  Write-Host ("[作る]   リスト {0}（列 {1} 個）" -f $name, $Columns.Count)
  if (-not $Apply) { return }
  $made = Graph POST "/sites/$($site.id)/lists" @{ displayName = $name; list = @{ template = 'genericList' }; columns = $Columns }
  Write-Host ("         作りました: {0}" -f $made.webUrl)
  $listId = $made.id
} else {
  $listId = $found[0].id
  $have = @((Graph GET "/sites/$($site.id)/lists/$listId/columns?`$select=name").value | ForEach-Object { $_.name })
  Write-Host ("[ある]   リスト {0}" -f $name)
  foreach ($c in $Columns) {
    if ($have -contains $c.name) { Write-Host ("         列 {0}: あり" -f $c.name); continue }
    Write-Host ("[足す]   列 {0}（{1}）" -f $c.name, $c.displayName)
    if ($Apply) { [void](Graph POST "/sites/$($site.id)/lists/$listId/columns" $c) }
  }
}

if ($Apply) {
  # タイトル列（対象月_通貨コード）は重複させない。ただし訂正で「取消」の行と新しい行が同じ名前になるので、
  # 取消にした行はタイトルの末尾に「_取消1」などを付ける運用にする（手順書を参照）
  try {
    $title = @((Graph GET "/sites/$($site.id)/lists/$listId/columns?`$filter=name eq 'Title'").value)[0]
    [void](Graph PATCH "/sites/$($site.id)/lists/$listId/columns/$($title.id)" @{ displayName = '対象月_通貨'; indexed = $true; enforceUniqueValues = $true })
    Write-Host 'タイトル列（対象月_通貨）を、重複不可・インデックスありにしました'
  } catch {
    Write-Warning ("タイトル列を重複不可にできませんでした。リストの設定から手で行ってください: {0}" -f $_.Exception.Message)
  }
  Write-Host ''
  Write-Host '次に手作業：リストの権限を「総務＝編集、ほかの社員＝閲覧」にしてください（手順書の 4）。'
}
