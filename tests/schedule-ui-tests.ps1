# Executed inside the real WinForms UI with isolated synthetic state only.
if ($env:ACTIVITY_UI_SMOKE_TEST -ne '1') { throw 'Smoke mode required.' }

$utf8 = [System.Text.Encoding]::UTF8
$title = $utf8.GetString([Convert]::FromBase64String('44CQ5LiZ5Y2I5bm0wrflhavmnIjljYHkupTjgJHkuK3np4voioLvvIzmga3ov47mnIjlhYnoj6nokKjlnKPor57vvIE='))
$feast = $utf8.GetString([Convert]::FromBase64String('5Lit56eL6IqC'))
$weakText = $utf8.GetString([Convert]::FromBase64String('MjAyNuW5tDnmnIgy'))
$weakEvidence = [PSCustomObject]@{
    status = 'recognized'
    eventDate = '2026-09-02'
    sourceFile = 'body-001.jpg'
    matchedText = $weakText
    candidates = @([PSCustomObject]@{ eventDate = '2026-09-02'; sourceFile = 'body-001.jpg'; matchedText = $weakText })
}
$suggestion = Get-ScheduleSuggestion $title '2026-09-16 10:30' $weakEvidence
if ($null -eq $suggestion -or $suggestion.eventDate -ne '2026-09-25' -or $suggestion.feastDay -ne $feast) {
    throw 'UTF-8 schedule suggestion or weak OCR fallback failed.'
}

$showDateBox.Text = '2026-09-02'
$startTimeBox.Text = '2026-09-16 00:00:00'
$endTimeBox.Text = '2026-09-02 10:00:00'
if (Test-PlatformScheduleOrder $false) { throw 'Expired activity schedule must be blocked before platform launch.' }

$showDateBox.Text = '2026-09-25'
$startTimeBox.Text = '2026-09-16 00:00:00'
$endTimeBox.Text = '2026-09-25 10:00:00'
if (-not (Test-PlatformScheduleOrder $false)) { throw 'A future activity schedule must remain publishable.' }

Write-Output 'SCHEDULE_UI_OK|utf8-json|weak-ocr|expired-blocked|future-accepted'
