@echo off
setlocal
powershell.exe -NoProfile -ExecutionPolicy Bypass -Command "$shell=New-Object -ComObject WScript.Shell; $shortcut=$shell.CreateShortcut([IO.Path]::Combine([Environment]::GetFolderPath('Desktop'),'祈福活动发布助手.lnk')); $shortcut.TargetPath='%~dp0启动活动发布助手.cmd'; $shortcut.WorkingDirectory='%~dp0'; $shortcut.IconLocation='%SystemRoot%\System32\shell32.dll,71'; $shortcut.Save()"
echo 已创建桌面快捷方式。
pause
