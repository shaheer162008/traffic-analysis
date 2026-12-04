"""
Stream Manager for FastALPR Control Service.
Manages stream configurations, worker subprocesses, and RTSP publishers.
"""

import json
import os
import re
import signal
import socket
import subprocess
import sys
import threading
import time
import uuid
from dataclasses import dataclass, field, asdict
from datetime import datetime
from pathlib import Path
from typing import Dict, List, Optional, Any
from urllib.parse import urlparse

from .relay import RelaySink
from .rtsp_publisher import RTSPPublisher


@dataclass
class StreamConfig:
    """Configuration for a single stream."""
    id: str
    name: str
    source: Dict[str, Any]  # {"type": "file"|"rtsp", "file"?: "relative/path.mp4", "url"?: "rtsp://..."}
    loop: bool = False
    camera_id: str = "CAM-00001"
    plate_format: str = "GENERAL"
    vehicle_weights: str = "yolo11n.pt"
    publish_rtsp: bool = False
    autostart: bool = False
    created_at: str = field(default_factory=lambda: datetime.now().isoformat())

    def to_dict(self) -> Dict[str, Any]:
        return asdict(self)

    @classmethod
    def from_dict(cls, data: Dict[str, Any]) -> "StreamConfig":
        return cls(**data)


@dataclass
class StreamStatus:
    """Runtime status of a stream."""
    state: str = "stopped"  # "stopped", "starting", "running", "reconnecting", "error"
    fps: float = 0.0
    frames: int = 0
    events: int = 0
    last_event: Optional[Dict[str, Any]] = None
    uptime_s: float = 0.0
    restarts: int = 0
    last_error: Optional[str] = None
    rtsp_url: Optional[str] = None
    started_at: Optional[str] = None
    worker_pid: Optional[int] = None
    last_frame_monotonic: Optional[float] = field(default=None, repr=False)
    reconnect_attempts: int = field(default=0, repr=False)


