"""Tests for Pipeline 2 event snapshot resolution."""

import json
import os
import sys
from contextlib import nullcontext
from datetime import datetime, timezone

import pytest

sys.path.insert(0, os.path.dirname(os.path.dirname(os.path.abspath(__file__))))

import config
from worker import (
    P2_VEHICLE_TYPES,
    acquire_single_worker_lock,
    claim_next_event,
    process_event,
    snapshot_path_for_event,
)


def test_snapshot_path_resolves_inside_shared_snapshots_folder(tmp_path, monkeypatch):
    monkeypatch.setattr(config, "OUTPUT_ROOT", str(tmp_path / "output"))

    path = snapshot_path_for_event("CAM-00001", "vehicle_20261130_ABCDEFGH.png")

    assert path == tmp_path / "output" / "snapshots" / "vehicle_20261130_ABCDEFGH.png"


@pytest.mark.parametrize("filename", ["..\\secret.png", "../secret.png", "snapshot.txt"])
def test_snapshot_path_rejects_unsafe_filenames(filename):
    with pytest.raises(ValueError, match="snapshot_vehicle"):
        snapshot_path_for_event("CAM-00001", filename)


def test_snapshot_path_rejects_unsafe_camera_ids():
    with pytest.raises(ValueError, match="camera_id"):
        snapshot_path_for_event("../outside", "vehicle_20261130_ABCDEFGH.png")


class FakeCursor:
    def __init__(self, connection):
        self.connection = connection
        self.rowcount = 1

    def __enter__(self):
        return self

    def __exit__(self, exc_type, exc_value, traceback):
        return False

    def execute(self, query, params):
        self.connection.updates.append((query, params))
        self.connection.token += 1

    def fetchone(self):
        return {"analysis_updated_at": f"lease-{self.connection.token}"}


class FakeConnection:
    def __init__(self):
        self.updates = []
        self.token = 0

    def transaction(self):
        return nullcontext()

    def cursor(self, *args, **kwargs):
        return FakeCursor(self)


class FakeLockCursor:
    def __init__(self, acquired):
        self.acquired = acquired

    def __enter__(self):
        return self

    def __exit__(self, exc_type, exc_value, traceback):
        return False

    def execute(self, query, params):
        assert "AS acquired" in query
        assert params == ("pipeline_2_event_worker",)

    def fetchone(self):
        return {"acquired": self.acquired}


class FakeLockConnection:
    def __init__(self, acquired):
        self.acquired = acquired

    def cursor(self):
        return FakeLockCursor(self.acquired)


def test_worker_lock_reads_named_boolean_result():
    acquire_single_worker_lock(FakeLockConnection(acquired=True))

    with pytest.raises(RuntimeError, match="already running"):
        acquire_single_worker_lock(FakeLockConnection(acquired=False))


def test_worker_claims_only_configured_pipeline_two_vehicle_types():
    connection = FakeConnection()

    claim_next_event(connection, row_factory=None)

    query, params = connection.updates[0]
    assert "vehicle_type = ANY(%s)" in query
    assert "event.vehicle_type" in query
    assert params[0] == list(P2_VEHICLE_TYPES)


def test_worker_persists_each_model_stage_in_order_for_cars(tmp_path, monkeypatch):
    import main

    monkeypatch.setattr(config, "OUTPUT_ROOT", str(tmp_path / "output"))
    snapshot = tmp_path / "output" / "snapshots" / "vehicle_20261130_ABCDEFGH.png"
    snapshot.parent.mkdir(parents=True)
    snapshot.write_bytes(b"snapshot")

    calls = []

    def color(_path, strict=False):
        calls.append("color")
        return {"color": "white", "color_confidence": 0.9}

    def make_model(_path, strict=False):
        calls.append("make_model")
        return {
            "make": "Toyota",
            "make_confidence": 0.8,
            "model": "Corolla",
            "model_confidence": 0.7,
        }

    def damage(_path, strict=False):
        calls.append("damage")
        return {"damage": None, "damage_confidence": None}

    monkeypatch.setattr(main, "analyze_color", color)
    monkeypatch.setattr(main, "analyze_make_model", make_model)
    monkeypatch.setattr(main, "analyze_damage", damage)

    event = {
        "event_id": "20261130_ABCDEFGH",
        "camera_id": "CAM-00001",
        "event_time": datetime.now(timezone.utc),
        "snapshot_vehicle": snapshot.name,
        "storage": "local",
        "vehicle_type": "car",
        "analysis": None,
        "analysis_stage": "pending",
        "analysis_attempts": 1,
        "analysis_updated_at": "lease-0",
    }
    connection = FakeConnection()
    process_event(connection, event)

    assert calls == ["color", "make_model", "damage"]
    assert len(connection.updates) == 3
    assert [params[1] for _, params in connection.updates] == [
        "color",
        "make_model",
        "damage",
    ]
    assert [params[2] for _, params in connection.updates] == [
        "processing",
        "processing",
        "done",
    ]
    result_path = tmp_path / "output" / "events" / "20261130_ABCDEFGH.json"
    result = json.loads(result_path.read_text(encoding="utf-8"))
    assert result["analysis_stage"] == "damage"
    assert result["camera_id"] == "CAM-00001"
    assert result["make"] == "Toyota"


def test_worker_is_car_only():
    assert P2_VEHICLE_TYPES == ("car",)


def test_worker_resumes_after_last_persisted_stage(tmp_path, monkeypatch):
    import main

    monkeypatch.setattr(config, "OUTPUT_ROOT", str(tmp_path / "output"))
    snapshot = tmp_path / "output" / "snapshots" / "vehicle_20261130_ABCDEFGH.png"
    snapshot.parent.mkdir(parents=True)
    snapshot.write_bytes(b"snapshot")

    calls = []
    monkeypatch.setattr(main, "analyze_color", lambda *_args, **_kwargs: calls.append("color"))
    monkeypatch.setattr(
        main,
        "analyze_make_model",
        lambda *_args, **_kwargs: calls.append("make_model")
        or {
            "make": "Toyota",
            "make_confidence": 0.8,
            "model": "Corolla",
            "model_confidence": 0.7,
        },
    )
    monkeypatch.setattr(
        main,
        "analyze_damage",
        lambda *_args, **_kwargs: calls.append("damage")
        or {"damage": None, "damage_confidence": None},
    )
    event = {
        "event_id": "20261130_ABCDEFGH",
        "camera_id": "CAM-00001",
        "event_time": datetime.now(timezone.utc),
        "snapshot_vehicle": snapshot.name,
        "storage": "local",
        "vehicle_type": "car",
        "analysis": {"color": "white", "color_confidence": 0.9},
        "analysis_stage": "color",
        "analysis_attempts": 2,
        "analysis_updated_at": "lease-0",
    }

    process_event(FakeConnection(), event)

    assert calls == ["make_model", "damage"]
