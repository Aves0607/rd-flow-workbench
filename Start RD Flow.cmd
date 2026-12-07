@echo off
setlocal
set ELECTRON_RUN_AS_NODE=
if not exist "%~dp0desktop\RD Flow 64 Workbench.exe" (
  echo Workbench executable missing. Run "Build RD Flow.bat" first.
  pause
  exit /b 1
)
start "" "%~dp0desktop\RD Flow 64 Workbench.exe"
