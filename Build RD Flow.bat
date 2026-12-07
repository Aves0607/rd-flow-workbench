@echo off
setlocal
pushd "%~dp0" || exit /b 1
node scripts\build-desktop.cjs
set "build_result=%errorlevel%"
popd
exit /b %build_result%
