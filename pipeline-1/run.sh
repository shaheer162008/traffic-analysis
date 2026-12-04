#!/usr/bin/env bash
set -euo pipefail
cd "$(dirname "$0")"

INSTALL_ONLY=0
if [ "${1:-}" = "--install-only" ]; then
  INSTALL_ONLY=1
  shift
fi

if [ "${CPK_SKIP_SETUP:-0}" = "1" ] && [ ! -x .venv/bin/python ]; then
  echo "[ERROR] Pipeline 1 is not installed. Run install.sh from the project root first." >&2
  exit 1
fi

if [ ! -x .venv/bin/python ]; then
  if [ -x /usr/bin/python3.14 ]; then
    PYTHON=/usr/bin/python3.14
  elif [ -x /usr/bin/python3.12 ]; then
    PYTHON=/usr/bin/python3.12
  elif command -v python3.14 >/dev/null 2>&1; then
    PYTHON="$(command -v python3.14)"
  elif command -v python3.12 >/dev/null 2>&1; then
    PYTHON="$(command -v python3.12)"
  else
    echo "[ERROR] Python 3.12 or 3.14 is required. Install one and rerun this script." >&2
    exit 1
  fi
  "$PYTHON" -m venv .venv
fi

PYTHON=.venv/bin/python
if [ "${CPK_SKIP_SETUP:-0}" != "1" ]; then
  "$PYTHON" -m pip install --disable-pip-version-check -r requirements.txt
fi

HAS_NVIDIA=0
if command -v nvidia-smi >/dev/null 2>&1 && nvidia-smi -L >/dev/null 2>&1; then
  HAS_NVIDIA=1
elif "$PYTHON" -c "import torch; raise SystemExit(0 if torch.cuda.is_available() else 1)" >/dev/null 2>&1; then
  HAS_NVIDIA=1
fi

if [ "$HAS_NVIDIA" -eq 1 ]; then
  echo "[GPU] NVIDIA CUDA device detected. Preparing GPU runtimes if needed..."
  if ! "$PYTHON" -c "import torch, onnxruntime as ort; raise SystemExit(0 if torch.version.cuda and 'CUDAExecutionProvider' in ort.get_available_providers() else 1)" >/dev/null 2>&1; then
    if [ "${CPK_SKIP_SETUP:-0}" = "1" ]; then
      echo "[ERROR] CUDA runtimes are missing. Run install.sh from the project root." >&2
      exit 1
    fi
    "$PYTHON" -m pip uninstall -y onnxruntime onnxruntime-gpu
    "$PYTHON" -m pip install --upgrade --force-reinstall torch torchvision --index-url https://download.pytorch.org/whl/cu128
    "$PYTHON" -m pip install 'onnxruntime-gpu[cuda,cudnn]'
  fi
  if ! "$PYTHON" tools/check_gpu.py; then
    echo "[ERROR] NVIDIA hardware was detected, but CUDA verification failed. Fix the driver/runtime before starting." >&2
    exit 1
  fi
else
  echo "[CPU] No usable NVIDIA CUDA device detected; using CPU mode."
  if [ "${CPK_SKIP_SETUP:-0}" = "1" ]; then
    if ! "$PYTHON" -c "import torch, onnxruntime"; then
      echo "[ERROR] CPU runtimes are missing. Run install.sh from the project root." >&2
      exit 1
    fi
  else
    if ! "$PYTHON" -c "import torch; raise SystemExit(0 if torch.version.cuda is None else 1)" >/dev/null 2>&1; then
      "$PYTHON" -m pip install --upgrade --force-reinstall torch torchvision --index-url https://download.pytorch.org/whl/cpu
    fi
    if ! "$PYTHON" -c "import onnxruntime" >/dev/null 2>&1; then
      "$PYTHON" -m pip install onnxruntime
    fi
  fi
fi

if [ "$INSTALL_ONLY" -eq 1 ]; then
  exit 0
fi

if [ ! -f .env ]; then
  echo "[INFO] .env is absent; configure DATABASE_URL and SERVICE_TOKEN in the process environment."
fi
"$PYTHON" main.py --check
exec "$PYTHON" main.py "$@"
