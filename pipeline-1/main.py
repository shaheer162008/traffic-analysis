"""DB-driven supervisor entry point with local test compatibility."""

from __future__ import annotations

import argparse
import os
import re
import signal
import subprocess
import sys
import threading
import time
from pathlib import Path
from typing import Dict, Iterable, Optional
from urllib.parse import quote, urlencode

from db import Database, mask_database_url
from config import MODELS_DIR, OUTPUT_ROOT


ROOT = Path(__file__).resolve().parent
HARD_MAX_STREAMS_PER_INSTANCE = 50


def _camera_signature(camera: dict) -> tuple:
    return tuple(
        camera.get(key)
        for key in (
            "source_type",
            "rtsp_url",
            "file_name",
            "loop_file",
            "plate_format",
            "target_fps",
            "save_annotated_video",
        )
    )


def _stop_worker(process: subprocess.Popen, timeout: float = 2.0) -> None:
    if process.poll() is not None:
        return
    process.terminate()
    try:
        process.wait(timeout=timeout)
    except subprocess.TimeoutExpired:
        process.kill()
        process.wait(timeout=2)


def _stop_worker_background(process: subprocess.Popen, timeout: float = 2.0) -> None:
    """Terminate synchronously (preserving mock/unit-test contracts), then wait/kill off-thread."""
    if process.poll() is not None:
        return
    process.terminate()
    if process.poll() is not None:
        return

    def _finish() -> None:
        try:
            process.wait(timeout=timeout)
        except subprocess.TimeoutExpired:
            process.kill()
            try:
                process.wait(timeout=2)
            except Exception:
                pass
        except Exception:
            pass

    threading.Thread(target=_finish, daemon=True).start()


def reconcile_cameras(
    desired: Iterable[dict],
    active: Dict[str, subprocess.Popen],
    active_signatures: Optional[Dict[str, tuple]] = None,
    on_stopped: Optional[callable] = None,
) -> None:
    desired_by_id = {camera["camera_id"]: camera for camera in desired}
    for camera_id in list(active):
        changed = (
            active_signatures is not None
            and camera_id in desired_by_id
            and active_signatures.get(camera_id) != _camera_signature(desired_by_id[camera_id])
        )
        if camera_id not in desired_by_id or changed:
            _stop_worker_background(active[camera_id])
            del active[camera_id]
            if active_signatures is not None:
                active_signatures.pop(camera_id, None)
            if on_stopped and camera_id not in desired_by_id:
                on_stopped(camera_id)
        elif active[camera_id].poll() is not None:
            del active[camera_id]
            if active_signatures is not None:
                active_signatures.pop(camera_id, None)


def check_system() -> int:
    failures = []
    db = Database()
    if db.database_url:
        try:
            db.apply_schema()
            db.ensure_partitions()
            print(f"[CHECK] OK database={mask_database_url(db.database_url)}")
        except Exception:
            failures.append("database connection/schema check failed")
            print(f"[CHECK] FAIL database={mask_database_url(db.database_url)}")
    else:
        failures.append("DATABASE_URL")
        print("[CHECK] FAIL database DATABASE_URL is not set")

    if not os.environ.get("SERVICE_TOKEN"):
        failures.append("SERVICE_TOKEN")
        print("[CHECK] FAIL WebSocket SERVICE_TOKEN is not set")
    if not os.environ.get("SERVICE_WS_URL", "ws://127.0.0.1:8000").startswith(("ws://", "wss://")):
        failures.append("SERVICE_WS_URL")
        print("[CHECK] FAIL SERVICE_WS_URL must use ws:// or wss://")

    models = MODELS_DIR
    for name in ("yolo11m.pt", "yolo11n.pt"):
        if (models / name).exists():
            print(f"[CHECK] OK model {name}")
        else:
            print(f"[CHECK] INFO model {name} will download when first required")
    try:
        import cv2
        print("[CHECK] OK OpenCV")
    except Exception as exc:
        failures.append(f"opencv: {exc}")
        print("[CHECK] FAIL OpenCV")
    disk = __import__("shutil").disk_usage(ROOT)
    print(f"[CHECK] OK disk_free_gb={disk.free / (1024**3):.2f}")
    return 1 if failures else 0


def local_run(args: argparse.Namespace) -> int:
    import run
    sys.argv = [str(ROOT / "run.py")]
    if args.source:
        sys.argv += ["--source", args.source]
    if args.loop_file:
        sys.argv.append("--loop-file")
    if args.plate_format:
        sys.argv += ["--plate-format", args.plate_format]
    if args.no_preview:
        sys.argv.append("--no-preview")
    if args.max_minutes:
        sys.argv += ["--max-minutes", str(args.max_minutes)]
    run.main()
    return 0


