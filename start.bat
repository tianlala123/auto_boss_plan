@echo off
chcp 65001 >nul
cd /d "%~dp0boss-desktop-app"
if not exist "%~dp0.venv\Scripts\python.exe" (
    echo Virtual environment not found: %~dp0.venv\Scripts\python.exe
    pause
    exit /b 1
)
"%~dp0.venv\Scripts\python.exe" app.py
pause
