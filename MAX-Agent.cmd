@echo off
setlocal
cd /d "%~dp0"
set "PYTHONUTF8=1"
set "MAX_AGENT_DATABASE_URL="
set "MAX_AGENT_DB_PATH=%APPDATA%\Local Codex Open Source\max-agent.sqlite3"
set "MAX_AGENT_AER_DIR=%APPDATA%\Local Codex Open Source\aer"
set "PYTHONPATH=%~dp0vendor\max-agent\src"
node "%~dp0src\launch.cjs" --max-agent %*
exit /b %errorlevel%