def supervise(
    db: Database,
    pipeline_id: int = 1,
    instance_id: int = 1,
    max_streams: int = 50,
    poll_seconds: float = 2.0,
    relay_base_url: Optional[str] = None,
    service_token: Optional[str] = None,
) -> int:
    if min(pipeline_id, instance_id, max_streams) < 1 or max_streams > HARD_MAX_STREAMS_PER_INSTANCE:
        raise ValueError(f"pipeline_id and instance_id must be positive; max_streams must be 1-{HARD_MAX_STREAMS_PER_INSTANCE}")
    if poll_seconds <= 0:
        raise ValueError("poll_seconds must be positive")
    relay_base_url = (relay_base_url or os.environ.get("SERVICE_WS_URL", "ws://127.0.0.1:8000")).rstrip("/")
    service_token = service_token or os.environ.get("SERVICE_TOKEN")
    if not relay_base_url.startswith(("ws://", "wss://")):
        raise ValueError("SERVICE_WS_URL must use ws:// or wss://")
    if not service_token:
        raise RuntimeError("SERVICE_TOKEN is required for production WebSocket delivery")

    active: Dict[str, subprocess.Popen] = {}
    active_signatures: Dict[str, tuple] = {}
    stop = threading.Event()
    changed = threading.Event()
    schema_ready = False

    def handle_stop(signum, frame):
        stop.set()
        for process in active.values():
            _stop_worker(process)

    signal.signal(signal.SIGINT, handle_stop)
    signal.signal(signal.SIGTERM, handle_stop)

    listener = threading.Thread(
        target=db.listen_for_camera_changes,
        args=(changed, stop),
        daemon=True,
    )
    listener.start()

    while not stop.is_set():
        try:
            if not schema_ready:
                db.apply_schema()
                db.ensure_partitions()
                schema_ready = True
            cameras = db.read_cameras(
                pipeline_id=pipeline_id,
                instance_id=instance_id,
                max_streams=max_streams,
            )
        except Exception as exc:
            print(
                f"[SUPERVISOR] DB unavailable: {type(exc).__name__}; "
                "keeping current workers and retrying"
            )
            changed.wait(poll_seconds)
            changed.clear()
            continue

        if len(cameras) > max_streams:
            print(
                f"[SUPERVISOR] Instance {pipeline_id}/{instance_id} has more than "
                f"{max_streams} enabled RTSP cameras; starting only the first {max_streams}"
            )
            cameras = cameras[:max_streams]

        valid_cameras = []
        for camera in cameras:
            camera_id = str(camera.get("camera_id", ""))
            if not re.fullmatch(r"[A-Za-z0-9._-]{1,64}", camera_id) or camera_id in {".", ".."}:
                print("[SUPERVISOR] Skipping camera with invalid camera_id")
                continue
            source_url = camera.get("rtsp_url")
            if not isinstance(source_url, str) or not source_url.startswith(("rtsp://", "rtsps://")):
                print(f"[SUPERVISOR] Skipping {camera_id}: a valid RTSP URL is required")
                continue
            valid_cameras.append(camera)

        def mark_camera_stopped(stopped_camera_id: str) -> None:
            try:
                db.upsert_status(stopped_camera_id, {"state": "stopped", "fps": 0.0, "last_error": None})
            except Exception:
                pass

        reconcile_cameras(valid_cameras, active, active_signatures, on_stopped=mark_camera_stopped)
        for camera in valid_cameras:
            camera_id = camera["camera_id"]
            if camera_id in active:
                continue
            output_dir = OUTPUT_ROOT
            cmd = [sys.executable, str(ROOT / "run.py")]
            cmd += ["--camera-id", camera_id, "--plate-format", camera.get("plate_format") or "GENERAL"]
            cmd += [
                "--no-preview",
                "--no-ws",
                "--require-database",
                "--keep-output",
                "--output-dir",
                str(output_dir),
                "--preview-fps",
                "20",
                "--preview-width",
                "720",
                "--preview-quality",
                "60",
                "--require-relay",
            ]
            if not os.environ.get("AWS_ENDPOINT_URL_S3"):
                cmd.append("--no-s3")
            worker_env = os.environ.copy()
            worker_env["PIPELINE_SOURCE"] = camera["rtsp_url"]
            worker_env["PIPELINE_RELAY_URL"] = (
                f"{relay_base_url}/internal/ingest/{quote(camera_id, safe='')}?"
                f"{urlencode({'token': service_token})}"
            )
            worker_env["PIPELINE_STREAM_ID"] = camera_id
            if not camera.get("save_annotated_video", False):
                cmd.append("--no-save-video")
            else:
                video_name = f"annotated_{camera_id}_{int(time.time())}.mp4"
                cmd += ["--output-video", str(output_dir / video_name)]
            active[camera_id] = subprocess.Popen(cmd, cwd=ROOT, env=worker_env)
            active_signatures[camera_id] = _camera_signature(camera)
            print(f"[SUPERVISOR] started {camera_id}")
        changed.wait(poll_seconds)
        changed.clear()
    for process in active.values():
        _stop_worker(process)
    return 0


def parse_args():
    parser = argparse.ArgumentParser(description="Vehicle detection pipeline supervisor")
    parser.add_argument("--check", action="store_true")
    parser.add_argument("--source")
    parser.add_argument("--loop-file", action="store_true")
    parser.add_argument("--plate-format", choices=["GENERAL"], default="GENERAL")
    parser.add_argument("--no-preview", action="store_true")
    parser.add_argument("--max-minutes", type=float, default=0)
    parser.add_argument("--cpu", action="store_true")
    parser.add_argument("--pipeline-id", type=int, default=int(os.environ.get("PIPELINE_ID", "1")))
    parser.add_argument("--instance-id", type=int, default=int(os.environ.get("INSTANCE_ID", "1")))
    parser.add_argument("--max-streams", type=int, default=int(os.environ.get("MAX_STREAMS_PER_INSTANCE", "50")))
    parser.add_argument("--poll-seconds", type=float, default=2.0)
    return parser.parse_args()


def main() -> int:
    args = parse_args()
    if args.check:
        return check_system()
    if args.source:
        return local_run(args)
    return supervise(
        Database(),
        pipeline_id=args.pipeline_id,
        instance_id=args.instance_id,
        max_streams=args.max_streams,
        poll_seconds=args.poll_seconds,
    )


if __name__ == "__main__":
    raise SystemExit(main())
