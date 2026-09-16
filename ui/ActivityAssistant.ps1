#requires -Version 5.1
$ErrorActionPreference = 'Stop'
Add-Type -AssemblyName System.Windows.Forms
Add-Type -AssemblyName System.Drawing
. (Join-Path $PSScriptRoot 'Find-Runtime.ps1')
. (Join-Path $PSScriptRoot 'SettingsStore.ps1')
. (Join-Path $PSScriptRoot 'SingleInstance.ps1')

$instanceName = if ($env:ACTIVITY_UI_SMOKE_TEST -eq '1') { 'Local\PrayerActivityMaterialAssistantV1Smoke' } else { 'Local\PrayerActivityMaterialAssistantV1' }
$instance = Enter-PrayerSingleInstance -Name $instanceName
if (-not $instance.OwnsLock) {
    [System.Windows.Forms.MessageBox]::Show('活动发布助手已经在运行。','祈福活动发布助手') | Out-Null
    exit 0
}

$appRoot = Split-Path -Parent $PSScriptRoot
$stateRoot = if ($env:PRAYER_ACTIVITY_STATE_ROOT) { $env:PRAYER_ACTIVITY_STATE_ROOT } else { Join-Path $env:LOCALAPPDATA 'PrayerActivityAssistant' }
$settingsFile = Join-Path $stateRoot 'settings.json'
$uiLogFile = Join-Path $stateRoot 'ui-run.log'
$requestFile = Join-Path $stateRoot 'current-request.json'
$script:activeProcess = $null
$script:running = $false
$script:logLength = 0
$script:lastFolder = $null
$script:activeAction = $null
$script:printTitleDraftFolder = ''
$script:printTitleDraft = ''
$script:loadingContext = $false
$script:capturePending = $false

New-Item -ItemType Directory -Force -Path $stateRoot | Out-Null

function Read-JsonFile([string]$Path) {
    if (-not (Test-Path -LiteralPath $Path)) { return $null }
    try { return Get-Content -LiteralPath $Path -Raw -Encoding UTF8 | ConvertFrom-Json } catch { return $null }
}

function Save-Settings {
    if ($script:lastFolder) {
        $script:printTitleDraftFolder = $script:lastFolder
        $script:printTitleDraft = $printTitleBox.Text
    }
    Write-PrayerAtomicJson -Path $settingsFile -Value ([ordered]@{
        activityRoot = $rootBox.Text.Trim()
        activityType = Get-SelectedActivityType
        platformShowDate = $showDateBox.Text.Trim()
        platformStartTime = $startTimeBox.Text.Trim()
        platformEndTime = $endTimeBox.Text.Trim()
        platformAppointTime = $appointTimeBox.Text.Trim()
        platformFeastDay = $feastDayBox.Text.Trim()
        platformSort = [int]$sortBox.Value
        printTitleDraftFolder = $script:printTitleDraftFolder
        printTitleDraft = $script:printTitleDraft
    })
}

function Append-Log([string]$Text) {
    if ([string]::IsNullOrWhiteSpace($Text)) { return }
    $logBox.AppendText($Text + "`r`n")
    $logBox.SelectionStart = $logBox.TextLength
    $logBox.ScrollToCaret()
}

function Refresh-Log {
    if (-not (Test-Path -LiteralPath $uiLogFile)) { return }
    try {
        $content = Get-Content -LiteralPath $uiLogFile -Raw -Encoding UTF8
        if ($null -eq $content) { return }
        if ($content.Length -lt $script:logLength) { $script:logLength = 0 }
        if ($content.Length -gt $script:logLength) {
            $newText = $content.Substring($script:logLength)
            $logBox.AppendText($newText.Replace("`n","`r`n"))
            $script:logLength = $content.Length
            $logBox.SelectionStart = $logBox.TextLength
            $logBox.ScrollToCaret()
        }
    } catch {}
}

function Get-PresetConfig {
    return Read-JsonFile (Join-Path $appRoot 'config\activity-presets.json')
}

function Get-PresetKeys {
    $presets = Get-PresetConfig
    $keys = @($presets.presetOrder | ForEach-Object { [string]$_ } | Where-Object { -not [string]::IsNullOrWhiteSpace($_) })
    if ($keys.Count -eq 0) { return @('small','large') }
    return $keys
}

function Get-SelectedActivityType {
    if ($typeBox.SelectedIndex -ge 0 -and $typeBox.SelectedIndex -lt $script:presetKeys.Count) {
        return [string]$script:presetKeys[$typeBox.SelectedIndex]
    }
    return 'small'
}

function Get-Preset([string]$Type) {
    $presets = Get-PresetConfig
    $property = $presets.PSObject.Properties[$Type]
    if ($null -eq $property) { $property = $presets.PSObject.Properties['small'] }
    return @($property.Value.offerings)
}

function Apply-Preset {
    $type = Get-SelectedActivityType
    $offeringsBox.Lines = @(Get-Preset $type)
}

function Set-FeastDayText([string]$Value) {
    $feastDayBox.Text = $Value
    $feastDayBox.SelectionStart = 0
    $feastDayBox.SelectionLength = 0
}

function Get-ScheduleSuggestion([string]$Title,[string]$PublishTime,$ImageDateEvidence = $null) {
    if ([string]::IsNullOrWhiteSpace($Title)) { return $null }
    try { $runtime = Find-PrayerNodeRuntime } catch { return $null }
    $suggestionRequest = Join-Path $stateRoot 'schedule-suggestion-request.json'
    $request = [ordered]@{ title = $Title; 'publish-time' = $PublishTime }
    if ($null -ne $ImageDateEvidence) { $request['image-date-evidence'] = $ImageDateEvidence }
    Write-PrayerAtomicJson -Path $suggestionRequest -Value $request
    try {
        $arguments = @(
            ('"' + (Join-Path $appRoot 'src\runner.mjs') + '"'),
            'suggest-schedule', '--request', ('"' + $suggestionRequest + '"')
        ) -join ' '
        $info = New-Object System.Diagnostics.ProcessStartInfo
        $info.FileName = $runtime.Node
        $info.Arguments = $arguments
        $info.UseShellExecute = $false
        $info.CreateNoWindow = $true
        $info.RedirectStandardOutput = $true
        $info.RedirectStandardError = $true
        $utf8 = New-Object System.Text.UTF8Encoding($false)
        $info.StandardOutputEncoding = $utf8
        $info.StandardErrorEncoding = $utf8
        if ($runtime.NodePath) { $info.EnvironmentVariables['NODE_PATH'] = $runtime.NodePath }
        $process = [System.Diagnostics.Process]::Start($info)
        $stdout = $process.StandardOutput.ReadToEnd()
        $stderr = $process.StandardError.ReadToEnd()
        $process.WaitForExit()
        if ($process.ExitCode -ne 0) { throw ($stderr.Trim()) }
        $line = @($stdout -split "`r?`n" | Where-Object { $_ -like 'RESULT_JSON:*' }) | Select-Object -Last 1
        if (-not $line) { return $null }
        return ($line.Substring(12) | ConvertFrom-Json).suggestion
    } catch {
        try { Append-Log ("自动提取活动日期失败：" + $_.Exception.Message) } catch {}
        return $null
    } finally {
        Remove-Item -LiteralPath $suggestionRequest -Force -ErrorAction SilentlyContinue
    }
}

