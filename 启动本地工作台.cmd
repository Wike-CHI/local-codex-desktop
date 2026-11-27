@echo off
cd /d "%~dp0"
if not exist "node_modules\electron\dist\electron.exe" (
  echo Dependencies missing. Run setup.ps1 first.
  pause
  exit /b 1
)
set "ELECTRON_OVERRIDE_DIST_PATH="
call npm start
if errorlevel 1 (
  echo Startup failed. See the message above.
  pause
)
