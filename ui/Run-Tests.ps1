$ErrorActionPreference = 'Stop'
. (Join-Path $PSScriptRoot 'Find-Runtime.ps1')
$appRoot = Split-Path -Parent $PSScriptRoot
$runtime = Find-PrayerNodeRuntime
if ($runtime.NodePath) { $env:NODE_PATH = $runtime.NodePath }
foreach ($file in @('src\lib.mjs','src\collector.mjs','src\entry-image-filter.mjs','src\image-date-reader.mjs','src\publish-checkpoint.mjs','src\platform-publisher.mjs','src\runner.mjs')) {
    & $runtime.Node --check (Join-Path $appRoot $file)
    if ($LASTEXITCODE -ne 0) { throw "JavaScript 语法检查失败：$file" }
}
& $runtime.Node (Join-Path $appRoot 'tests\run-tests.mjs')
if ($LASTEXITCODE -ne 0) { throw '活动素材核心测试失败。' }
$tokens = $null
$errors = $null
[void][System.Management.Automation.Language.Parser]::ParseFile((Join-Path $appRoot 'ui\ActivityAssistant.ps1'),[ref]$tokens,[ref]$errors)
if ($errors.Count -gt 0) { throw ($errors | ForEach-Object ToString | Out-String) }
$testState = Join-Path $appRoot 'tests\ui-state'
$env:ACTIVITY_UI_SMOKE_TEST = '1'
$env:PRAYER_ACTIVITY_STATE_ROOT = $testState
try {
    New-Item -ItemType Directory -Force -Path $testState | Out-Null
    @{ activityType = 'qingming'; platformSort = 60 } | ConvertTo-Json | Set-Content -LiteralPath (Join-Path $testState 'settings.json') -Encoding UTF8
    $smokeOutput = & powershell.exe -NoProfile -ExecutionPolicy Bypass -STA -File (Join-Path $appRoot 'ui\ActivityAssistant.ps1')
    if ($LASTEXITCODE -ne 0) { throw '界面启动自检失败。' }
    if (($smokeOutput -join "`n") -notmatch 'PRINT_TITLE_UI_OK\|independent\|persisted\|restart\|isolated\|legacy\|clear\|running') {
        throw '打印标题独立输入与恢复自检失败。'
    }
    if (($smokeOutput -join "`n") -notmatch 'ACTIVITY_BINDING_UI_OK\|capture\|restart\|cached\|url-edit\|invalid-stage\|root\|same-source\|copy-link') {
        throw '文章与素材包绑定、缓存状态回归失败。'
    }
    if (($smokeOutput -join "`n") -notmatch 'SCHEDULE_UI_OK\|utf8-json\|weak-ocr\|expired-blocked\|future-accepted') {
        throw '活动日期识别、UTF-8 建议解析或过期日期拦截回归失败。'
    }
    if (($smokeOutput -join "`n") -notmatch 'UI_SMOKE_OK\|.*type=3\|offerings=6\|sort=60') {
        throw "清明节预设界面自检失败：$($smokeOutput -join ' | ')"
    }
    $smokeOutput | Where-Object { $_ -like '*_UI_OK*' }
} finally {
    Remove-Item Env:ACTIVITY_UI_SMOKE_TEST -ErrorAction SilentlyContinue
    Remove-Item Env:PRAYER_ACTIVITY_STATE_ROOT -ErrorAction SilentlyContinue
    if (Test-Path -LiteralPath $testState) {
        $resolved = (Resolve-Path -LiteralPath $testState).Path
        if ($resolved.StartsWith($appRoot,[StringComparison]::OrdinalIgnoreCase)) { Remove-Item -LiteralPath $resolved -Recurse -Force }
    }
}
'全部自检通过。'
