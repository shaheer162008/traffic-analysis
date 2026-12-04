"""Database access and background persistence helpers."""

from __future__ import annotations

import json
import os
import threading
import time
from pathlib import Path
from typing import Iterable, Mapping, Optional

try:
    from dotenv import load_dotenv
    load_dotenv(Path(__file__).resolve().parent / ".env", override=False)
except ImportError:
    pass


def mask_database_url(database_url: Optional[str]) -> str:
    if not database_url:
        return "<unset>"
    try:
        from urllib.parse import urlsplit, urlunsplit
        parsed = urlsplit(database_url)
        host = parsed.hostname or "<host>"
        port = f":{parsed.port}" if parsed.port else ""
        path = parsed.path or ""
        return urlunsplit((parsed.scheme, f"{host}{port}", path, "", ""))
    except Exception:
        return "<masked>"


class Database:
    def __init__(self, database_url: Optional[str] = None):
        self.database_url = database_url or os.environ.get("DATABASE_URL")
        self.unpooled_database_url = os.environ.get("DATABASE_URL_UNPOOLED")
        self._connection = None
        self._lock = threading.Lock()

    def connect(self):
        if not self.database_url:
            raise RuntimeError("DATABASE_URL is not set")
        try:
            import psycopg
        except ImportError as exc:
            raise RuntimeError("psycopg is required; install psycopg[binary]") from exc
        return psycopg.connect(self.database_url, connect_timeout=10)

    def apply_schema(self, schema_path: Optional[Path] = None) -> None:
        path = schema_path or Path(__file__).resolve().parent / "sql" / "schema.sql"
        sql = path.read_text(encoding="utf-8")
        with self.connect() as conn:
            with conn.cursor() as cur:
                cur.execute(sql)

    def ensure_partitions(self) -> int:
        with self.connect() as conn:
            with conn.cursor() as cur:
                cur.execute("SELECT ensure_event_partitions(2, 1)")
                return int(cur.fetchone()[0] or 0)

    def read_settings(self) -> dict:
        defaults = {
            "storage": "local",
            "snapshot_dir": None,
            "ws_port": 8765,
            "snapshot_retention_days": None,
            "min_free_disk_gb": 5,
        }
        if not self.database_url:
            return defaults
        try:
            with self.connect() as conn:
                with conn.cursor() as cur:
                    cur.execute("SELECT key, value FROM settings")
                    for key, value in cur.fetchall():
                        defaults[key] = value
        except Exception:
            pass
        return defaults

    def read_cameras(
        self,
        pipeline_id: int = 1,
        instance_id: int = 1,
        max_streams: int = 50,
    ) -> list[dict]:
        if pipeline_id < 1 or instance_id < 1 or max_streams < 1:
            raise ValueError("pipeline_id, instance_id, and max_streams must be positive")
        with self.connect() as conn:
            with conn.cursor() as cur:
                cur.execute(
                    """
                    SELECT camera_id, name, location, node_id, pipeline_id, instance_id,
                           source_type, rtsp_url, file_name, loop_file, plate_format,
                           target_fps, save_annotated_video, enabled, is_active
                    FROM cameras
                    WHERE enabled = TRUE AND is_active = TRUE
                      AND pipeline_id = %s AND instance_id = %s
                      AND source_type = 'rtsp'
                    ORDER BY camera_id
                    LIMIT %s
                    """,
                    (pipeline_id, instance_id, max_streams + 1),
                )
                columns = [d.name for d in cur.description]
                return [dict(zip(columns, row)) for row in cur.fetchall()]

    def listen_for_camera_changes(self, changed_event: threading.Event, stop_event: threading.Event) -> None:
        """Listen for committed camera changes using a direct PostgreSQL connection."""
        if not self.unpooled_database_url:
            return
        try:
            import psycopg
        except ImportError:
            return

        while not stop_event.is_set():
            try:
                with psycopg.connect(
                    self.unpooled_database_url,
                    connect_timeout=10,
                    autocommit=True,
                ) as conn:
                    conn.execute("LISTEN cameras_changed")
                    changed_event.set()
                    while not stop_event.is_set():
                        notifications = conn.notifies(timeout=1.0, stop_after=1)
                        if next(notifications, None) is not None:
                            changed_event.set()
            except Exception as exc:
                print(
                    "[SUPERVISOR] Camera LISTEN unavailable "
                    f"({type(exc).__name__}); periodic polling remains active"
                )
                stop_event.wait(15.0)

    def upsert_status(self, camera_id: str, status: Mapping) -> None:
        with self.connect() as conn:
            with conn.cursor() as cur:
                cur.execute(
                    """
                    INSERT INTO camera_status
                        (camera_id, state, fps, frames, events, dropped_frames, restarts, last_frame_at, last_error, updated_at)
                    VALUES (%s,%s,%s,%s,%s,%s,%s,%s,%s,now())
                    ON CONFLICT (camera_id) DO UPDATE SET
                        state=EXCLUDED.state, fps=EXCLUDED.fps, frames=EXCLUDED.frames,
                        events=EXCLUDED.events, dropped_frames=EXCLUDED.dropped_frames,
                        restarts=EXCLUDED.restarts, last_frame_at=EXCLUDED.last_frame_at,
                        last_error=EXCLUDED.last_error, updated_at=now()
                    """,
                    (
                        camera_id, status.get("state", "stopped"), status.get("fps"),
                        status.get("frames", 0), status.get("events", 0),
                        status.get("dropped_frames", 0), status.get("restarts", 0),
                        status.get("last_frame_at"), status.get("last_error"),
                    ),
                )

    def start_run(self, run_id: str, camera_id: str, source: str) -> None:
        with self.connect() as conn:
            with conn.cursor() as cur:
                cur.execute(
                    "INSERT INTO runs (run_id,camera_id,source,status) VALUES (%s,%s,%s,'running') "
                    "ON CONFLICT (run_id) DO UPDATE SET status='running'",
                    (run_id, camera_id, mask_database_url(source)),
                )

    def finish_run(self, run_id: str, status: str, frames: int = 0, fps: float = 0,
                   tracks_seen: int = 0, events_emitted: int = 0) -> None:
        with self.connect() as conn:
            with conn.cursor() as cur:
                cur.execute(
                    """
                    UPDATE runs SET finished_at=now(), status=%s, frames=%s, fps=%s,
                        tracks_seen=%s, events_emitted=%s WHERE run_id=%s
                    """,
                    (status, frames, fps, tracks_seen, events_emitted, run_id),
                )

    def insert_events(self, events: Iterable[Mapping]) -> int:
        rows = list(events)
        if not rows:
            return 0
        sql = """
            INSERT INTO events (
                event_id,camera_id,event_time,event_date,vehicle_type,number_plate,
                number_plate_confidence,plate_detection_confidence,snapshot_vehicle,
                snapshot_number_plate,storage,s3_bucket,vehicle_key,plate_key,run_id
            ) VALUES (
                %(event_id)s,%(camera_id)s,%(event_time)s,%(event_date)s,%(vehicle_type)s,
                %(number_plate)s,%(number_plate_confidence)s,%(plate_detection_confidence)s,
                %(snapshot_vehicle)s,%(snapshot_number_plate)s,%(storage)s,%(s3_bucket)s,
                %(vehicle_key)s,%(plate_key)s,%(run_id)s
            ) ON CONFLICT (event_time,event_id) DO NOTHING
        """
        with self.connect() as conn:
            with conn.cursor() as cur:
                cur.executemany(sql, rows)
                return cur.rowcount


def replay_outbox(db: Database, outbox: Path) -> int:
    if not outbox.exists():
        return 0
    replayed = 0
    remaining = []
    for line in outbox.read_text(encoding="utf-8").splitlines():
        if not line.strip():
            continue
        try:
            entry = json.loads(line)
            event = entry.get("event", entry)
            if db.insert_events([event]) > 0:
                replayed += 1
            else:
                remaining.append(line)
        except Exception:
            remaining.append(line)
    outbox.write_text("\n".join(remaining) + ("\n" if remaining else ""), encoding="utf-8")
    return replayed