function Apply-PlatformSuggestion($Suggestion) {
    if ($null -eq $Suggestion) { return $false }
    if ($Suggestion.eventDate) {
        $showDateBox.Text = [string]$Suggestion.eventDate
        $appointTimeBox.Text = [string]$Suggestion.eventDate
        $endTimeBox.Text = ([string]$Suggestion.eventDate) + ' 10:00:00'
    }
    $startTimeBox.Text = (Get-Date).ToString('yyyy-MM-dd 00:00:00')
    if ($Suggestion.feastDay) { Set-FeastDayText ([string]$Suggestion.feastDay) }
    return [bool]$Suggestion.eventDate
}

function Sync-PlatformDatesFromEventDate {
    $eventDate = $showDateBox.Text.Trim()
    if ($eventDate -notmatch '^20\d{2}-\d{2}-\d{2}$') { return $false }
    try { [void][datetime]::ParseExact($eventDate,'yyyy-MM-dd',[System.Globalization.CultureInfo]::InvariantCulture) } catch { return $false }
    $startTimeBox.Text = (Get-Date).ToString('yyyy-MM-dd 00:00:00')
    $endTimeBox.Text = $eventDate + ' 10:00:00'
    $appointTimeBox.Text = $eventDate
    return $true
}

function Test-PlatformScheduleOrder([bool]$ShowMessage = $true) {
    $culture = [System.Globalization.CultureInfo]::InvariantCulture
    try {
        $start = [datetime]::ParseExact($startTimeBox.Text.Trim(),'yyyy-MM-dd HH:mm:ss',$culture)
        $end = [datetime]::ParseExact($endTimeBox.Text.Trim(),'yyyy-MM-dd HH:mm:ss',$culture)
    } catch {
        if ($ShowMessage) {
            [System.Windows.Forms.MessageBox]::Show('开始时间和结束时间格式必须为 YYYY-MM-DD HH:mm:ss。','活动时间错误') | Out-Null
        }
        return $false
    }
    if ($end -le $start) {
        if ($ShowMessage) {
            $message = "识别出的活动日期 $($showDateBox.Text.Trim()) 已早于或等于发布开始日期 $($start.ToString('yyyy-MM-dd'))，不能发布。`r`n`r`n请点击【自动提取活动日期/节日】重新识别；若图片日期识别错误，请手动填写正确的活动日期。程序尚未连接或修改祈福平台。"
            [System.Windows.Forms.MessageBox]::Show($message,'活动日期已过期') | Out-Null
        }
        return $false
    }
    return $true
}

function Test-Root {
    $value = $rootBox.Text.Trim()
    if ([string]::IsNullOrWhiteSpace($value)) {
        [System.Windows.Forms.MessageBox]::Show('请选择活动归档目录。','缺少目录') | Out-Null
        return $false
    }
    if (-not (Test-Path -LiteralPath $value -PathType Container)) {
        [System.Windows.Forms.MessageBox]::Show("活动目录不存在：`r`n$value",'目录错误') | Out-Null
        return $false
    }
    return $true
}

function Set-Running([bool]$Value) {
    $script:running = $Value
    $rootBox.Enabled = -not $Value
    $browseButton.Enabled = -not $Value
    $urlBox.Enabled = -not $Value
    $captureButton.Enabled = -not $Value
    $typeBox.Enabled = -not $Value
    $titleBox.Enabled = -not $Value
    $summaryBox.Enabled = -not $Value
    $timeBox.Enabled = -not $Value
    $offeringsBox.Enabled = -not $Value
    $finalizeButton.Enabled = (-not $Value) -and (Test-Path -LiteralPath (Join-Path $stateRoot 'current-stage.json'))
    $showDateBox.Enabled = -not $Value
    $startTimeBox.Enabled = -not $Value
    $endTimeBox.Enabled = -not $Value
    $appointTimeBox.Enabled = -not $Value
    $feastDayBox.Enabled = -not $Value
    $sortBox.Enabled = -not $Value
    $printTitleBox.Enabled = (-not $Value) -and [bool]$script:lastFolder
    $inferScheduleButton.Enabled = -not $Value
    $publishButton.Enabled = (-not $Value) -and (Test-CurrentActivityBinding)
    Update-ActivityLinkButton
}

