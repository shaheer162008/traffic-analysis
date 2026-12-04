@echo off
REM ============================================================
REM  ONE-CLICK START (double-click START.bat or run-all.bat)
REM  Docker + Supabase -> Pipeline 1 -> Pipeline 2 -> Next.js
REM  Dashboard: http://localhost:3000   (Ctrl+C in this window stops everything)
REM ============================================================
cd /d "%~dp0"

echo [1/3] Checking Docker Desktop...
docker info >nul 2>&1
if errorlevel 1 (
  echo Starting Docker Desktop, please wait...
  start "" "C:\Program Files\Docker\Docker\Docker Desktop.exe"
  :waitdocker
  timeout /t 5 /nobreak >nul
  docker info >nul 2>&1
  if errorlevel 1 goto waitdocker
)

echo [2/3] Starting Supabase (database + storage)...
powershell -NoProfile -ExecutionPolicy Bypass -File "%~dp0supabase-up.ps1"
if errorlevel 1 (
  echo Supabase start failed.
  pause
  exit /b 1
)

echo [3/3] Starting Pipelines + Next.js in WSL (auto-rebuilds UI if code changed)...
wsl -d Ubuntu --cd "%~dp0" bash -c "pkill -f 'service.app' ; pkill -f 'pipeline-1/run.py' ; pkill -f 'worker.py' ; pkill -f 'next-server' ; pkill -f 'next start' ; sleep 1 ; bash run-all.sh"
pause
