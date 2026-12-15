@echo off
powershell -NoProfile -ExecutionPolicy Bypass -File "%~dp0new-token.ps1" -Force
echo.
pause
