@echo off
chcp 65001 >nul
"D:\Program Files (x86)\node\node.exe" "%~dp0live-model-acceptance.cjs"
echo.
pause
