# Runs inside the constructed UI, using only Run-Tests' isolated local state.
if ($env:ACTIVITY_UI_SMOKE_TEST -ne '1') { throw 'Smoke mode required.' }
function Assert-PrintTitle($Expected, [string]$Context) {
    if ($printTitleBox.Text -cne $Expected) { throw "Independent print title failed: $Context" }
}
function Set-TestActivity([string]$Name, $PrintTitle) {
    $folder = Join-Path $stateRoot $Name
    New-Item -ItemType Directory -Force -Path $folder | Out-Null
    $manifest = @{ source = @{ url = "https://example.test/$Name"; title = '测试文章标题'; summary = '' }; online = @{ status = 'pending-platform-creation' } }
    if ($null -ne $PrintTitle) { $manifest.printTitle = $PrintTitle }
    Write-PrayerAtomicJson -Path (Join-Path $folder 'activity-manifest.json') -Value $manifest
    Write-PrayerAtomicJson -Path (Join-Path $stateRoot 'last-finalize.json') -Value @{ folder = $folder }
    $rootBox.Text = $stateRoot
    $urlBox.Text = ''
    Load-LastFolder
}

Assert-PrintTitle '' 'legacy settings must not supply an article title'
if ($printTitleBox.Enabled) { throw 'Printing field must wait for a material package.' }
Set-TestActivity 'activity-a' $null
Assert-PrintTitle '' 'old material without an explicit value starts blank'
if (-not $printTitleBox.Enabled) { throw 'Printing field must be editable for a material package.' }
$printTitleBox.Text = '自主打印标题 & 吉祥'
Save-Settings
$savedDraft = Read-JsonFile $settingsFile
if ($savedDraft.printTitleDraft -cne $printTitleBox.Text -or $savedDraft.printTitleDraftFolder -ne $script:lastFolder) {
    throw 'Printing title draft was not persisted with its material folder.'
}
$titleBox.Text = '另一个文章标题'
Apply-Preset
[void](Sync-PlatformDatesFromEventDate)
Load-LastFolder
Assert-PrintTitle '自主打印标题 & 吉祥' 'editing article, preset, dates or reloading the same activity'
Set-Running $true
if ($printTitleBox.Enabled) { throw 'Printing field must be locked during a publish.' }
Set-Running $false
if (-not $printTitleBox.Enabled) { throw 'Printing field must unlock after a publish.' }

# Recreate startup state from saved settings rather than keeping textbox state.
$script:lastFolder = $null
$printTitleBox.Text = ''
$script:printTitleDraftFolder = [string]$savedDraft.printTitleDraftFolder
$script:printTitleDraft = [string]$savedDraft.printTitleDraft
Load-LastFolder
Assert-PrintTitle '自主打印标题 & 吉祥' 'restart restores this activity draft'
Set-TestActivity 'activity-b' $null
Assert-PrintTitle '' 'another activity must not inherit the preceding title'
Set-TestActivity 'activity-c' '此活动已自定义的打印标题'
Assert-PrintTitle '此活动已自定义的打印标题' 'explicit manifest value survives migration'
$printTitleBox.Text = ''
Save-Settings
$script:lastFolder = $null
Load-LastFolder
Assert-PrintTitle '' 'explicitly cleared draft must stay blank, not restore the manifest value'
Write-Output 'PRINT_TITLE_UI_OK|independent|persisted|restart|isolated|legacy|clear|running'

# Optional local render for visual QA. Never reads or changes a real activity.
if ($env:ACTIVITY_UI_SMOKE_IMAGE) {
    $printTitleBox.Text = '中元节祈福（自定义打印标题示例）'
    $form.ShowInTaskbar = $false
    $form.StartPosition = 'Manual'
    $form.Location = New-Object System.Drawing.Point(-20000,-20000)
    $form.Show()
    [System.Windows.Forms.Application]::DoEvents()
    $bitmap = New-Object System.Drawing.Bitmap($form.Width, $form.Height)
    try {
        $form.DrawToBitmap($bitmap, (New-Object System.Drawing.Rectangle(0,0,$form.Width,$form.Height)))
        $bitmap.Save($env:ACTIVITY_UI_SMOKE_IMAGE, [System.Drawing.Imaging.ImageFormat]::Png)
    } finally { $bitmap.Dispose(); $form.Hide() }
}
