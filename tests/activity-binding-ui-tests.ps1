# Executed inside the real WinForms UI with isolated synthetic state only.
if ($env:ACTIVITY_UI_SMOKE_TEST -ne '1') { throw 'Smoke mode required.' }
$oldFolder = $script:lastFolder
$oldManifestPath = Join-Path $oldFolder 'activity-manifest.json'
$oldManifest = Read-JsonFile $oldManifestPath
$oldManifest.online = @{ status = 'published'; platformActivityId = 901; activityUrl = 'https://example.test/activity/901' }
Write-PrayerAtomicJson -Path $oldManifestPath -Value $oldManifest
Load-LastFolder
if ($platformStatus.Text -notmatch '待线上复核' -or $platformStatus.ForeColor -eq [System.Drawing.Color]::DarkGreen) { throw 'Cached published state must not claim live publication.' }
if (-not $copyActivityLinkButton.Enabled -or (Get-CurrentActivityUrl) -cne 'https://example.test/activity/901') { throw 'A bound published activity must expose its own copyable link.' }
$script:running = $true
Update-ActivityLinkButton
if ($copyActivityLinkButton.Enabled) { throw 'Copy link must be disabled while an action is running.' }
$script:running = $false
Update-ActivityLinkButton
if (-not $copyActivityLinkButton.Enabled) { throw 'Copy link must recover after the action ends.' }
$stageDir = Join-Path $stateRoot 'synthetic-stage'
New-Item -ItemType Directory -Force -Path $stageDir | Out-Null
Write-PrayerAtomicJson -Path (Join-Path $stageDir 'stage-manifest.json') -Value @{
    source = @{ url = 'https://example.test/new-article'; title = '新的测试文章'; summary = ''; publishTime = '' }
    assets = @{ body = @() }; checks = @{ duplicateGroups = @(); warnings = @() }
}
Write-PrayerAtomicJson -Path (Join-Path $stateRoot 'current-stage.json') -Value @{ stageDir = $stageDir }
$urlBox.Text = 'https://example.test/redirecting-preview'
$script:activeAction = 'capture'
Load-Stage
$script:activeAction = $null
if ($urlBox.Text -cne 'https://example.test/new-article') { throw 'Successful capture must bind its final redirected source URL.' }
Load-LastFolder
if ($script:lastFolder -or $publishButton.Enabled -or $copyActivityLinkButton.Enabled -or $platformStatus.Text -match '901') { throw 'New capture must detach old published folder, ID and copyable link.' }
if ($printTitleBox.Text) { throw 'New article must not inherit the old print title.' }
Set-Running $true
Set-Running $false
if ($publishButton.Enabled) { throw 'Completing a failed capture must not re-enable the old package.' }
# Simulate restart with the same mismatched pointer files.
$script:lastFolder = $null
Load-Stage
Load-LastFolder
if ($script:lastFolder -or $publishButton.Enabled) { throw 'Restart must not recover another article package.' }
# Finalization clears stage, and an explicitly generated current package binds.
Remove-Item -LiteralPath (Join-Path $stateRoot 'current-stage.json')
$urlBox.Text = ''
Set-TestActivity 'activity-d' '本活动的独立打印标题'
if (-not $publishButton.Enabled -or $copyActivityLinkButton.Enabled -or -not (Test-CurrentActivityBinding)) { throw 'Matching unpublished material must be publishable without exposing a stale link.' }
$boundFolder = $script:lastFolder
$urlBox.Text = 'https://example.test/another-article'
if ($publishButton.Enabled -or $copyActivityLinkButton.Enabled -or (Test-CurrentActivityBinding)) { throw 'Editing the URL must invalidate the publish target and copyable link before capture.' }
$urlBox.Text = 'https://example.test/activity-d'
Load-LastFolder
if ($script:lastFolder -ne $boundFolder -or -not $publishButton.Enabled) { throw 'Returning to the same source must restore its own package.' }
# An invalid pointer must not fall through to last success.
Write-PrayerAtomicJson -Path (Join-Path $stateRoot 'current-stage.json') -Value @{ stageDir = (Join-Path $stateRoot 'missing-stage') }
Load-Stage
Load-LastFolder
if ($publishButton.Enabled -or $script:lastFolder) { throw 'Broken pending stage must block stale recovery.' }
Write-PrayerAtomicJson -Path (Join-Path $stateRoot 'current-stage.json') -Value @{}
Load-Stage
Load-LastFolder
if ($publishButton.Enabled -or $script:lastFolder) { throw 'Missing stageDir must fail closed without crashing startup.' }
Remove-Item -LiteralPath (Join-Path $stateRoot 'current-stage.json')
$urlBox.Text = ''
Load-LastFolder
$rootBox.Text = Join-Path $stateRoot 'another-root'
Load-LastFolder
if ($publishButton.Enabled -or $script:lastFolder) { throw 'Changing archive root must detach material from another root.' }
$rootBox.Text = $stateRoot
$urlBox.Text = ''
Load-LastFolder
Write-Output 'ACTIVITY_BINDING_UI_OK|capture|restart|cached|url-edit|invalid-stage|root|same-source|copy-link'
