@echo off
chcp 65001 >nul
title ZAPS - Descargar imagenes
echo Descargando las fotos del catalogo de ZAPS...
echo.
powershell -NoProfile -ExecutionPolicy Bypass -File "%~dp0descargar-imagenes.ps1"
echo.
pause
