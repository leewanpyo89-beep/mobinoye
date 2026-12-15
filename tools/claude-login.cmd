@echo off
chcp 65001 >nul
"%USERPROFILE%\.local\bin\claude.exe" auth login
echo.
"%USERPROFILE%\.local\bin\claude.exe" auth status
echo.
pause
