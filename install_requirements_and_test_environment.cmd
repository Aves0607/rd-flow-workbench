@echo off
setlocal
powershell.exe -NoLogo -NoProfile -ExecutionPolicy Bypass -File "%~dp0scripts\install-runtime.ps1" %*
set "install_result=%errorlevel%"
if "%~1"=="" pause
exit /b %install_result%
