import json
from types import SimpleNamespace

import pytest

import config
from config import OUTPUT_ROOT, PipelineConfig, load_camera_from_json, validate_camera_id
from db import Database
from main import _camera_signature, reconcile_cameras, supervise
from sinks.event_bus import EventBus


def test_camera_id_validation_preserves_shared_output_root():
    assert validate_camera_id("PAKISTAN-TEST-01") == "PAKISTAN-TEST-01"


def test_default_config_uses_flat_shared_snapshot_root_and_camera_specific_logs(tmp_path, monkeypatch):
    monkeypatch.setattr(config, "OUTPUT_ROOT", tmp_path / "output")

    cfg = PipelineConfig(camera_id="CAM-00002")
    output_dir = tmp_path / "output"

    assert cfg.base_output_dir == output_dir
    assert cfg.snapshots_dir == output_dir / "snapshots"
    assert cfg.events_json_path == output_dir / "events_CAM-00002.json"
    assert cfg.outbox_path == output_dir / "outbox_CAM-00002.jsonl"


def test_camera_json_without_base_config_uses_shared_output_root(tmp_path, monkeypatch):
    monkeypatch.setattr(config, "OUTPUT_ROOT", tmp_path / "output")
    cameras_file = tmp_path / "cameras.json"
    cameras_file.write_text(
        json.dumps({"cameras": [{"camera_id": "CAM-00002"}]}),
        encoding="utf-8",
    )

    cfg = load_camera_from_json(cameras_file, "CAM-00002")

    assert cfg.camera_id == "CAM-00002"
    assert cfg.base_output_dir == tmp_path / "output"


@pytest.mark.parametrize("camera_id", ["..", ".", "../outside", "bad/id"])
def test_camera_id_validation_rejects_unsafe_ids(camera_id):
    with pytest.raises(ValueError, match="camera_id"):
        validate_camera_id(camera_id)


class FakeCursor:
    def __init__(self):
        self.query = ""
        self.params = None
        self.description = []

    def __enter__(self):
        return self

    def __exit__(self, exc_type, exc_value, traceback):
        return False

    def execute(self, query, params):
        self.query = query
        self.params = params
        self.description = [
            SimpleNamespace(name="camera_id"),
            SimpleNamespace(name="pipeline_id"),
            SimpleNamespace(name="instance_id"),
            SimpleNamespace(name="save_annotated_video"),
        ]

    def fetchall(self):
        return [("CAM-00001", 1, 1, False)]


class FakeConnection:
    def __init__(self):
        self.cursor_instance = FakeCursor()

    def __enter__(self):
        return self

    def __exit__(self, exc_type, exc_value, traceback):
        return False

    def cursor(self):
        return self.cursor_instance


class FakeProcess:
    def __init__(self):
        self.returncode = None

    def poll(self):
        return self.returncode

    def terminate(self):
        self.returncode = 0

    def wait(self, timeout=None):
        return self.returncode


def test_read_cameras_filters_instance_and_reserves_overflow_row(monkeypatch):
    database = Database("postgresql://example.invalid/db")
    connection = FakeConnection()
    monkeypatch.setattr(database, "connect", lambda: connection)

    cameras = database.read_cameras(pipeline_id=1, instance_id=1, max_streams=50)

    assert cameras == [
        {
            "camera_id": "CAM-00001",
            "pipeline_id": 1,
            "instance_id": 1,
            "save_annotated_video": False,
        }
    ]
    assert "pipeline_id = %s AND instance_id = %s" in connection.cursor_instance.query
    assert "source_type = 'rtsp'" in connection.cursor_instance.query
    assert connection.cursor_instance.params == (1, 1, 51)


def test_supervisor_rejects_limits_above_50():
    with pytest.raises(ValueError, match="max_streams must be 1-50"):
        supervise(object(), max_streams=51)


def test_reconcile_restarts_worker_when_rtsp_configuration_changes():
    process = FakeProcess()
    current = {
        "camera_id": "CAM-00001",
        "source_type": "rtsp",
        "rtsp_url": "rtsp://camera/old",
        "save_annotated_video": False,
    }
    updated = {**current, "rtsp_url": "rtsp://camera/new"}
    active = {"CAM-00001": process}
    signatures = {"CAM-00001": _camera_signature(current)}

    reconcile_cameras([updated], active, signatures)

    assert process.returncode == 0
    assert active == {}
    assert signatures == {}


def test_event_bus_outbox_is_scoped_to_camera_file(tmp_path):
    events_path = tmp_path / "events_CAM-00001.json"
    bus = EventBus(
        database_url=None,
        enable_ws=False,
        enable_s3=False,
        snapshots_dir=events_path.parent / "snapshots",
        events_json_path=events_path,
        camera_id="CAM-00001",
    )

    assert bus.outbox_path == events_path.with_name("outbox_CAM-00001.jsonl")


def test_pipeline_config_keeps_explicit_output_directory(tmp_path):
    output_dir = tmp_path / "custom-output"
    cfg = PipelineConfig(
        camera_id="CAM-00003",
        base_output_dir=output_dir,
        snapshots_dir=output_dir / "snapshots",
        events_json_path=output_dir / "events_CAM-00003.json",
        outbox_path=output_dir / "outbox_CAM-00003.jsonl",
    )

    assert cfg.base_output_dir == output_dir
    assert cfg.snapshots_dir == output_dir / "snapshots"
    assert cfg.outbox_path == output_dir / "outbox_CAM-00003.jsonl"


def test_output_cleanup_never_removes_shared_workspace_root(tmp_path, monkeypatch):
    import run as run_module

    script_path = tmp_path / "pipeline_1" / "run.py"
    script_path.parent.mkdir(parents=True)
    monkeypatch.setattr(run_module, "__file__", str(script_path))
    shared_output = tmp_path / "output"
    shared_output.mkdir()
    sentinel = shared_output / "existing-snapshot.png"
    sentinel.write_bytes(b"keep")

    run_module._clean_output_dir(shared_output, preserve_outbox=False, camera_id="CAM-00001")

    assert sentinel.read_bytes() == b"keep"


def test_required_database_fails_worker_startup_without_database_url():
    bus = EventBus(
        database_url=None,
        enable_ws=False,
        enable_s3=False,
        require_database=True,
    )

    with pytest.raises(RuntimeError, match="DATABASE_URL is required"):
        bus.start()
