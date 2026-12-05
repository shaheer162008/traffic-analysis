@echo off
setlocal
title Traffic Analysis System
set "ROOT=%~dp0"
if "%ROOT:~-1%"=="\" set "ROOT=%ROOT:~0,-1%"
cd /d "%ROOT%"

echo ============================================================
echo   Traffic Analysis System - One-Click Launcher
echo ============================================================
echo.
echo [1/3] Checking Docker Desktop...
docker info >nul 2>&1
if not errorlevel 1 goto docker_ready

echo Starting Docker Desktop, please wait (30-60s)...
if exist "C:\Program Files\Docker\Docker\Docker Desktop.exe" (
  start "" "C:\Program Files\Docker\Docker\Docker Desktop.exe"
)

:wait_docker
timeout /t 4 /nobreak >nul
docker info >nul 2>&1
if errorlevel 1 goto wait_docker

:docker_ready
echo [OK] Docker Desktop is running.
echo.
echo [2/3] Starting Supabase (PostgreSQL + Local Storage)...
powershell -NoProfile -ExecutionPolicy Bypass -File "%ROOT%\scripts\supabase-up.ps1"
if errorlevel 1 (
  echo.
  echo [ERROR] Supabase failed to start. Please check Docker Desktop.
  pause
  exit /b 1
)

echo.
echo [3/3] Starting Pipeline 1 + Pipeline 2 + Next.js in WSL...
wsl -d Ubuntu --cd "%ROOT%" bash scripts/run-all.sh
echo.
echo Services stopped.
pause