class StreamManager:
    """Manages stream lifecycle, worker processes, and RTSP publishers."""

    def __init__(
        self,
        streams_file: Path,
        video_dir: Path,
        rtsp_base: str,
        service_token: str,
        service_host: str = "127.0.0.1",
        service_port: int = 8000,
        max_active_streams: int = 0,
    ):
        if max_active_streams < 0:
            raise ValueError("max_active_streams must be non-negative")

        self.streams_file = streams_file
        self.video_dir = video_dir.resolve()
        self.rtsp_base = rtsp_base.rstrip("/")
        self.service_token = service_token
        self.service_host = service_host
        self.service_port = service_port
        self.max_active_streams = max_active_streams

        self._streams: Dict[str, StreamConfig] = {}
        self._status: Dict[str, StreamStatus] = {}
        self._workers: Dict[str, subprocess.Popen] = {}
        self._publishers: Dict[str, RTSPPublisher] = {}
        self._lock = threading.RLock()

        self._load_streams()

    def _load_streams(self) -> None:
        """Load stream configurations from JSON file."""
        if self.streams_file.exists():
            try:
                with open(self.streams_file, "r", encoding="utf-8") as f:
                    data = json.load(f)
                normalized = False
                for stream_data in data:
                    config = StreamConfig.from_dict(stream_data)
                    if config.plate_format != "GENERAL":
                        config.plate_format = "GENERAL"
                        normalized = True
                    self._streams[config.id] = config
                    self._status[config.id] = StreamStatus()
                if normalized:
                    self._save_streams()
            except Exception as e:
                print(f"[MANAGER] Failed to load streams: {e}")

        return

    def _create_default_live_stream(self, video_path: Path) -> None:
        """Create a default live stream configuration for the live video."""
        stream_id = "live-cam-001"
        config = StreamConfig(
            id=stream_id,
            name="Live Camera Stream",
            source={"type": "file", "file": video_path.name},
            loop=True,
            camera_id="CAM-00001",
            plate_format="GENERAL",
            vehicle_weights="yolo11m.pt",
            publish_rtsp=True,
            autostart=True,
        )
        self._streams[stream_id] = config
        self._status[stream_id] = StreamStatus()
        self._save_streams()
        print(f"[MANAGER] Auto-created default live stream: {stream_id}")

    def _save_streams(self) -> None:
        """Atomically save stream configurations to JSON file."""
        self.streams_file.parent.mkdir(parents=True, exist_ok=True)
        tmp_file = self.streams_file.with_suffix(".tmp")
        try:
            with open(tmp_file, "w", encoding="utf-8") as f:
                json.dump([s.to_dict() for s in self._streams.values()], f, indent=2)
            os.replace(tmp_file, self.streams_file)
        except Exception as e:
            print(f"[MANAGER] Failed to save streams: {e}")
            tmp_file.unlink(missing_ok=True)

    def _generate_stream_id(self, name: str) -> str:
        """Generate a slug-style stream ID."""
        base = "".join(c.lower() if c.isalnum() else "-" for c in name).strip("-")
        base = base[:36]  # Leave room for suffix
        candidate = base
        suffix = 1
        while candidate in self._streams:
            candidate = f"{base}-{suffix}"
            suffix += 1
        return candidate

    def _validate_file_source(self, file_path: str) -> Path:
        """Validate and resolve file source path within VIDEO_DIR only.
        Allowed extensions: .mp4, .mkv, .avi"""
        path = Path(file_path)
        if path.is_absolute():
            raise ValueError("File source must be relative path")

        # Check extension
        allowed_ext = {".mp4", ".mkv", ".avi"}
        if path.suffix.lower() not in allowed_ext:
            raise ValueError(f"File extension '{path.suffix}' not allowed. Allowed: {allowed_ext}")

        # Must be within VIDEO_DIR
        resolved = (self.video_dir / path).resolve()
        try:
            resolved.relative_to(self.video_dir)
        except ValueError:
            raise ValueError(f"File must be within VIDEO_DIR: {self.video_dir}")

        if not resolved.exists():
            raise ValueError(f"File not found: {resolved}")

        return resolved

    def _build_worker_args(self, config: StreamConfig, stream_id: str) -> List[str]:
        """Build command line arguments for worker subprocess."""
        # Determine video source
        source = config.source
        if source["type"] == "file":
            video_path = self._validate_file_source(source["file"])
            video_source = str(video_path)
        elif source["type"] == "rtsp":
            video_source = source["url"]
        else:
            raise ValueError(f"Unknown source type: {source['type']}")

        # If publishing RTSP, worker consumes the RTSP URL
        if config.publish_rtsp:
            rtsp_url = f"{self.rtsp_base}/{stream_id}"
            video_source = rtsp_url

        # Build relay URL
        relay_url = f"ws://{self.service_host}:{self.service_port}/internal/ingest/{stream_id}?token={self.service_token}"

        args = [
            sys.executable, "run.py",
            "--source", video_source,
            "--camera-id", config.camera_id,
            "--plate-format", config.plate_format,
            "--relay-url", relay_url,
            "--stream-id", stream_id,
            "--perf-profile", "auto",
            "--no-preview",
            "--no-save-video",
            "--preview-fps", "5",
            "--preview-width", "640",
            "--preview-quality", "55",
            "--require-relay",
        ]

        if config.vehicle_weights != "yolo11m.pt":
            args.extend(["--vehicle-weights", config.vehicle_weights])

        if config.loop:
            args.append("--loop-file")

        return args

    def create_stream(self, name: str, source: Dict[str, Any], loop: bool, camera_id: str,
                      plate_format: str, vehicle_weights: str = "yolo11n.pt",
                      publish_rtsp: bool = False, autostart: bool = False) -> str:
        """Create a new stream configuration."""
        if plate_format != "GENERAL":
            raise ValueError("Only GENERAL plate format is supported")
        with self._lock:
            stream_id = self._generate_stream_id(name)
            config = StreamConfig(
                id=stream_id,
                name=name,
                source=source,
                loop=loop,
                camera_id=camera_id,
                plate_format=plate_format,
                vehicle_weights=vehicle_weights,
                publish_rtsp=publish_rtsp,
                autostart=autostart,
            )
            self._streams[stream_id] = config
            self._status[stream_id] = StreamStatus()
            self._save_streams()
            return stream_id

    def get_stream(self, stream_id: str) -> Optional[StreamConfig]:
        with self._lock:
            return self._streams.get(stream_id)

    def list_streams(self) -> List[Dict[str, Any]]:
        with self._lock:
            result = []
            for stream_id, config in self._streams.items():
                status = self._status.get(stream_id, StreamStatus())
                result.append({
                    "id": stream_id,
                    "name": config.name,
                    "source": config.source,
                    "loop": config.loop,
                    "camera_id": config.camera_id,
                    "plate_format": config.plate_format,
                    "vehicle_weights": config.vehicle_weights,
                    "publish_rtsp": config.publish_rtsp,
                    "autostart": config.autostart,
                    "status": self._get_status_dict(stream_id, status),
                })
            return result

    def update_stream(self, stream_id: str, loop: Optional[bool] = None,
                      name: Optional[str] = None, plate_format: Optional[str] = None) -> bool:
        if plate_format not in (None, "GENERAL"):
            raise ValueError("Only GENERAL plate format is supported")
        with self._lock:
            config = self._streams.get(stream_id)
            if not config:
                return False
            if loop is not None:
                config.loop = loop
            if name is not None:
                config.name = name
            if plate_format is not None:
                config.plate_format = plate_format
            self._save_streams()
            return True

    def delete_stream(self, stream_id: str) -> bool:
        with self._lock:
            if stream_id not in self._streams:
                return False
            # Stop if running
            self._stop_stream_locked(stream_id)
            del self._streams[stream_id]
            self._status.pop(stream_id, None)
            self._save_streams()
            return True

    def start_stream(self, stream_id: str) -> bool:
        with self._lock:
            return self._start_stream_locked(stream_id)

    def stop_stream(self, stream_id: str) -> bool:
        with self._lock:
            return self._stop_stream_locked(stream_id)

    def restart_stream(self, stream_id: str) -> bool:
        with self._lock:
            self._stop_stream_locked(stream_id)
            time.sleep(0.5)
            return self._start_stream_locked(stream_id)

    def _start_stream_locked(self, stream_id: str) -> bool:
        config = self._streams.get(stream_id)
        if not config:
            return False

        status = self._status.get(stream_id, StreamStatus())
        if status.state in ("starting", "running"):
            return True
        if stream_id in self._workers:
            self._stop_stream_locked(stream_id)
            status = self._status.get(stream_id, StreamStatus())

        if self.max_active_streams:
            active_workers = sum(
                worker.poll() is None for worker in self._workers.values()
            )
            if active_workers >= self.max_active_streams:
                status.state = "error"
                status.last_error = (
                    f"Maximum active stream limit of {self.max_active_streams} reached"
                )
                self._status[stream_id] = status
                return False

        status.state = "starting"
        status.last_error = None

        # Start RTSP publisher if needed
        if config.publish_rtsp:
            source = config.source
            if source["type"] != "file":
                status.state = "error"
                status.last_error = "publish_rtsp only supported for file sources"
                return False

            video_path = self._validate_file_source(source["file"])
            publisher = RTSPPublisher(
                input_file=video_path,
                rtsp_url=f"{self.rtsp_base}/{stream_id}",
                loop=config.loop,
            )
            if not publisher.start():
                status.state = "error"
                status.last_error = "Failed to start RTSP publisher (check ffmpeg/mediamtx)"
                return False
            self._publishers[stream_id] = publisher
            status.rtsp_url = f"{self.rtsp_base}/{stream_id}"

        # Start worker subprocess
        args = self._build_worker_args(config, stream_id)
        env = os.environ.copy()
        env["PYTHONPATH"] = str(Path(__file__).resolve().parent.parent)
        env["PYTHONUNBUFFERED"] = "1"

        try:
            worker = subprocess.Popen(
                args,
                cwd=str(Path(__file__).resolve().parent.parent),
                env=env,
                stdout=subprocess.PIPE,
                stderr=subprocess.STDOUT,
                text=True,
                bufsize=1,
            )
        except Exception as e:
            status.state = "error"
            status.last_error = f"Failed to start worker: {e}"
            if stream_id in self._publishers:
                self._publishers[stream_id].stop()
                del self._publishers[stream_id]
            return False

        self._workers[stream_id] = worker
        status.state = "starting"
        status.started_at = datetime.now().isoformat()
        status.worker_pid = worker.pid
        status.fps = 0.0
        status.last_frame_monotonic = None
        status.restarts += 1

        # Start log reader thread
        threading.Thread(target=self._read_worker_logs, args=(stream_id, worker), daemon=True).start()

        # Start status updater thread
        threading.Thread(target=self._update_status_loop, args=(stream_id,), daemon=True).start()

        return True

    def _stop_stream_locked(self, stream_id: str) -> bool:
        # Stop worker
        worker = self._workers.pop(stream_id, None)
        if worker:
            try:
                if os.name == "nt":
                    worker.terminate()
                else:
                    worker.send_signal(signal.SIGINT)
                worker.wait(timeout=2)
            except subprocess.TimeoutExpired:
                worker.kill()
                worker.wait(timeout=2)
            except Exception:
                pass

        # Stop publisher
        publisher = self._publishers.pop(stream_id, None)
        if publisher:
            publisher.stop()

        status = self._status.get(stream_id)
        if status:
            status.state = "stopped"
            status.worker_pid = None
            status.rtsp_url = None
            status.fps = 0.0
            status.last_frame_monotonic = None
        return True

    def _read_worker_logs(self, stream_id: str, worker: subprocess.Popen) -> None:
        """Read worker stdout/stderr and update status."""
        try:
            for line in worker.stdout:
                line = line.strip()
                if not line:
                    continue
                # Parse FPS/events from logs
                if "FPS:" in line and "Vehicles:" in line:
                    try:
                        parts = line.split("|")
                        for part in parts:
                            part = part.strip()
                            if part.startswith("FPS:"):
                                self._status[stream_id].fps = float(part.split(":")[1].strip())
                    except Exception:
                        pass
                elif "[EVENT RECORDED]" in line or "-> EVENT" in line:
                    self._status[stream_id].events += 1
                if any(marker in line for marker in ("[ERROR]", "[RELAY] Failed", "Traceback", "RuntimeError:", "ModuleNotFoundError:")):
                    safe_line = re.sub(r"(rtsps?://)[^/@\s]+@", r"\1***@", line, flags=re.IGNORECASE)
                    status = self._status.get(stream_id)
                    if status:
                        status.last_error = safe_line[:240]
        except Exception:
            pass

    def _update_status_loop(self, stream_id: str) -> None:
        """Track worker exits and restart streams that stop delivering frames."""
        while True:
            restart_info = None
            with self._lock:
                worker = self._workers.get(stream_id)
                status = self._status.get(stream_id)
                if worker is None or status is None:
                    return

                exit_code = worker.poll()
                if exit_code is not None:
                    self._workers.pop(stream_id, None)
                    status.state = "error"
                    status.worker_pid = None
                    status.fps = 0.0
                    if not status.last_error:
                        status.last_error = (
                            f"Worker exited with code {exit_code}"
                            if exit_code != 0
                            else "Worker stopped unexpectedly"
                        )
                    publisher = self._publishers.pop(stream_id, None)
                    if publisher:
                        publisher.stop()
                    return

                if status.started_at:
                    try:
                        started = datetime.fromisoformat(status.started_at)
                        status.uptime_s = (datetime.now() - started).total_seconds()
                    except ValueError:
                        pass

                now = time.monotonic()
                stalled_frames = (
                    status.last_frame_monotonic is not None
                    and now - status.last_frame_monotonic > 10
                )
                startup_timeout = 30 if status.frames > 0 else 120
                stalled_startup = (
                    status.state == "starting"
                    and status.started_at
                    and status.uptime_s > startup_timeout
                    and status.last_frame_monotonic is None
                )
                if stalled_frames or stalled_startup:
                    reason = (
                        "video stopped arriving"
                        if stalled_frames
                        else "initial video frames have not arrived"
                    )
                    if status.reconnect_attempts >= 5:
                        status.state = "error"
                        status.fps = 0.0
                        status.last_error = (
                            f"Could not restore the video stream after 5 reconnect attempts; {reason}"
                        )
                        return

                    status.reconnect_attempts += 1
                    retry_delay = min(2 ** (status.reconnect_attempts - 1), 16)
                    status.state = "reconnecting"
                    status.fps = 0.0
                    status.last_error = (
                        f"Reconnecting to stream (attempt {status.reconnect_attempts}/5); {reason}"
                    )
                    restart_info = (worker, retry_delay, status.last_error)

            if restart_info:
                worker, retry_delay, retry_message = restart_info
                time.sleep(retry_delay)
                with self._lock:
                    status = self._status.get(stream_id)
                    if self._workers.get(stream_id) is not worker or status is None:
                        return
                    if status.state != "reconnecting":
                        if status.state == "running":
                            continue
                        return

                restarted = self.restart_stream(stream_id)
                with self._lock:
                    status = self._status.get(stream_id)
                    if restarted and status and status.state == "starting":
                        status.last_error = retry_message
                return
            time.sleep(1)

    def mark_external_worker(self, stream_id: str, connected: bool) -> None:
        """
        Reflect the state of a pipeline worker started OUTSIDE this service (e.g. a manual
        `run.py --relay-url ...` run). Those workers attach over the ingest WebSocket and are
        never spawned as a subprocess, so without this the stream would stay "stopped" and the
        frontend would refuse to render frames.
        """
        with self._lock:
            if stream_id not in self._status:
                return
            status = self._status[stream_id]
            own_worker = self._workers.get(stream_id)
            if own_worker is not None:
                return  # Subprocess-managed stream: the supervisor loop owns its status.
            if connected:
                if status.state not in ("starting", "running"):
                    status.state = "starting"
                    status.started_at = datetime.now().isoformat()
                    status.last_error = None
                status.uptime_s = self._external_uptime(status)
            elif status.state in ("starting", "running"):
                status.state = "stopped"
                status.fps = 0.0
                status.uptime_s = 0.0
                status.last_frame_monotonic = None

    @staticmethod
    def _external_uptime(status: StreamStatus) -> float:
        if not status.started_at:
            return 0.0
        try:
            return (datetime.now() - datetime.fromisoformat(status.started_at)).total_seconds()
        except Exception:
            return 0.0

    def record_external_frame(self, stream_id: str) -> None:
        """Count a relayed frame and mark the stream running only after video arrives."""
        with self._lock:
            status = self._status.get(stream_id)
            if not status:
                return
            status.frames += 1
            now = time.monotonic()
            if status.last_frame_monotonic is not None:
                measured_fps = 1.0 / max(now - status.last_frame_monotonic, 0.001)
                status.fps = measured_fps if status.fps <= 0 else status.fps * 0.8 + measured_fps * 0.2
            status.last_frame_monotonic = now
            status.state = "running"
            status.last_error = None
            status.reconnect_attempts = 0

    def record_external_event(self, stream_id: str) -> None:
        """Count an event delivered by an externally started worker."""
        with self._lock:
            status = self._status.get(stream_id)
            if not status or self._workers.get(stream_id) is not None:
                return
            status.events += 1

    def get_status(self, stream_id: str) -> Optional[Dict[str, Any]]:
        with self._lock:
            status = self._status.get(stream_id)
            if not status:
                return None
            return self._get_status_dict(stream_id, status)

    def _get_status_dict(self, stream_id: str, status: StreamStatus) -> Dict[str, Any]:
        return {
            "state": status.state,
            "fps": status.fps,
            "frames": status.frames,
            "events": status.events,
            "last_event": status.last_event,
            "uptime_s": status.uptime_s,
            "restarts": status.restarts,
            "last_error": status.last_error,
            "rtsp_url": status.rtsp_url,
        }

    def get_videos(self) -> List[str]:
        """List video files in VIDEO_DIR."""
        videos = []
        if self.video_dir.exists():
            for ext in (".mp4", ".mkv", ".avi", ".mov"):
                videos.extend(sorted(f.name for f in self.video_dir.glob(f"*{ext}")))
        return videos

    def shutdown(self) -> None:
        """Stop all streams gracefully."""
        with self._lock:
            for stream_id in list(self._streams.keys()):
                self._stop_stream_locked(stream_id)