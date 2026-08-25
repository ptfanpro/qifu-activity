function Find-PrayerNodeRuntime {
    $candidates = @()
    $runtimeRoot = Join-Path $env:USERPROFILE '.cache\codex-runtimes'
    if (Test-Path -LiteralPath $runtimeRoot) {
        $candidates += Get-ChildItem -LiteralPath $runtimeRoot -Recurse -Filter node.exe -ErrorAction SilentlyContinue |
            Where-Object { $_.FullName -match '\\dependencies\\node\\bin\\node\.exe$' } |
            Sort-Object @{ Expression = { if ($_.FullName -match '\.previous-') { 1 } else { 0 } } }, @{ Expression = 'LastWriteTime'; Descending = $true }
    }
    $systemNode = Get-Command node.exe -ErrorAction SilentlyContinue
    if ($systemNode) { $candidates += Get-Item -LiteralPath $systemNode.Source }
    $node = $candidates | Where-Object {
        if ($_.FullName -match '^(.*\\dependencies\\node)\\bin\\node\.exe$') {
            (Test-Path -LiteralPath (Join-Path $Matches[1] 'node_modules\playwright')) -and
            (Test-Path -LiteralPath (Join-Path $Matches[1] 'node_modules\sharp'))
        } else { $true }
    } | Select-Object -First 1
    if (-not $node) {
        throw '没有找到运行环境。请先安装并启动一次 Codex 桌面版，然后重试。'
    }
    $nodePath = $null
    if ($node.FullName -match '^(.*\\dependencies\\node)\\bin\\node\.exe$') {
        $nodePath = Join-Path $Matches[1] 'node_modules'
    }
    [PSCustomObject]@{ Node = $node.FullName; NodePath = $nodePath }
}

function Find-PrayerActivityRoot {
    param([string]$SavedRoot)
    $checks = @()
    if ($SavedRoot) { $checks += $SavedRoot }
    foreach ($drive in Get-PSDrive -PSProvider FileSystem -ErrorAction SilentlyContinue) {
        $checks += Join-Path $drive.Root 'Work\@@圣堂祈福2026\@活动'
        $checks += Join-Path $drive.Root '@@圣堂祈福2026\@活动'
    }
    foreach ($candidate in $checks | Select-Object -Unique) {
        if (Test-Path -LiteralPath $candidate -PathType Container) {
            return (Resolve-Path -LiteralPath $candidate).Path
        }
        $nested = Join-Path $candidate '@活动'
        if (Test-Path -LiteralPath $nested -PathType Container) {
            return (Resolve-Path -LiteralPath $nested).Path
        }
    }
    return $null
}
