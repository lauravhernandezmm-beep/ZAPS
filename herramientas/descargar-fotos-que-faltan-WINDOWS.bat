@echo off
chcp 65001 >nul
powershell -NoProfile -ExecutionPolicy Bypass -File "%~dp0descargar-fotos-que-faltan.ps1"
echo.
pause