function Test-CurrentActivityBinding {
    if ($script:capturePending -or (Test-Path -LiteralPath (Join-Path $stateRoot 'current-stage.json'))) { return $false }
    if (-not $script:lastFolder) { return $false }
    try {
        $parent = [System.IO.Path]::GetFullPath((Split-Path -Parent $script:lastFolder)).TrimEnd('\')
        $selectedRoot = [System.IO.Path]::GetFullPath($rootBox.Text.Trim()).TrimEnd('\')
        if (-not [string]::Equals($parent,$selectedRoot,[StringComparison]::OrdinalIgnoreCase)) { return $false }
        $material = Read-JsonFile (Join-Path $script:lastFolder 'activity-manifest.json')
        $source = [string]$material.source.url
        return (-not [string]::IsNullOrWhiteSpace($source)) -and [string]::Equals($source,$urlBox.Text.Trim(),[StringComparison]::Ordinal)
    } catch { return $false }
}

function Get-CurrentActivityUrl {
    if (-not (Test-CurrentActivityBinding)) { return '' }
    try {
        $manifest = Read-JsonFile (Join-Path $script:lastFolder 'activity-manifest.json')
        $value = [string]$manifest.online.activityUrl
        $parsed = $null
        if ([string]::IsNullOrWhiteSpace($value) -or -not [Uri]::TryCreate($value,[UriKind]::Absolute,[ref]$parsed)) { return '' }
        if ($parsed.Scheme -notin @('http','https')) { return '' }
        return $parsed.AbsoluteUri
    } catch { return '' }
}

function Update-ActivityLinkButton {
    if ($null -eq $copyActivityLinkButton) { return }
    $copyActivityLinkButton.Enabled = (-not $script:running) -and -not [string]::IsNullOrWhiteSpace((Get-CurrentActivityUrl))
}

function Clear-ActivityBinding([string]$Message) {
    $script:lastFolder = $null
    $openButton.Enabled = $false
    $publishButton.Enabled = $false
    $publishButton.Text = '发布到祈福平台'
    $printTitleBox.Text = ''
    $printTitleBox.Enabled = $false
    $copyActivityLinkButton.Enabled = $false
    $platformStatus.Text = $Message
    $platformStatus.ForeColor = [System.Drawing.Color]::DarkOrange
}

function Load-Stage {
    $current = Read-JsonFile (Join-Path $stateRoot 'current-stage.json')
    if ($null -eq $current -or [string]::IsNullOrWhiteSpace([string]$current.stageDir) -or -not (Test-Path -LiteralPath $current.stageDir)) {
        $stageStatus.Text = '尚未读取公众号内容。'
        $stageStatus.ForeColor = [System.Drawing.Color]::DimGray
        $finalizeButton.Enabled = $false
        return
    }
    $manifest = Read-JsonFile (Join-Path $current.stageDir 'stage-manifest.json')
    if ($null -eq $manifest) { return }
    # Capture can redirect a WeChat preview URL to its final article URL.
    # Only a successful capture (or blank startup field) may replace the input.
    if ($script:activeAction -eq 'capture' -or [string]::IsNullOrWhiteSpace($urlBox.Text)) { $urlBox.Text = [string]$manifest.source.url }
    $titleBox.Text = [string]$manifest.source.title
    $summaryBox.Text = [string]$manifest.source.summary
    $timeBox.Text = [string]$manifest.source.publishTime
    $bodyCount = @($manifest.assets.body).Count
    $duplicateCount = @($manifest.checks.duplicateGroups).Count
    $warningCount = @($manifest.checks.warnings).Count
    $imageDate = [string]$manifest.suggestions.platform.imageDateEvidence.eventDate
    $dateNotice = if ($imageDate) { "图片活动日期 $imageDate 已识别。" } else { '图片未识别到可靠公历日期，请核对日期。' }
    $stageStatus.Text = "已读取：正文图 $bodyCount 张；重复图 $duplicateCount 组；提示 $warningCount 条。$dateNotice"
    $stageStatus.ForeColor = if ($warningCount -gt 0) { [System.Drawing.Color]::DarkOrange } else { [System.Drawing.Color]::DarkGreen }
    $finalizeButton.Enabled = -not $script:running
    if ($script:activeAction -eq 'capture') {
        [void](Apply-PlatformSuggestion $manifest.suggestions.platform)
        Save-Settings
    }
}

function Load-LastFolder {
    if ($script:loadingContext) { return }
    $script:loadingContext = $true
    try {
    # A captured (or damaged) pending stage must be finalized explicitly. Never
    # combine its upper-panel article with the last successful material folder.
    if ($script:capturePending -or (Test-Path -LiteralPath (Join-Path $stateRoot 'current-stage.json'))) {
        Clear-ActivityBinding '当前文章尚未生成素材包；请先点击“生成活动素材包”，不会沿用上一活动编号。'
        return
    }
    $result = Read-JsonFile (Join-Path $stateRoot 'last-finalize.json')
    if ($result -and (Test-Path -LiteralPath $result.folder -PathType Container)) {
        $previousFolder = $script:lastFolder
        $script:lastFolder = [string]$result.folder
        $manifest = Read-JsonFile (Join-Path $script:lastFolder 'activity-manifest.json')
        if ([string]::IsNullOrWhiteSpace($urlBox.Text)) { $urlBox.Text = [string]$manifest.source.url }
        if (-not (Test-CurrentActivityBinding)) {
            Clear-ActivityBinding '文章来源或归档目录与素材包不一致；请读取当前文章并生成对应素材包。'
            return
        }
        $openButton.Enabled = $true
        $publishButton.Enabled = -not $script:running
        if ($previousFolder -ne $script:lastFolder) {
            # Only restore an explicit value for this material folder. Never
            # use source.title or carry another activity's printing title over.
            $printTitleBox.Text = if ($script:printTitleDraftFolder -eq $script:lastFolder) { $script:printTitleDraft } else { [string]$manifest.printTitle }
            $titleBox.Text = [string]$manifest.source.title
            $summaryBox.Text = [string]$manifest.source.summary
            $timeBox.Text = [string]$manifest.source.publishTime
        }
        $printTitleBox.Enabled = -not $script:running
        $platformStatus.Text = '素材包已就绪；核对日期和打印标题后可发布到平台。'
        $platformStatus.ForeColor = [System.Drawing.Color]::DarkBlue
        $publishButton.Text = '发布到祈福平台'
        if ($script:activeAction -eq 'finalize') {
            $suggestion = if ($manifest.suggestions.platform) { $manifest.suggestions.platform } else { Get-ScheduleSuggestion ([string]$manifest.source.title) ([string]$manifest.source.publishTime) }
            [void](Apply-PlatformSuggestion $suggestion)
            Save-Settings
        }
        if ($manifest -and $manifest.online) {
            $state = [string]$manifest.online.status
            if ($state -eq 'published') {
                $platformStatus.Text = "本地记录：活动编号 $($manifest.online.platformActivityId) 曾发布，待线上复核；启动不会自动发布。"
                $platformStatus.ForeColor = [System.Drawing.Color]::DarkOrange
                $publishButton.Text = '复核/更新平台活动'
            } elseif ($manifest.online.platformActivityId) {
                $platformStatus.Text = "本地记录：活动编号 $($manifest.online.platformActivityId)，阶段 $state，待线上复核；确认后续跑。"
                $platformStatus.ForeColor = [System.Drawing.Color]::DarkOrange
                $publishButton.Text = '继续发布到祈福平台'
            } else {
                $platformStatus.Text = '素材包已就绪；核对日期后可创建平台活动、配置供养物并上架。'
                $platformStatus.ForeColor = [System.Drawing.Color]::DarkBlue
                $publishButton.Text = '发布到祈福平台'
            }
        }
    } else {
        Clear-ActivityBinding '尚未生成有效的活动素材包；请先读取文章并生成素材包。'
    }
    } finally { $script:loadingContext = $false; Update-ActivityLinkButton }
}

function Start-NodeAction([string]$Action, $Request) {
    if ($script:running) { return }
    if (-not (Test-Root)) { return }
    try { $runtime = Find-PrayerNodeRuntime } catch {
        [System.Windows.Forms.MessageBox]::Show($_.Exception.Message,'运行环境') | Out-Null
        return
    }
    Write-PrayerAtomicJson -Path $requestFile -Value $Request
    [System.IO.File]::WriteAllText($uiLogFile,'',(New-Object System.Text.UTF8Encoding -ArgumentList $false))
    $script:logLength = 0
    $logBox.Clear()
    Append-Log "[$(Get-Date -Format HH:mm:ss)] 开始：$Action"
    $argsList = @(
        ('"' + (Join-Path $appRoot 'src\runner.mjs') + '"'),
        $Action,
        '--request', ('"' + $requestFile + '"'),
        '--state-root', ('"' + $stateRoot + '"'),
        '--ui-log', ('"' + $uiLogFile + '"')
    )
    $info = New-Object System.Diagnostics.ProcessStartInfo
    $info.FileName = $runtime.Node
    $info.Arguments = ($argsList -join ' ')
    $info.WorkingDirectory = $appRoot
    $info.UseShellExecute = $false
    $info.CreateNoWindow = $true
    if ($runtime.NodePath) { $info.EnvironmentVariables['NODE_PATH'] = $runtime.NodePath }
    $script:activeProcess = New-Object System.Diagnostics.Process
    $script:activeProcess.StartInfo = $info
    $script:activeAction = $Action
    if ($Action -eq 'capture') {
        $script:capturePending = $true
        Clear-ActivityBinding '正在读取当前文章；上一活动的编号和发布状态已解除关联。'
    }
    Set-Running $true
    $mainStatus.Text = if ($Action -eq 'platform-publish') { '正在发布到祈福平台。程序会复用每日祈福专用 Edge；如需登录，登录后会自动继续。' } else { '正在读取。可直接访问的预览不会要求登录；若页面要求登录，请在专用 Edge 中完成，程序会自动继续。' }
    $mainStatus.ForeColor = [System.Drawing.Color]::DarkBlue
    [void]$script:activeProcess.Start()
    $processTimer.Start()
}

$form = New-Object System.Windows.Forms.Form
$form.Text = '祈福活动发布助手 V1.3.15（活动链接复制版）'
$form.StartPosition = 'CenterScreen'
$form.Size = New-Object System.Drawing.Size(1130,1010)
$form.MinimumSize = New-Object System.Drawing.Size(1000,900)
$form.Font = New-Object System.Drawing.Font('Microsoft YaHei UI',10)

$rootLabel = New-Object System.Windows.Forms.Label
$rootLabel.Text = '活动归档目录'
$rootLabel.Location = New-Object System.Drawing.Point(24,23)
$rootLabel.AutoSize = $true
$form.Controls.Add($rootLabel)

$rootBox = New-Object System.Windows.Forms.TextBox
$rootBox.Location = New-Object System.Drawing.Point(150,18)
$rootBox.Size = New-Object System.Drawing.Size(780,32)
$form.Controls.Add($rootBox)

$browseButton = New-Object System.Windows.Forms.Button
$browseButton.Text = '选择目录'
$browseButton.Location = New-Object System.Drawing.Point(948,15)
$browseButton.Size = New-Object System.Drawing.Size(140,40)
$form.Controls.Add($browseButton)

$sourceGroup = New-Object System.Windows.Forms.GroupBox
$sourceGroup.Text = '1. 读取公众号文章或草稿预览'
$sourceGroup.Location = New-Object System.Drawing.Point(24,70)
$sourceGroup.Size = New-Object System.Drawing.Size(1064,155)
$form.Controls.Add($sourceGroup)

$urlLabel = New-Object System.Windows.Forms.Label
$urlLabel.Text = '文章/预览地址'
$urlLabel.Location = New-Object System.Drawing.Point(18,38)
$urlLabel.AutoSize = $true
$sourceGroup.Controls.Add($urlLabel)

$urlBox = New-Object System.Windows.Forms.TextBox
$urlBox.Location = New-Object System.Drawing.Point(140,33)
$urlBox.Size = New-Object System.Drawing.Size(680,32)
$sourceGroup.Controls.Add($urlBox)

$captureButton = New-Object System.Windows.Forms.Button
$captureButton.Text = '读取公众号内容'
$captureButton.Location = New-Object System.Drawing.Point(840,28)
$captureButton.Size = New-Object System.Drawing.Size(190,45)
$sourceGroup.Controls.Add($captureButton)

$stageStatus = New-Object System.Windows.Forms.Label
$stageStatus.Text = '尚未读取公众号内容。'
$stageStatus.Location = New-Object System.Drawing.Point(18,87)
$stageStatus.Size = New-Object System.Drawing.Size(1010,48)
$sourceGroup.Controls.Add($stageStatus)

$configGroup = New-Object System.Windows.Forms.GroupBox
$configGroup.Text = '2. 核对信息并生成本地素材包'
$configGroup.Location = New-Object System.Drawing.Point(24,240)
$configGroup.Size = New-Object System.Drawing.Size(1064,310)
$form.Controls.Add($configGroup)

$typeLabel = New-Object System.Windows.Forms.Label
$typeLabel.Text = '活动类型'
$typeLabel.Location = New-Object System.Drawing.Point(18,38)
$typeLabel.AutoSize = $true
$configGroup.Controls.Add($typeLabel)

$typeBox = New-Object System.Windows.Forms.ComboBox
$typeBox.DropDownStyle = 'DropDownList'
$script:presetKeys = @(Get-PresetKeys)
$presetConfig = Get-PresetConfig
$presetLabels = @($script:presetKeys | ForEach-Object {
    $preset = $presetConfig.PSObject.Properties[[string]$_].Value
    if (-not [string]::IsNullOrWhiteSpace([string]$preset.displayLabel)) { [string]$preset.displayLabel }
    else { [string]$preset.label }
})
$typeBox.Items.AddRange([object[]]$presetLabels)
$typeBox.SelectedIndex = 0
$typeBox.Location = New-Object System.Drawing.Point(105,33)
$typeBox.Size = New-Object System.Drawing.Size(330,32)
$configGroup.Controls.Add($typeBox)

$timeLabel = New-Object System.Windows.Forms.Label
$timeLabel.Text = '发布时间'
$timeLabel.Location = New-Object System.Drawing.Point(470,38)
$timeLabel.AutoSize = $true
$configGroup.Controls.Add($timeLabel)

$timeBox = New-Object System.Windows.Forms.TextBox
$timeBox.Location = New-Object System.Drawing.Point(555,33)
$timeBox.Size = New-Object System.Drawing.Size(250,32)
$configGroup.Controls.Add($timeBox)

$titleLabel = New-Object System.Windows.Forms.Label
$titleLabel.Text = '活动标题'
$titleLabel.Location = New-Object System.Drawing.Point(18,83)
$titleLabel.AutoSize = $true
$configGroup.Controls.Add($titleLabel)

$titleBox = New-Object System.Windows.Forms.TextBox
$titleBox.Location = New-Object System.Drawing.Point(105,78)
$titleBox.Size = New-Object System.Drawing.Size(700,32)
$configGroup.Controls.Add($titleBox)

$summaryLabel = New-Object System.Windows.Forms.Label
$summaryLabel.Text = '摘要'
$summaryLabel.Location = New-Object System.Drawing.Point(18,128)
$summaryLabel.AutoSize = $true
$configGroup.Controls.Add($summaryLabel)

$summaryBox = New-Object System.Windows.Forms.TextBox
$summaryBox.Location = New-Object System.Drawing.Point(105,123)
$summaryBox.Size = New-Object System.Drawing.Size(700,62)
$summaryBox.Multiline = $true
$configGroup.Controls.Add($summaryBox)

$offeringsLabel = New-Object System.Windows.Forms.Label
$offeringsLabel.Text = '供养物预设（每行一项，可改）'
$offeringsLabel.Location = New-Object System.Drawing.Point(830,34)
$offeringsLabel.AutoSize = $true
$configGroup.Controls.Add($offeringsLabel)

$offeringsBox = New-Object System.Windows.Forms.TextBox
$offeringsBox.Location = New-Object System.Drawing.Point(830,62)
$offeringsBox.Size = New-Object System.Drawing.Size(200,155)
$offeringsBox.Multiline = $true
$offeringsBox.ScrollBars = 'Vertical'
$configGroup.Controls.Add($offeringsBox)

$finalizeButton = New-Object System.Windows.Forms.Button
$finalizeButton.Text = '生成活动素材包'
$finalizeButton.Location = New-Object System.Drawing.Point(105,220)
$finalizeButton.Size = New-Object System.Drawing.Size(240,55)
$finalizeButton.Enabled = $false
$configGroup.Controls.Add($finalizeButton)

$openButton = New-Object System.Windows.Forms.Button
$openButton.Text = '打开生成的活动目录'
$openButton.Location = New-Object System.Drawing.Point(365,220)
$openButton.Size = New-Object System.Drawing.Size(240,55)
$openButton.Enabled = $false
$configGroup.Controls.Add($openButton)

$platformGroup = New-Object System.Windows.Forms.GroupBox
$platformGroup.Text = '3. 发布到祈福平台（创建草稿 → 配置供养物 → 复核 → 上架，可断点续跑）'
$platformGroup.Location = New-Object System.Drawing.Point(24,560)
$platformGroup.Size = New-Object System.Drawing.Size(1064,235)
$form.Controls.Add($platformGroup)

$showDateLabel = New-Object System.Windows.Forms.Label
$showDateLabel.Text = '活动/展示日期'
$showDateLabel.Location = New-Object System.Drawing.Point(18,38)
$showDateLabel.AutoSize = $true
$platformGroup.Controls.Add($showDateLabel)
$showDateBox = New-Object System.Windows.Forms.TextBox
$showDateBox.Location = New-Object System.Drawing.Point(105,33)
$showDateBox.Size = New-Object System.Drawing.Size(135,32)
$platformGroup.Controls.Add($showDateBox)

$startTimeLabel = New-Object System.Windows.Forms.Label
$startTimeLabel.Text = '开始时间'
$startTimeLabel.Location = New-Object System.Drawing.Point(260,38)
$startTimeLabel.AutoSize = $true
$platformGroup.Controls.Add($startTimeLabel)
$startTimeBox = New-Object System.Windows.Forms.TextBox
$startTimeBox.Location = New-Object System.Drawing.Point(345,33)
$startTimeBox.Size = New-Object System.Drawing.Size(185,32)
$platformGroup.Controls.Add($startTimeBox)

$endTimeLabel = New-Object System.Windows.Forms.Label
$endTimeLabel.Text = '结束时间'
$endTimeLabel.Location = New-Object System.Drawing.Point(550,38)
$endTimeLabel.AutoSize = $true
$platformGroup.Controls.Add($endTimeLabel)
$endTimeBox = New-Object System.Windows.Forms.TextBox
$endTimeBox.Location = New-Object System.Drawing.Point(635,33)
$endTimeBox.Size = New-Object System.Drawing.Size(175,32)
$platformGroup.Controls.Add($endTimeBox)

$feastDayLabel = New-Object System.Windows.Forms.Label
$feastDayLabel.Text = '展示节日'
$feastDayLabel.Location = New-Object System.Drawing.Point(820,38)
$feastDayLabel.AutoSize = $true
$platformGroup.Controls.Add($feastDayLabel)
$feastDayBox = New-Object System.Windows.Forms.TextBox
$feastDayBox.Location = New-Object System.Drawing.Point(895,33)
$feastDayBox.Size = New-Object System.Drawing.Size(145,32)
$feastDayBox.Font = New-Object System.Drawing.Font('Microsoft YaHei UI',10)
$platformGroup.Controls.Add($feastDayBox)

$appointTimeLabel = New-Object System.Windows.Forms.Label
$appointTimeLabel.Text = '祈福日期'
$appointTimeLabel.Location = New-Object System.Drawing.Point(18,83)
$appointTimeLabel.AutoSize = $true
$platformGroup.Controls.Add($appointTimeLabel)
$appointTimeBox = New-Object System.Windows.Forms.TextBox
$appointTimeBox.Location = New-Object System.Drawing.Point(105,78)
$appointTimeBox.Size = New-Object System.Drawing.Size(135,32)
$platformGroup.Controls.Add($appointTimeBox)

$sortLabel = New-Object System.Windows.Forms.Label
$sortLabel.Text = '活动顺序'
$sortLabel.Location = New-Object System.Drawing.Point(260,83)
$sortLabel.AutoSize = $true
$platformGroup.Controls.Add($sortLabel)
$sortBox = New-Object System.Windows.Forms.NumericUpDown
$sortBox.Location = New-Object System.Drawing.Point(335,78)
$sortBox.Size = New-Object System.Drawing.Size(70,32)
$sortBox.Minimum = 0
$sortBox.Maximum = 9999
$sortBox.Value = 60
$platformGroup.Controls.Add($sortBox)

$inferScheduleButton = New-Object System.Windows.Forms.Button
$inferScheduleButton.Text = '自动提取活动日期/节日'
$inferScheduleButton.Location = New-Object System.Drawing.Point(420,73)
$inferScheduleButton.Size = New-Object System.Drawing.Size(210,45)
$platformGroup.Controls.Add($inferScheduleButton)

$publishButton = New-Object System.Windows.Forms.Button
$publishButton.Text = '发布到祈福平台'
$publishButton.Location = New-Object System.Drawing.Point(645,73)
$publishButton.Size = New-Object System.Drawing.Size(190,45)
$publishButton.Enabled = $false
$platformGroup.Controls.Add($publishButton)

$openPlatformButton = New-Object System.Windows.Forms.Button
$openPlatformButton.Text = '打开平台活动管理'
$openPlatformButton.Location = New-Object System.Drawing.Point(850,73)
$openPlatformButton.Size = New-Object System.Drawing.Size(180,45)
$platformGroup.Controls.Add($openPlatformButton)

$copyActivityLinkButton = New-Object System.Windows.Forms.Button
$copyActivityLinkButton.Text = '复制活动链接'
$copyActivityLinkButton.Location = New-Object System.Drawing.Point(850,120)
$copyActivityLinkButton.Size = New-Object System.Drawing.Size(180,38)
$copyActivityLinkButton.Enabled = $false
$platformGroup.Controls.Add($copyActivityLinkButton)

$printTitleLabel = New-Object System.Windows.Forms.Label
$printTitleLabel.Text = '打印标题'
$printTitleLabel.Location = New-Object System.Drawing.Point(18,127)
$printTitleLabel.AutoSize = $true
$platformGroup.Controls.Add($printTitleLabel)
$printTitleBox = New-Object System.Windows.Forms.TextBox
$printTitleBox.Location = New-Object System.Drawing.Point(105,122)
$printTitleBox.Size = New-Object System.Drawing.Size(530,32)
$printTitleBox.Enabled = $false
$platformGroup.Controls.Add($printTitleBox)
$printTitleHint = New-Object System.Windows.Forms.Label
$printTitleHint.Text = '单独填写；不自动使用文章标题'
$printTitleHint.Location = New-Object System.Drawing.Point(645,127)
$printTitleHint.AutoSize = $true
$platformGroup.Controls.Add($printTitleHint)

$platformStatus = New-Object System.Windows.Forms.Label
$platformStatus.Text = '请先生成活动素材包。发布按钮会在执行前显示活动标题、日期和供养物供您确认。'
$platformStatus.Location = New-Object System.Drawing.Point(18,165)
$platformStatus.Size = New-Object System.Drawing.Size(1012,50)
$platformStatus.ForeColor = [System.Drawing.Color]::DimGray
$platformGroup.Controls.Add($platformStatus)

$mainStatus = New-Object System.Windows.Forms.Label
$mainStatus.Text = '本软件只读取公众号素材；“发布到祈福平台”需单独确认，不会发布公众号文章。'
$mainStatus.Location = New-Object System.Drawing.Point(24,807)
$mainStatus.Size = New-Object System.Drawing.Size(1064,32)
$mainStatus.ForeColor = [System.Drawing.Color]::DarkGreen
$form.Controls.Add($mainStatus)

$logBox = New-Object System.Windows.Forms.TextBox
$logBox.Location = New-Object System.Drawing.Point(24,840)
$logBox.Size = New-Object System.Drawing.Size(1064,115)
$logBox.Anchor = 'Top,Bottom,Left,Right'
$logBox.Multiline = $true
$logBox.ScrollBars = 'Vertical'
$logBox.ReadOnly = $true
$logBox.Font = New-Object System.Drawing.Font('Consolas',10)
$form.Controls.Add($logBox)

$processTimer = New-Object System.Windows.Forms.Timer
$processTimer.Interval = 250
$processTimer.Add_Tick({
    Refresh-Log
    if ($script:activeProcess -and $script:activeProcess.HasExited) {
        $processTimer.Stop()
        Refresh-Log
        $code = $script:activeProcess.ExitCode
        $script:activeProcess.Dispose()
        $script:activeProcess = $null
        Set-Running $false
        if ($code -eq 0) {
            $script:capturePending = $false
            Load-Stage
            Load-LastFolder
            if ($script:activeAction -eq 'platform-publish' -and (Test-CurrentActivityBinding)) {
                $verified = Read-JsonFile (Join-Path $script:lastFolder 'activity-manifest.json')
                if ($verified.online.status -eq 'published' -and $verified.online.verification.published -eq $true) {
                    $platformStatus.Text = "已完成线上复核：活动编号 $($verified.online.platformActivityId)；$($verified.online.activityUrl)"
                    $platformStatus.ForeColor = [System.Drawing.Color]::DarkGreen
                }
            }
            $mainStatus.Text = if ($script:activeAction -eq 'platform-publish') { '祈福平台发布流程已完成并复核。活动编号和链接已写入素材包清单。' } elseif ($script:activeAction -eq 'finalize' -and $script:lastFolder) { "素材包已生成：$($script:lastFolder)" } else { '公众号内容读取完成，请核对信息后生成素材包。' }
            $mainStatus.ForeColor = [System.Drawing.Color]::DarkGreen
        } else {
            Load-LastFolder
            $mainStatus.Text = if ($script:activeAction -eq 'platform-publish') { '发布尚未完成，请查看日志。上传记录已按步骤保存；若为文件占用，恢复可写后可直接点击发布续跑。' } else { '操作未完成，请查看日志。已经成功的暂存文件不会写入活动归档目录。' }
            $mainStatus.ForeColor = [System.Drawing.Color]::DarkRed
        }
        $script:activeAction = $null
    }
})

$browseButton.Add_Click({
    $dialog = New-Object System.Windows.Forms.FolderBrowserDialog
    $dialog.Description = '选择“@活动”目录'
    if (Test-Path -LiteralPath $rootBox.Text) { $dialog.SelectedPath = $rootBox.Text }
    if ($dialog.ShowDialog() -eq 'OK') { $rootBox.Text = $dialog.SelectedPath; Save-Settings }
})

$typeBox.Add_SelectedIndexChanged({ Apply-Preset; if (-not $script:running) { Save-Settings } })
$urlBox.Add_TextChanged({ if (-not $script:loadingContext -and -not $script:running) { Load-LastFolder } })
$rootBox.Add_TextChanged({ if (-not $script:loadingContext -and -not $script:running) { Load-LastFolder } })

$captureButton.Add_Click({
    if ([string]::IsNullOrWhiteSpace($urlBox.Text)) {
        [System.Windows.Forms.MessageBox]::Show('请粘贴公众号文章或草稿预览地址。','缺少地址') | Out-Null
        return
    }
    Save-Settings
    Start-NodeAction 'capture' ([ordered]@{ url = $urlBox.Text.Trim() })
})

$finalizeButton.Add_Click({
    if ([string]::IsNullOrWhiteSpace($titleBox.Text)) {
        [System.Windows.Forms.MessageBox]::Show('活动标题不能为空。','缺少标题') | Out-Null
        return
    }
    $type = Get-SelectedActivityType
    Save-Settings
    Start-NodeAction 'finalize' ([ordered]@{
        'activity-root' = $rootBox.Text.Trim()
        title = $titleBox.Text.Trim()
        summary = $summaryBox.Text.Trim()
        'publish-time' = $timeBox.Text.Trim()
        type = $type
        offerings = (@($offeringsBox.Lines) | Where-Object { -not [string]::IsNullOrWhiteSpace($_) } | ForEach-Object { $_.Trim() }) -join '|'
    })
})

$openButton.Add_Click({
    if ($script:lastFolder -and (Test-Path -LiteralPath $script:lastFolder)) { Start-Process explorer.exe -ArgumentList ('"' + $script:lastFolder + '"') }
})

$inferScheduleButton.Add_Click({
    $manifest = $null
    if ((Test-CurrentActivityBinding) -and (Test-Path -LiteralPath (Join-Path $script:lastFolder 'activity-manifest.json'))) {
        $manifest = Read-JsonFile (Join-Path $script:lastFolder 'activity-manifest.json')
    }
    if ($null -eq $manifest) {
        $current = Read-JsonFile (Join-Path $stateRoot 'current-stage.json')
        if ($current -and (Test-Path -LiteralPath (Join-Path $current.stageDir 'stage-manifest.json'))) {
            $manifest = Read-JsonFile (Join-Path $current.stageDir 'stage-manifest.json')
        }
    }
    $sourceTitle = if (-not [string]::IsNullOrWhiteSpace($titleBox.Text)) { $titleBox.Text.Trim() } elseif ($manifest) { [string]$manifest.source.title } else { '' }
    $sourceTime = if (-not [string]::IsNullOrWhiteSpace($timeBox.Text)) { $timeBox.Text.Trim() } elseif ($manifest) { [string]$manifest.source.publishTime } else { '' }
    $imageDateEvidence = if ($manifest) { $manifest.suggestions.platform.imageDateEvidence } else { $null }
    $suggestion = Get-ScheduleSuggestion $sourceTitle $sourceTime $imageDateEvidence
    if (-not (Apply-PlatformSuggestion $suggestion)) {
        [System.Windows.Forms.MessageBox]::Show('没有从图片或标题中可靠识别出活动日期。请手动填写“活动/展示日期”；离开该输入框后，祈福日期和结束时间会自动同步。节日名称仍可手动修改。','需要填写活动日期') | Out-Null
    }
    Save-Settings
})

$showDateBox.Add_Leave({ if (Sync-PlatformDatesFromEventDate) { Save-Settings } })
$printTitleBox.Add_Leave({ if (-not $script:running) { Save-Settings } })

$publishButton.Add_Click({
    if (-not (Test-CurrentActivityBinding)) {
        Load-LastFolder
        [System.Windows.Forms.MessageBox]::Show('当前文章与素材包尚未绑定，请先读取文章并生成素材包。不会更新上一活动。','素材包未就绪') | Out-Null
        return
    }
    if (-not (Sync-PlatformDatesFromEventDate)) {
        [System.Windows.Forms.MessageBox]::Show('活动/展示日期格式不正确，请使用 YYYY-MM-DD。','活动日期错误') | Out-Null
        return
    }
    foreach ($item in @($showDateBox,$startTimeBox,$endTimeBox,$appointTimeBox)) {
        if ([string]::IsNullOrWhiteSpace($item.Text)) {
            [System.Windows.Forms.MessageBox]::Show('展示日期、开始时间、结束时间和祈福日期都必须填写。','发布设置不完整') | Out-Null
            return
        }
    }
    if (-not (Test-PlatformScheduleOrder)) { return }
    $manifest = Read-JsonFile (Join-Path $script:lastFolder 'activity-manifest.json')
    if ([string]::IsNullOrWhiteSpace($printTitleBox.Text)) {
        [System.Windows.Forms.MessageBox]::Show('请单独填写打印标题，不会自动使用文章标题。','缺少打印标题') | Out-Null
        $printTitleBox.Focus()
        return
    }
    $currentOfferings = @($offeringsBox.Lines | ForEach-Object { $_.Trim() } | Where-Object { -not [string]::IsNullOrWhiteSpace($_) } | Select-Object -Unique)
    if ($currentOfferings.Count -eq 0) {
        [System.Windows.Forms.MessageBox]::Show('当前界面的供养物清单为空，不能发布。','供养物缺失') | Out-Null
        return
    }
    $storedOfferings = if ($manifest) { @($manifest.offerings) } else { @() }
    $offeringsChanged = (($currentOfferings -join "`n") -cne ($storedOfferings -join "`n"))
    $offerings = $currentOfferings -join '、'
    $offeringNotice = if ($offeringsChanged) { "`r`n注意：素材包中的旧供养物清单将更新为当前界面清单。" } else { '' }
    $message = "将把以下活动发布到祈福平台：`r`n`r`n标题：$($manifest.source.title)`r`n打印标题：$($printTitleBox.Text.Trim())`r`n活动顺序：$([int]$sortBox.Value)（越大越靠前）`r`n活动/展示日期：$($showDateBox.Text)`r`n活动期间：$($startTimeBox.Text) 至 $($endTimeBox.Text)`r`n展示节日：$($feastDayBox.Text)`r`n祈福日期：$($appointTimeBox.Text)`r`n牌位起始日期：$($showDateBox.Text) 00:00:00`r`n供养物显示顺序（从前到后）：$offerings$offeringNotice`r`n`r`n程序会创建草稿、按上述顺序配置供养物、复核后上架。中断后可续跑，是否继续？"
    $message += "`r`n`r`n自动排除点击下方图片 / 点击参与入口图；若活动已存在，会清理同一活动详情中的对应图片并复核。"
    if ([System.Windows.Forms.MessageBox]::Show($message,'确认发布到祈福平台',[System.Windows.Forms.MessageBoxButtons]::YesNo,[System.Windows.Forms.MessageBoxIcon]::Warning) -ne [System.Windows.Forms.DialogResult]::Yes) { return }
    Save-Settings
    Start-NodeAction 'platform-publish' ([ordered]@{
        folder = $script:lastFolder
        'expected-source-url' = $urlBox.Text.Trim()
        'show-date' = $showDateBox.Text.Trim()
        'start-time' = $startTimeBox.Text.Trim()
        'end-time' = $endTimeBox.Text.Trim()
        'appoint-time' = $appointTimeBox.Text.Trim()
        'feast-day' = $feastDayBox.Text.Trim()
        'activity-sort' = [string][int]$sortBox.Value
        'print-title' = $printTitleBox.Text.Trim()
        offerings = $currentOfferings -join '|'
        'activity-type' = Get-SelectedActivityType
    })
})

$openPlatformButton.Add_Click({ Start-Process 'http://admin.stqifu.com/activity/list/currency' })
$copyActivityLinkButton.Add_Click({
    $activityUrl = Get-CurrentActivityUrl
    if ([string]::IsNullOrWhiteSpace($activityUrl)) {
        Update-ActivityLinkButton
        [System.Windows.Forms.MessageBox]::Show('当前活动还没有可复制的平台链接。请先完成发布和线上复核。','活动链接尚未生成') | Out-Null
        return
    }
    try {
        [System.Windows.Forms.Clipboard]::SetText($activityUrl)
        $platformStatus.Text = "活动链接已复制：$activityUrl"
        $platformStatus.ForeColor = [System.Drawing.Color]::DarkGreen
    } catch {
        [System.Windows.Forms.MessageBox]::Show(('复制活动链接失败：' + $_.Exception.Message),'剪贴板不可用') | Out-Null
    }
})

$form.Add_FormClosing({
    if ($script:activeProcess -and -not $script:activeProcess.HasExited) {
        $_.Cancel = $true
        [System.Windows.Forms.MessageBox]::Show('正在处理素材，请等待当前步骤结束。','正在运行') | Out-Null
    } else {
        Save-Settings
    }
})
$form.Add_FormClosed({ Exit-PrayerSingleInstance $instance })

$saved = Read-JsonFile $settingsFile
$script:printTitleDraftFolder = [string]$saved.printTitleDraftFolder
$script:printTitleDraft = [string]$saved.printTitleDraft
$root = Find-PrayerActivityRoot -SavedRoot ([string]$saved.activityRoot)
if ($root) { $rootBox.Text = $root }
$savedType = [string]$saved.activityType
for ($presetIndex = 0; $presetIndex -lt $script:presetKeys.Count; $presetIndex += 1) {
    if ([string]$script:presetKeys[$presetIndex] -eq $savedType) {
        $typeBox.SelectedIndex = $presetIndex
        break
    }
}
Apply-Preset
$today = Get-Date
$showDateBox.Text = if ($saved.platformShowDate) { [string]$saved.platformShowDate } else { $today.ToString('yyyy-MM-dd') }
$startTimeBox.Text = if ($saved.platformStartTime) { [string]$saved.platformStartTime } else { $today.ToString('yyyy-MM-dd 00:00:00') }
$endTimeBox.Text = if ($saved.platformEndTime) { [string]$saved.platformEndTime } else { $today.ToString('yyyy-MM-dd 10:00:00') }
$appointTimeBox.Text = if ($saved.platformAppointTime) { [string]$saved.platformAppointTime } else { $today.ToString('yyyy-MM-dd') }
Set-FeastDayText ([string]$saved.platformFeastDay)
if ($null -ne $saved.platformSort) {
    $savedSort = 0
    if ([int]::TryParse([string]$saved.platformSort,[ref]$savedSort)) { $sortBox.Value = [Math]::Min(9999,[Math]::Max(0,$savedSort)) }
}
Load-Stage
Load-LastFolder
if ($env:ACTIVITY_UI_SMOKE_TEST -eq '1') {
    . (Join-Path $appRoot 'tests\print-title-ui-tests.ps1')
    . (Join-Path $appRoot 'tests\activity-binding-ui-tests.ps1')
    . (Join-Path $appRoot 'tests\schedule-ui-tests.ps1')
    Write-Output "UI_SMOKE_OK|root=$($rootBox.Text)|type=$($typeBox.SelectedIndex)|offerings=$(@($offeringsBox.Lines).Count)|sort=$([int]$sortBox.Value)"
    $form.Dispose()
    Exit-PrayerSingleInstance $instance
    exit 0
}
[void]$form.ShowDialog()
