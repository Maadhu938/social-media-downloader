@echo off
cd /d "%~dp0"
python -m backend.desktop
if errorlevel 1 pause
