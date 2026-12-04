#!/usr/bin/env bash
set -euo pipefail
cd "$(dirname "$0")"

INSTALL_ONLY=0
if [ "${1:-}" = "--install-only" ]; then
  INSTALL_ONLY=1
  shift
fi

if [ "${CPK_SKIP_SETUP:-0}" = "1" ] && [ ! -x .venv/bin/python ]; then
  echo "[ERROR] Pipeline 2 is not installed. Run install.sh from the project root first." >&2
  exit 1
fi

if [ ! -x .venv/bin/python ]; then
  PYTHON=""
  for version in 3.12 3.11 3.13 3.10; do
    if command -v "python${version}" >/dev/null 2>&1; then
      PYTHON="$(command -v "python${version}")"
      break
    fi
  done
  if [ -z "$PYTHON" ]; then
    echo "[ERROR] Python 3.10 or newer is required." >&2
    exit 1
  fi
  "$PYTHON" -m venv .venv
fi

PYTHON=.venv/bin/python
if [ "${CPK_SKIP_SETUP:-0}" = "1" ]; then
  "$PYTHON" -c "import torch, torchvision, timm, PIL, ultralytics, psycopg"
elif [ "$INSTALL_ONLY" -eq 1 ]; then
  "$PYTHON" -m pip install --disable-pip-version-check -r requirements.txt --prefer-binary
else
  if ! "$PYTHON" -c "import torch, torchvision, timm, PIL, ultralytics, psycopg" >/dev/null 2>&1; then
    "$PYTHON" -m pip install --disable-pip-version-check -r requirements.txt --prefer-binary
  fi
fi

HAS_NVIDIA=0
if command -v nvidia-smi >/dev/null 2>&1 && nvidia-smi -L >/dev/null 2>&1; then
  HAS_NVIDIA=1
fi

if [ "$HAS_NVIDIA" -eq 1 ] && ! "$PYTHON" -c "import torch; raise SystemExit(0 if torch.cuda.is_available() else 1)" >/dev/null 2>&1; then
  if [ "${CPK_SKIP_SETUP:-0}" != "1" ]; then
    "$PYTHON" -m pip install --upgrade "torch==2.15.0" "torchvision==0.29.2" --index-url https://download.pytorch.org/whl/cu128
  fi
fi

"$PYTHON" -c "import torch, torchvision, timm, PIL, ultralytics, psycopg"
if [ "$INSTALL_ONLY" -eq 1 ]; then
  exit 0
fi

if [ "$#" -eq 0 ]; then
  echo "Usage: run.sh --camera-id PAKISTAN-TEST-01 --image test_images/vehicle.jpg" >&2
  echo "       run.sh --camera-id PAKISTAN-TEST-01 --all" >&2
  echo "       run.sh --worker" >&2
  exit 2
fi

if [ "$1" = "--worker" ]; then
  if [ -z "${DATABASE_URL:-}" ]; then
    echo "[ERROR] Set DATABASE_URL before starting the Pipeline 2 worker." >&2
    exit 2
  fi
  exec "$PYTHON" worker.py
fi

exec "$PYTHON" main.py "$@"
