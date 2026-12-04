#!/usr/bin/env bash
# Starts everything (inside WSL/Linux): Pipeline 1 -> Pipeline 2 worker -> Next.js
# Configure RTSP camera URLs manually from the Next.js Settings page.
set -uo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
LOG_DIR="$ROOT/output/logs"
PIDS=(); NAMES=(); LOGS=()
export PATH="$HOME/.local/bin:$HOME/.local/node/bin:$PATH"

fail() { echo "[ERROR] $*" >&2; exit 1; }
step() { echo; echo "=== $*"; }

[ -f "$ROOT/.env" ] || fail ".env missing in $ROOT"
[ -x "$ROOT/pipeline-1/.venv/bin/python" ] || fail "pipeline-1/.venv missing"
[ -x "$ROOT/pipeline-2/.venv/bin/python" ] || fail "pipeline-2/.venv missing"

# ---- load .env
set -a; . <(tr -d '\r' < "$ROOT/.env"); set +a
export PIPELINE_TOKEN="${PIPELINE_TOKEN:-$SERVICE_TOKEN}"
export VIDEO_DIR="$ROOT/media"
export MODELS_DIR="$ROOT/models"
export PIPELINE_SNAPSHOT_ROOT="$ROOT/output/snapshots"
export CACHE_DIR="${CACHE_DIR:-$HOME/.cache/traffic-analysis/images}"
export CPK_SKIP_SETUP=1
mkdir -p "$LOG_DIR" "$PIPELINE_SNAPSHOT_ROOT" "$CACHE_DIR" "$MODELS_DIR"

# ---- Node.js inside WSL (user-level, no sudo). The Windows npm that leaks into PATH is NOT used.
if ! [ -x "$HOME/.local/node/bin/node" ]; then
  step "Installing Node.js 22 into ~/.local/node"
  F=$(curl -fsSL https://nodejs.org/dist/latest-v22.x/SHASUMS256.txt | grep -o 'node-v[0-9.]*-linux-x64.tar.gz' | head -1)
  [ -n "$F" ] || fail "could not resolve Node.js download"
  curl -fsSL "https://nodejs.org/dist/latest-v22.x/$F" -o /tmp/node.tgz || fail "node download failed"
  mkdir -p "$HOME/.local/node" && tar -xzf /tmp/node.tgz -C "$HOME/.local/node" --strip-components=1 || fail "node extract failed"
fi

# ---- 1) Supabase is started on the Windows side by supabase-up.ps1 (run-all.bat does this).
step "Waiting for Supabase Postgres on 127.0.0.1:5432"
for i in $(seq 1 60); do
  (exec 3<>/dev/tcp/127.0.0.1/5432) 2>/dev/null && break
  sleep 2
done
(exec 3<>/dev/tcp/127.0.0.1/5432) 2>/dev/null || fail "Supabase Postgres not reachable. Run supabase-up.ps1 first (or use run-all.bat)."
# ---- process helpers
start_service() {
  local name="$1" dir="$2" log="$3"; shift 3
  ( cd "$dir"; exec setsid "$@" ) >"$log" 2>&1 &
  PIDS+=("$!"); NAMES+=("$name"); LOGS+=("$log")
  echo "[$name] started (PID $!) log: ${log#$ROOT/}"
}
stop_all() {
  echo; echo "[STOP] stopping services..."
  for p in "${PIDS[@]}"; do kill -TERM -- "-$p" 2>/dev/null; done
  for p in "${PIDS[@]}"; do wait "$p" 2>/dev/null; done
}
trap stop_all EXIT
trap 'exit 130' INT
trap 'exit 143' TERM

# ---- 2) Pipeline 1 API
step "Pipeline 1"
export PYTHONPATH="$ROOT/pipeline-1"
export SERVICE_AUTOSTART_STREAMS=false
start_service "P1 API" "$ROOT/pipeline-1" "$LOG_DIR/pipeline1-api.log" .venv/bin/python -m service.app
OK=0
for i in $(seq 1 90); do
  curl -sf --max-time 2 http://127.0.0.1:8000/health >/dev/null && { OK=1; break; }
  kill -0 "${PIDS[0]}" 2>/dev/null || { tail -n 40 "${LOGS[0]}" >&2; fail "P1 API exited early"; }
  sleep 1
done
[ "$OK" = 1 ] || fail "P1 API not healthy"

start_service "P1 supervisor" "$ROOT/pipeline-1" "$LOG_DIR/pipeline1-supervisor.log" bash run.sh

# ---- 3) Pipeline 2 worker
step "Pipeline 2 worker"
start_service "P2 worker" "$ROOT/pipeline-2" "$LOG_DIR/pipeline2-worker.log" bash run.sh --worker

# ---- 4) Next.js
step "Next.js"
if [ ! -d "$ROOT/next.js/node_modules" ]; then
  ( cd "$ROOT/next.js" && npm install ) || fail "npm install failed"
fi
( cd "$ROOT/next.js" && npm run db:migrate ) || fail "db:migrate failed"
NEED_BUILD=0
if [ ! -f "$ROOT/next.js/.next/BUILD_ID" ]; then
  NEED_BUILD=1
elif [ -n "$(find "$ROOT/next.js/src" "$ROOT/next.js/sql" "$ROOT/next.js/package.json" -newer "$ROOT/next.js/.next/BUILD_ID" -type f 2>/dev/null | head -1)" ]; then
  NEED_BUILD=1
fi
if [ "$NEED_BUILD" = 1 ]; then
  step "Source changed - rebuilding Next.js (1-2 min)"
  ( cd "$ROOT/next.js" && npm run build ) || fail "next build failed"
fi
start_service "Next.js" "$ROOT/next.js" "$LOG_DIR/nextjs.log" npm start

echo
echo "[OK] Running. Dashboard: http://localhost:3000   (Supabase Studio: http://localhost:8100)"
echo "     Add RTSP camera URLs from the Next.js settings page. Ctrl+C stops the services."
while true; do
  for i in "${!PIDS[@]}"; do
    if ! kill -0 "${PIDS[$i]}" 2>/dev/null; then
      echo "[ERROR] ${NAMES[$i]} stopped. Last log lines:" >&2
      tail -n 40 "${LOGS[$i]}" >&2
      exit 1
    fi
  done
  sleep 3
done
