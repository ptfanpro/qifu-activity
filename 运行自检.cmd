@echo off
setlocal
powershell.exe -NoProfile -ExecutionPolicy Bypass -File "%~dp0ui\Run-Tests.ps1"
if errorlevel 1 goto fail
echo.
echo 全部自检通过。
pause
exit /b 0
:fail
echo.
echo 自检失败，请把本窗口内容发给 Codex。
pause
exit /b 1
